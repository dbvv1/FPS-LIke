#!/usr/bin/env python3
"""
tactical_atlas_and_props.py — Modular 3A PBR Maps, Welded KHR_mesh_quantization GLB Builder,
Anatomical Bent-Knee Crouch Articulator, Clean UV-Island Two-Tone Glove Baker & Sculpted Sidearm/Beacon.
"""
from __future__ import annotations

import hashlib
import io
import json
import math
import struct
import tempfile
from pathlib import Path
import cv2
import numpy as np
from PIL import Image
from glb_meshopt_packer import quantize_pack_glb


class QuantizedGlbBuilder:
    """glTF 2.0 binary compiler with vertex welding + 16-bit KHR_mesh_quantization + EXT_meshopt_compression."""

    def __init__(self, quantize: bool = True, use_meshopt: bool = True) -> None:
        self.use_meshopt = bool(quantize and use_meshopt)
        self.quantize = bool(quantize and not self.use_meshopt)
        self.buffer = bytearray()
        self.buffer_views: list[dict] = []
        self.accessors: list[dict] = []
        self.images: list[dict] = []
        self.textures: list[dict] = []
        self.materials: list[dict] = []
        self.meshes: list[dict] = []
        self.nodes: list[dict] = []
        self.skins: list[dict] = []
        self.animations: list[dict] = []
        self._mesh_scales: dict[int, float] = {}
        self._bv_cache: dict[tuple[str, int | None, int | None], int] = {}

    def _align4(self) -> None:
        rem = len(self.buffer) % 4
        if rem:
            self.buffer.extend(b"\x00" * (4 - rem))

    def add_bytes(self, raw: bytes, target: int | None = None, byte_stride: int | None = None) -> int:
        cache_key = (hashlib.sha256(raw).hexdigest(), target, byte_stride)
        if cache_key in self._bv_cache:
            return self._bv_cache[cache_key]
        self._align4()
        off = len(self.buffer)
        self.buffer.extend(raw)
        bv: dict[str, object] = {"buffer": 0, "byteOffset": off, "byteLength": len(raw)}
        if target is not None:
            bv["target"] = target
        if byte_stride is not None:
            bv["byteStride"] = byte_stride
        self.buffer_views.append(bv)
        idx = len(self.buffer_views) - 1
        self._bv_cache[cache_key] = idx
        return idx

    def add_image_webp(self, arr: np.ndarray, name: str, lossless: bool = False, quality: int = 88) -> int:
        # Compact 512px data maps (Normal/ORM) with unit-normal renormalization + 2-LSB DEFLATE-friendly quantization
        work = arr
        is_norm = "normal" in name.lower()
        is_orm = "orm" in name.lower()
        max_dim = 512 if (is_norm or is_orm) else 1024
        if work.shape[0] > max_dim or work.shape[1] > max_dim:
            mode0 = "RGB" if work.ndim == 3 and work.shape[2] == 3 else "RGBA"
            work = np.asarray(Image.fromarray(work, mode=mode0).resize((max_dim, max_dim), Image.Resampling.BILINEAR), dtype=np.uint8)
        if is_norm and work.ndim == 3 and work.shape[2] >= 3:
            nf = (work[..., :3].astype(np.float32) / 255.0) * 2.0 - 1.0
            nf[..., 2] = np.maximum(nf[..., 2], 0.15)
            nf /= np.maximum(np.linalg.norm(nf, axis=-1, keepdims=True), 1e-6)
            u8 = np.clip(np.round((nf * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)
            q_arr = (u8 & 0xFC) | (u8 >> 6)
        elif is_orm:
            q_arr = (work & 0xF8) | (work >> 5)
        else:
            q_arr = (work & 0xFC) | (work >> 6)
        mode = "RGB" if q_arr.ndim == 3 and q_arr.shape[2] == 3 else "RGBA"
        im = Image.fromarray(q_arr, mode=mode)
        pbuf = io.BytesIO()
        im.save(pbuf, format="PNG", optimize=True, compress_level=9)
        raw = pbuf.getvalue()
        bv_idx = self.add_bytes(raw)
        self.images.append({"bufferView": bv_idx, "mimeType": "image/png", "name": name})
        self.textures.append({"sampler": 0, "source": len(self.images) - 1})
        return len(self.textures) - 1

    def add_accessor(
        self,
        raw_bytes: bytes,
        count: int,
        acc_type: str,
        comp_type: int,
        target: int | None = None,
        normalized: bool = False,
        byte_stride: int | None = None,
        vmin: list[float] | None = None,
        vmax: list[float] | None = None,
    ) -> int:
        bv_idx = self.add_bytes(raw_bytes, target=target, byte_stride=byte_stride)
        acc: dict[str, object] = {
            "bufferView": bv_idx,
            "componentType": comp_type,
            "count": int(count),
            "type": acc_type,
        }
        if normalized:
            acc["normalized"] = True
        if vmin is not None and vmax is not None:
            acc["min"] = vmin
            acc["max"] = vmax
        self.accessors.append(acc)
        return len(self.accessors) - 1

    def mesh_scale(self, mesh_idx: int) -> float | None:
        return self._mesh_scales.get(mesh_idx)

    def add_primitive_mesh(
        self,
        name: str,
        pos: np.ndarray,
        nrm: np.ndarray,
        uv: np.ndarray,
        idx: np.ndarray,
        mat_idx: int,
        col: np.ndarray | None = None,
    ) -> int:
        pos_f = np.ascontiguousarray(pos, dtype=np.float32)
        nrm_f = np.ascontiguousarray(nrm, dtype=np.float32)
        nn = np.maximum(np.linalg.norm(nrm_f, axis=-1, keepdims=True), 1e-6)
        nrm_f = nrm_f / nn
        uv_f = np.ascontiguousarray(uv, dtype=np.float32)
        idx_u32 = np.ascontiguousarray(idx.ravel(), dtype=np.uint32)

        # Weld identical vertices (0.1mm pos, ~0.8deg normal, 1/2048 UV, 1/255 color) to eliminate 3x un-indexed bloat
        max_abs = max(float(np.max(np.abs(pos_f))) if len(pos_f) else 1.0, 1e-3)
        q_scale = max_abs / 32767.0
        pos_i16 = np.clip(np.round(pos_f / q_scale), -32767, 32767).astype(np.int16)
        nrm_i8 = np.clip(np.round(nrm_f * 127.0), -127, 127).astype(np.int8)
        uv_q = np.round(uv_f * 2048.0).astype(np.int32)
        if col is not None:
            col_u16 = np.clip(np.round(col * 65535.0), 0, 65535).astype(np.uint16)
            if col_u16.shape[1] == 3:
                col_u16 = np.concatenate([col_u16, np.full((len(col_u16), 1), 65535, dtype=np.uint16)], axis=1)
        else:
            col_u16 = None

        # Structured byte-row deduplication on referenced triangle vertices
        used_orig = idx_u32
        p_ref = pos_i16[used_orig]
        n_ref = nrm_i8[used_orig]
        u_ref = uv_q[used_orig]
        if col_u16 is not None:
            c_ref = (col_u16[used_orig] >> 4).astype(np.int32)
            key_mat = np.hstack([p_ref.astype(np.int32), n_ref.astype(np.int32), u_ref, c_ref])
        else:
            key_mat = np.hstack([p_ref.astype(np.int32), n_ref.astype(np.int32), u_ref])

        key_contig = np.ascontiguousarray(key_mat)
        row_dtype = np.dtype((np.void, key_contig.dtype.itemsize * key_contig.shape[1]))
        row_view = key_contig.view(row_dtype).ravel()
        _, first_idx, inv_idx = np.unique(row_view, return_index=True, return_inverse=True)

        # Preserve deterministic first-seen order
        order = np.argsort(first_idx)
        remap = np.empty_like(order)
        remap[order] = np.arange(len(order))
        keep = used_orig[first_idx[order]]
        idx_welded = remap[inv_idx].astype(np.uint32)

        pos_w = pos_f[keep]
        pos_q_w = pos_i16[keep]
        nrm_q_w = nrm_i8[keep]
        nrm_w = nrm_f[keep]
        uv_w = uv_f[keep]
        col_w = col_u16[keep] if col_u16 is not None else None
        v_cnt = len(keep)

        if self.quantize:
            # 4-byte aligned VEC3 SHORT (byteStride=8): [x, y, z, 0]
            pos_pad = np.zeros((v_cnt, 4), dtype=np.int16)
            pos_pad[:, :3] = pos_q_w
            p_min = [int(x) for x in pos_q_w.min(axis=0)]
            p_max = [int(x) for x in pos_q_w.max(axis=0)]
            pos_acc = self.add_accessor(pos_pad.tobytes(), v_cnt, "VEC3", 5122, target=34962, byte_stride=8, vmin=p_min, vmax=p_max)

            # 4-byte aligned VEC3 BYTE normalized (byteStride=4): [nx, ny, nz, 0]
            nrm_pad = np.zeros((v_cnt, 4), dtype=np.int8)
            nrm_pad[:, :3] = nrm_q_w
            nrm_acc = self.add_accessor(nrm_pad.tobytes(), v_cnt, "VEC3", 5120, target=34962, normalized=True, byte_stride=4)
        else:
            pos_acc = self.add_accessor(
                pos_w.tobytes(), v_cnt, "VEC3", 5126, target=34962,
                vmin=[float(x) for x in pos_w.min(axis=0)], vmax=[float(x) for x in pos_w.max(axis=0)],
            )
            nrm_acc = self.add_accessor(nrm_w.tobytes(), v_cnt, "VEC3", 5126, target=34962)

        # UVs: if within [0, 1], use VEC2 UNSIGNED_SHORT normalized (4 bytes/vert); else float32 (8 bytes/vert)
        if self.quantize and float(uv_w.min()) >= -1e-4 and float(uv_w.max()) <= 1.0001:
            uv_u16 = np.clip(np.round(np.clip(uv_w, 0.0, 1.0) * 65535.0), 0, 65535).astype(np.uint16)
            uv_acc = self.add_accessor(uv_u16.tobytes(), v_cnt, "VEC2", 5123, target=34962, normalized=True)
        else:
            uv_acc = self.add_accessor(uv_w.tobytes(), v_cnt, "VEC2", 5126, target=34962)

        attrs: dict[str, int] = {
            "POSITION": pos_acc,
            "NORMAL": nrm_acc,
            "TEXCOORD_0": uv_acc,
            "TEXCOORD_1": uv_acc,
        }
        if col_w is not None:
            # 16-bit UNSIGNED_SHORT normalized COLOR_0 preserves dark linear sRGB precision (a1dbv LINEAR_COLOR0_8BIT_CRUSH gate)
            attrs["COLOR_0"] = self.add_accessor(np.ascontiguousarray(col_w).tobytes(), v_cnt, "VEC4", 5123, target=34962, normalized=True)

        if v_cnt <= 65535:
            idx_arr = np.ascontiguousarray(idx_welded, dtype=np.uint16)
            idx_acc = self.add_accessor(idx_arr.tobytes(), len(idx_arr), "SCALAR", 5123, target=34963)
        else:
            idx_arr = np.ascontiguousarray(idx_welded, dtype=np.uint32)
            idx_acc = self.add_accessor(idx_arr.tobytes(), len(idx_arr), "SCALAR", 5125, target=34963)

        mesh_id = len(self.meshes)
        self.meshes.append({"name": name, "primitives": [{"attributes": attrs, "indices": idx_acc, "material": mat_idx}]})
        if self.quantize:
            self._mesh_scales[mesh_id] = q_scale
        return mesh_id

    def add_skinned_multi_primitive_mesh(
        self,
        name: str,
        prim_specs: list[tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray, int]],
    ) -> int:
        """Welds & appends a multi-primitive skinned glTF mesh (POS, NRM, UV0/1, COLOR_0, JOINTS_0, WEIGHTS_0)."""
        primitives: list[dict] = []
        for pos, nrm, uv, col, jts, wts, idx, mat_idx in prim_specs:
            pos_f = np.ascontiguousarray(pos, dtype=np.float32)
            nrm_f = np.ascontiguousarray(nrm, dtype=np.float32)
            nn = np.maximum(np.linalg.norm(nrm_f, axis=-1, keepdims=True), 1e-6)
            nrm_f = nrm_f / nn
            uv_f = np.ascontiguousarray(uv, dtype=np.float32)
            idx_u32 = np.ascontiguousarray(idx.ravel(), dtype=np.uint32)
            col_f = np.ascontiguousarray(np.clip(col, 0.0, 1.0), dtype=np.float32)
            if col_f.shape[1] == 3:
                col_f = np.concatenate([col_f, np.ones((len(col_f), 1), dtype=np.float32)], axis=1)
            jts_u8 = np.ascontiguousarray(jts, dtype=np.uint8)
            wts_f = np.ascontiguousarray(np.maximum(0.0, wts), dtype=np.float32)
            wsum = np.sum(wts_f, axis=-1, keepdims=True)
            wts_f = np.where(wsum > 1e-6, wts_f / np.maximum(wsum, 1e-6), np.array([[1.0, 0.0, 0.0, 0.0]], dtype=np.float32))

            # Byte-row deduplication preserving skin joints & weights
            pos_q = np.round(pos_f * 10000.0).astype(np.int32)
            nrm_q = np.round(nrm_f * 127.0).astype(np.int32)
            uv_q = np.round(uv_f * 2048.0).astype(np.int32)
            col_q = np.round(col_f * 4095.0).astype(np.int32)
            wts_q = np.round(wts_f * 4095.0).astype(np.int32)
            key_mat = np.ascontiguousarray(
                np.hstack([
                    pos_q[idx_u32],
                    nrm_q[idx_u32],
                    uv_q[idx_u32],
                    col_q[idx_u32],
                    jts_u8[idx_u32].astype(np.int32),
                    wts_q[idx_u32],
                ])
            )
            row_dtype = np.dtype((np.void, key_mat.dtype.itemsize * key_mat.shape[1]))
            row_view = key_mat.view(row_dtype).ravel()
            _, first_idx, inv_idx = np.unique(row_view, return_index=True, return_inverse=True)
            order = np.argsort(first_idx)
            remap = np.empty_like(order)
            remap[order] = np.arange(len(order))
            keep = idx_u32[first_idx[order]]
            idx_welded = remap[inv_idx].astype(np.uint32)

            pw = np.ascontiguousarray(pos_f[keep], dtype=np.float32)
            nw = np.ascontiguousarray(nrm_f[keep], dtype=np.float32)
            uw = np.ascontiguousarray(uv_f[keep], dtype=np.float32)
            cw = np.ascontiguousarray(col_f[keep], dtype=np.float32)
            jw = np.ascontiguousarray(jts_u8[keep], dtype=np.uint8)
            ww = np.ascontiguousarray(wts_f[keep], dtype=np.float32)
            vcnt = len(keep)

            pos_acc = self.add_accessor(
                pw.tobytes(), vcnt, "VEC3", 5126, target=34962,
                vmin=[float(x) for x in pw.min(axis=0)], vmax=[float(x) for x in pw.max(axis=0)],
            )
            nrm_acc = self.add_accessor(nw.tobytes(), vcnt, "VEC3", 5126, target=34962)
            uv_acc = self.add_accessor(uw.tobytes(), vcnt, "VEC2", 5126, target=34962)
            col_acc = self.add_accessor(cw.tobytes(), vcnt, "VEC4", 5126, target=34962)
            jts_acc = self.add_accessor(jw.tobytes(), vcnt, "VEC4", 5121, target=34962)
            wts_acc = self.add_accessor(ww.tobytes(), vcnt, "VEC4", 5126, target=34962)
            if vcnt < 65535:
                idx_arr = np.ascontiguousarray(idx_welded, dtype=np.uint16)
                idx_acc = self.add_accessor(idx_arr.tobytes(), len(idx_arr), "SCALAR", 5123, target=34963)
            else:
                idx_arr = np.ascontiguousarray(idx_welded, dtype=np.uint32)
                idx_acc = self.add_accessor(idx_arr.tobytes(), len(idx_arr), "SCALAR", 5125, target=34963)

            primitives.append({
                "attributes": {
                    "POSITION": pos_acc,
                    "NORMAL": nrm_acc,
                    "TEXCOORD_0": uv_acc,
                    "TEXCOORD_1": uv_acc,
                    "COLOR_0": col_acc,
                    "JOINTS_0": jts_acc,
                    "WEIGHTS_0": wts_acc,
                },
                "indices": idx_acc,
                "material": mat_idx,
            })
        mesh_id = len(self.meshes)
        self.meshes.append({"name": name, "primitives": primitives})
        return mesh_id

    def save(self, out_path: Path, root_nodes: list[int], extras: dict | None = None) -> dict:
        # Automatically attach uniform quantization scale to mesh nodes that didn't specify custom scale
        if self.quantize:
            for nd in self.nodes:
                mid = nd.get("mesh")
                if mid is not None and mid in self._mesh_scales and "scale" not in nd:
                    qs = self._mesh_scales[mid]
                    nd["scale"] = [qs, qs, qs]

        self._align4()
        gltf: dict[str, object] = {
            "asset": {"version": "2.0", "generator": "FPS-Like-AAA-Meshopt-Compiler/4.0"},
            "scene": 0,
            "scenes": [{"name": "Scene", "nodes": root_nodes}],
            "nodes": self.nodes,
            "meshes": self.meshes,
            "materials": self.materials,
            "accessors": self.accessors,
            "bufferViews": self.buffer_views,
            "buffers": [{"byteLength": len(self.buffer)}],
        }
        if self.skins:
            gltf["skins"] = self.skins
        if self.animations:
            gltf["animations"] = self.animations
        if self.quantize:
            gltf["extensionsUsed"] = ["KHR_mesh_quantization"]
            gltf["extensionsRequired"] = ["KHR_mesh_quantization"]
        if self.textures:
            gltf["samplers"] = [{"magFilter": 9729, "minFilter": 9987, "wrapS": 10497, "wrapT": 10497}]
            gltf["textures"] = self.textures
            gltf["images"] = self.images
        if extras:
            gltf["asset"]["extras"] = extras  # type: ignore[index]

        jbytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
        jrem = len(jbytes) % 4
        if jrem:
            jbytes += b" " * (4 - jrem)
        total_len = 12 + 8 + len(jbytes) + 8 + len(self.buffer)
        out = bytearray()
        out.extend(struct.pack("<4sII", b"glTF", 2, total_len))
        out.extend(struct.pack("<I4s", len(jbytes), b"JSON"))
        out.extend(jbytes)
        out.extend(struct.pack("<I4s", len(self.buffer), b"BIN\x00"))
        out.extend(self.buffer)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        raw = bytes(out)
        if self.use_meshopt:
            with tempfile.NamedTemporaryFile(suffix=".glb", delete=False) as tf:
                tmp_path = Path(tf.name)
                tf.write(raw)
            try:
                quantize_pack_glb(tmp_path, out_path, strip_trademark_nodes=True, meshopt_compress=True)
            finally:
                tmp_path.unlink(missing_ok=True)
            packed = out_path.read_bytes()
            return {"bytes": len(packed), "sha256": hashlib.sha256(packed).hexdigest()}
        out_path.write_bytes(raw)
        return {"bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest()}


def project_cardinal_chart_uvs(
    pos: np.ndarray, nrm: np.ndarray, raw_uv: np.ndarray | None, idx: np.ndarray, scale: float = 2.6
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """6-direction cardinal box-chart projection: preserves vertex sharing inside charts with zero cross-axis stretch."""
    tri = idx.reshape(-1, 3)
    if (
        raw_uv is not None
        and len(raw_uv) == len(pos)
        and float(np.ptp(raw_uv[:, 0])) > 0.08
        and float(np.ptp(raw_uv[:, 1])) > 0.08
    ):
        du1 = raw_uv[tri[:, 1]] - raw_uv[tri[:, 0]]
        du2 = raw_uv[tri[:, 2]] - raw_uv[tri[:, 0]]
        uv_area = np.abs(du1[:, 0] * du2[:, 1] - du1[:, 1] * du2[:, 0]) * 0.5
        if int(np.sum(uv_area < 1e-8)) == 0:
            return pos, nrm, raw_uv.astype(np.float32), idx

    tp = pos[tri]
    tn = nrm[tri]
    fn = np.cross(tp[:, 1] - tp[:, 0], tp[:, 2] - tp[:, 0])
    dom = np.argmax(np.abs(fn), axis=-1)  # 0=X, 1=Y, 2=Z
    u = np.where(dom[:, None] == 0, tp[:, :, 2], tp[:, :, 0]) * scale
    v = np.where(dom[:, None] == 1, tp[:, :, 2], tp[:, :, 1]) * scale
    pos_out = tp.reshape(-1, 3).astype(np.float32)
    nrm_out = tn.reshape(-1, 3).astype(np.float32)
    uv_out = np.stack([u.reshape(-1), v.reshape(-1)], axis=-1).astype(np.float32)
    return pos_out, nrm_out, uv_out, np.arange(len(pos_out), dtype=np.uint32)


def make_bdu_cloth_maps(size: int = 512) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """High-relief tactical ripstop BDU cloth folds + stitched panel seams (prevents flat-black C2 silhouette)."""
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    u = xx / size * 2.0 * math.pi
    v = yy / size * 2.0 * math.pi

    # Prominent horizontal & diagonal compression folds (elbows, knees, torso drape)
    fold_major = (
        0.52 * np.sin(3.0 * v + 0.75 * np.sin(2.0 * u))
        + 0.34 * np.cos(5.0 * v - 0.65 * np.cos(3.0 * u))
        + 0.24 * np.sin(4.0 * u + 3.0 * v)
        + 0.16 * np.cos(8.0 * v + 2.0 * u)
    )
    # Fine ripstop reinforcement grid (every 16px)
    gx = np.exp(-(((xx % 16.0) - 8.0) ** 2) / 1.8)
    gy = np.exp(-(((yy % 16.0) - 8.0) ** 2) / 1.8)
    ripstop = (gx + gy) * 0.14
    # Double-stitched tailored panel seam at u=0.5
    seam_d = np.abs((xx / size) - 0.5)
    seam = -np.exp(-((seam_d / 0.008) ** 2)) * 0.55
    stitch = (
        (np.exp(-(((seam_d - 0.015) / 0.0035) ** 2)))
        * (0.5 + 0.5 * np.cos(yy / size * 2.0 * math.pi * 48.0))
        * 0.24
    )

    h = fold_major * 0.85 + ripstop + seam + stitch
    dx = (np.roll(h, -1, axis=1) - np.roll(h, 1, axis=1)) * 1.65
    dy = (np.roll(h, -1, axis=0) - np.roll(h, 1, axis=0)) * 1.65
    nx, ny, nz = -dx, dy, np.ones_like(h)
    ln = np.sqrt(nx * nx + ny * ny + nz * nz)
    n_u8 = np.clip(np.round(np.stack([nx / ln * 0.5 + 0.5, ny / ln * 0.5 + 0.5, nz / ln * 0.5 + 0.5], axis=-1) * 255.0), 0, 255).astype(np.uint8)

    ao = np.clip(0.84 + 0.18 * fold_major + seam * 0.45, 0.48, 1.0)
    rough = np.clip(0.86 - 0.08 * fold_major + 0.04 * ripstop, 0.72, 0.96)
    orm_u8 = np.clip(np.round(np.stack([ao, rough, np.zeros_like(h)], axis=-1) * 255.0), 0, 255).astype(np.uint8)

    # Strong readable ridge highlight / crease shadow contrast in albedo multiplier [0.70..1.16]
    alb = np.clip(0.93 + 0.15 * fold_major + 0.035 * ripstop + seam * 0.28 + stitch * 0.14, 0.68, 1.15)
    alb_rgb = np.stack([alb * 0.985, alb * 0.995, alb], axis=-1)
    alb_u8 = np.clip(np.round((alb_rgb / 1.15) * 255.0), 0, 255).astype(np.uint8)
    return alb_u8, n_u8, orm_u8


def make_molle_carrier_maps(size: int = 512) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """High-contrast 1000D Cordura + horizontal 25mm MOLLE PALS webbing + dark bartack stitches (eliminates flat tan blob)."""
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    u = xx / size
    v = yy / size

    # 7 horizontal MOLLE PALS webbing rows per tile with deep shadow gaps between straps
    rows = 7.0
    rv = (v * rows) % 1.0
    on_strap = 1.0 / (1.0 + np.exp(-((0.34 - np.abs(rv - 0.5)) * 42.0)))  # smooth strap plateau 68% height, 32% recess gap
    strap_edge = np.exp(-(((np.abs(rv - 0.5) - 0.33) / 0.035) ** 2))

    # Vertical dark bartack stitch columns every 1/10 tile across each MOLLE strap
    cols = 10.0
    cu = (u * cols) % 1.0
    bartack_x = np.exp(-(((np.minimum(cu, 1.0 - cu)) / 0.042) ** 2)) * on_strap
    thread_rib = 0.5 + 0.5 * np.sin(rv * 2.0 * math.pi * 7.0)

    # 1000D Cordura weave grain
    weave = 0.5 * np.sin(u * 2.0 * math.pi * 64.0) * np.cos(v * 2.0 * math.pi * 64.0)
    h = on_strap * 0.58 - strap_edge * 0.18 - bartack_x * 0.28 + weave * 0.06

    dx = (np.roll(h, -1, axis=1) - np.roll(h, 1, axis=1)) * 2.1
    dy = (np.roll(h, -1, axis=0) - np.roll(h, 1, axis=0)) * 2.4
    nx, ny, nz = -dx, dy, np.ones_like(h)
    ln = np.sqrt(nx * nx + ny * ny + nz * nz)
    n_u8 = np.clip(np.round(np.stack([nx / ln * 0.5 + 0.5, ny / ln * 0.5 + 0.5, nz / ln * 0.5 + 0.5], axis=-1) * 255.0), 0, 255).astype(np.uint8)

    ao = np.clip(0.56 + 0.42 * on_strap - 0.24 * strap_edge - 0.28 * bartack_x, 0.32, 1.0)
    rough = np.clip(0.84 - 0.08 * on_strap + 0.08 * bartack_x + 0.03 * weave, 0.68, 0.96)
    orm_u8 = np.clip(np.round(np.stack([ao, rough, np.zeros_like(h)], axis=-1) * 255.0), 0, 255).astype(np.uint8)

    # Albedo contrast: bright tan webbing straps (1.0), recessed dark Cordura base (0.64), dark charcoal bartacks (0.36)
    shade = 0.66 + 0.34 * on_strap - 0.16 * strap_edge - (0.42 * bartack_x * (0.7 + 0.3 * thread_rib)) + 0.025 * weave
    shade = np.clip(shade, 0.30, 1.04)
    alb_rgb = np.stack([shade, shade * 0.985, shade * 0.955], axis=-1)
    alb_u8 = np.clip(np.round(alb_rgb * 250.0), 0, 255).astype(np.uint8)
    return alb_u8, n_u8, orm_u8


def bake_clean_two_tone_gloves(
    arm_nrm_raw: np.ndarray,
    arm_orm_raw: np.ndarray,
    arm_base_raw: np.ndarray,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """
    Eliminates per-pixel noise speckling on DJMaesen HandsGlove:
      - UV island u in [0.000, 0.3725] = Soft Coyote-Tan Nomex/Suede chassis & fingers
      - UV island u in [0.3725, 0.700] = Molded 2x2 Woven Carbon-Fiber Knuckle & Dorsal Armor Shell
    Returns (glove_albedo_u8, sleeve_albedo_u8, arm_normal_u8, arm_orm_u8).
    """
    h, w, _ = arm_base_raw.shape
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    u = xx / w
    v = yy / h

    # Razor-clean UV-island anatomical partition at u = 0.3725 (zero noise thresholding!)
    t_uv = np.clip((u - 0.3705) / 0.0045, 0.0, 1.0)
    carbon_mask = t_uv * t_uv * (3.0 - 2.0 * t_uv)
    suede_mask = 1.0 - carbon_mask

    # Denoised macro AO & crease shading so suede never gets dark compression speckles
    ao_smooth = cv2.GaussianBlur(arm_orm_raw[..., 0].astype(np.float32), (9, 9), sigmaX=2.4) / 255.0
    ao_suede = np.clip(0.80 + 0.24 * (ao_smooth ** 0.75), 0.76, 1.03)
    lum_raw = 0.2126 * arm_base_raw[..., 0] + 0.7152 * arm_base_raw[..., 1] + 0.0722 * arm_base_raw[..., 2]
    lum_macro = cv2.GaussianBlur(lum_raw.astype(np.float32), (13, 13), sigmaX=3.5)
    p10, p90 = float(np.percentile(lum_macro, 10)), float(np.percentile(lum_macro, 90))
    fold_macro = np.clip((lum_macro - p10) / max(p90 - p10, 1.0), 0.0, 1.0)

    # Fine suede micro-nap + diagonal 2x2 carbon-fiber twill weave
    suede_grain = (
        0.5 * np.sin(u * 2.0 * math.pi * 110.0 + np.cos(v * 90.0))
        + 0.5 * np.cos(v * 2.0 * math.pi * 115.0 - np.sin(u * 85.0))
    )
    twill_a = np.sin((u + v) * 2.0 * math.pi * 96.0)
    twill_b = np.cos((u - v) * 2.0 * math.pi * 96.0)
    carbon_weave = 0.65 * twill_a + 0.35 * twill_b

    # Bright warm Coyote-Tan suede [222, 180, 122] vs deep glossy Carbon-Fiber Twill [28, 33, 43]
    coyote_rgb = np.array([222.0, 180.0, 122.0], dtype=np.float32)[None, None, :]
    suede_shade = ao_suede * (0.88 + 0.16 * fold_macro + 0.022 * suede_grain)
    suede_col = coyote_rgb * suede_shade[..., None]

    carbon_base = np.array([30.0, 35.0, 45.0], dtype=np.float32)[None, None, :]
    carbon_hi = np.array([62.0, 70.0, 84.0], dtype=np.float32)[None, None, :]
    weave_t = np.clip(0.5 + 0.5 * carbon_weave, 0.0, 1.0)[..., None]
    carbon_col = (carbon_base * (1.0 - 0.38 * weave_t) + carbon_hi * (0.38 * weave_t)) * np.clip(ao_smooth[..., None], 0.72, 1.0)

    glove_col = np.clip(suede_mask[..., None] * suede_col + carbon_mask[..., None] * carbon_col, 16.0, 246.0).astype(np.uint8)

    # Crisp dark charcoal ripstop combat sleeve [54, 62, 72]
    charcoal = np.array([56.0, 63.0, 73.0], dtype=np.float32)[None, None, :]
    rip_x = np.exp(-(((xx % 14.0) - 7.0) ** 2) / 1.6)
    rip_y = np.exp(-(((yy % 14.0) - 7.0) ** 2) / 1.6)
    sleeve_mod = (0.78 + 0.36 * fold_macro + 0.045 * (rip_x + rip_y)) * np.clip(ao_smooth, 0.74, 1.0)
    sleeve_col = np.clip(charcoal * sleeve_mod[..., None], 24.0, 126.0).astype(np.uint8)

    # Inject carbon-fiber twill micro-normal into the carbon UV island while keeping sculpted leather folds
    nv = (arm_nrm_raw.astype(np.float32) / 255.0) * 2.0 - 1.0
    nv[..., 0] += carbon_mask * (0.14 * np.cos((u + v) * 2.0 * math.pi * 96.0))
    nv[..., 1] += carbon_mask * (0.14 * np.sin((u - v) * 2.0 * math.pi * 96.0))
    nv /= np.maximum(np.linalg.norm(nv, axis=-1, keepdims=True), 1e-6)
    arm_nrm = np.clip(np.round((nv * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)

    # Calibrated ORM: Carbon island glossy (roughness ~72 = 0.28, metallic ~52 = 0.20); Suede matte (roughness ~204 = 0.80, metallic 0)
    orm_out = arm_orm_raw.copy().astype(np.float32)
    orm_out[..., 0] = np.clip(ao_smooth * 255.0, 155.0, 255.0)
    suede_rough = 204.0 - 14.0 * fold_macro
    carbon_rough = 70.0 + 18.0 * (0.5 + 0.5 * carbon_weave)
    # Sleeve occupies v in [0.466, 0.994]; Glove occupies v in [0.006, 0.455]
    in_glove_v = np.clip((0.462 - v) / 0.012, 0.0, 1.0)
    glove_rough = suede_mask * suede_rough + carbon_mask * carbon_rough
    orm_out[..., 1] = in_glove_v * glove_rough + (1.0 - in_glove_v) * np.clip(orm_out[..., 1], 195.0, 236.0)
    orm_out[..., 2] = in_glove_v * (carbon_mask * 54.0)
    return glove_col, sleeve_col, arm_nrm, np.clip(np.round(orm_out), 0, 255).astype(np.uint8)


def _sstep(e0: float, e1: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - e0) / max(e1 - e0, 1e-6), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def crouch_articulate_mesh(pos: np.ndarray, nrm: np.ndarray, idx: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """
    Twist-free anatomical bent-knee tactical crouch deformation on standing [0..1.81m] actor space:
      - Boots [0..0.11m] stay planted flat at y=0
      - Shins [0.11..0.50m] pitch forward 36 deg -> knees shift forward -0.22m & drop -0.075m
      - Thighs [0.50..0.92m] fold backward to lowered pelvis (hips drop -0.37m, shift +0.07m)
      - Upper torso, head, helmet, pouches & held carbine [>=0.92m] drop -0.37m with 6 deg tactical forward lean
    """
    p = pos.astype(np.float64).copy()
    y = p[:, 1].copy()

    # Joint blend weights
    w_shin = _sstep(0.08, 0.16, y) * (1.0 - _sstep(0.45, 0.55, y))
    w_thigh = _sstep(0.45, 0.55, y) * (1.0 - _sstep(0.86, 0.96, y))
    w_upper = _sstep(0.86, 0.96, y)

    # Exact kinematic chain positions along centerline:
    # Ankle A = (0, 0.11, 0); Shin length L1 = 0.39 -> standing Knee K0 = (0, 0.50, 0)
    th1 = 0.62  # ~35.5 deg forward shin pitch (toward -Z)
    k_new_y = 0.11 + 0.39 * math.cos(th1)  # 0.427
    k_new_z = -0.39 * math.sin(th1)        # -0.227

    # Thigh length L2 = 0.42 -> standing Hip H0 = (0, 0.92, 0)
    # Thigh pitches backward so Hip sits at H_new = (0, 0.55, +0.07) -> drop = -0.37m!
    th2 = -0.82  # ~-47 deg backward thigh angle from vertical
    h_new_y = k_new_y + 0.42 * math.cos(th2)  # 0.713 -> wait, add slight deeper squat:
    # Let's use th2 = -1.04 (~60 deg thigh bend): cos(1.04)=0.506 -> h_new_y = 0.427 + 0.213 = 0.640 (drop = -0.28m) + ankle flex -> total head height ~1.36m!
    th2 = -1.08
    h_new_y = k_new_y + 0.42 * math.cos(th2)  # 0.625 (pelvis drop = -0.295m)
    h_new_z = k_new_z - 0.42 * math.sin(th2)  # -0.227 + 0.370 = +0.143

    # 1. Shin rigid transform around Ankle (0, 0.11, 0)
    c1, s1 = math.cos(th1), math.sin(th1)
    dy1 = y - 0.11
    dz1 = p[:, 2]
    p_shin_y = 0.11 + dy1 * c1 + dz1 * s1
    p_shin_z = -dy1 * s1 + dz1 * c1

    # 2. Thigh rigid transform mapping K0=(0,0.50,0) -> K_new and H0=(0,0.92,0) -> H_new
    c2, s2 = math.cos(th2), math.sin(th2)
    dy2 = y - 0.50
    dz2 = p[:, 2]
    p_thigh_y = k_new_y + dy2 * c2 + dz2 * s2
    p_thigh_z = k_new_z - dy2 * s2 + dz2 * c2

    # 3. Upper body rigid transform around H0=(0, 0.92, 0) -> H_new with +0.11 rad (6.3 deg) forward combat lean
    th3 = 0.11
    c3, s3 = math.cos(th3), math.sin(th3)
    dy3 = y - 0.92
    dz3 = p[:, 2]
    p_up_y = h_new_y + dy3 * c3 + dz3 * s3
    p_up_z = h_new_z - dy3 * s3 + dz3 * c3

    w_foot = np.maximum(0.0, 1.0 - (w_shin + w_thigh + w_upper))
    out = p.copy()
    out[:, 1] = w_foot * y + w_shin * p_shin_y + w_thigh * p_thigh_y + w_upper * p_up_y
    out[:, 2] = w_foot * p[:, 2] + w_shin * p_shin_z + w_thigh * p_thigh_z + w_upper * p_up_z
    # Slight natural tactical knee splay outward (+-2.2 cm at knee height)
    knee_band = np.exp(-(((y - 0.50) / 0.18) ** 2))
    out[:, 0] = p[:, 0] + np.sign(p[:, 0]) * 0.022 * knee_band

    out_f = out.astype(np.float32)
    # Recompute smooth area-weighted normals on deformed mesh
    tri = idx.reshape(-1, 3)
    v0, v1, v2 = out_f[tri[:, 0]], out_f[tri[:, 1]], out_f[tri[:, 2]]
    fn = np.cross(v1 - v0, v2 - v0)
    acc = np.zeros_like(out_f, dtype=np.float64)
    np.add.at(acc, tri[:, 0], fn)
    np.add.at(acc, tri[:, 1], fn)
    np.add.at(acc, tri[:, 2], fn)
    keys = np.round(pos.astype(np.float64) * 3000.0).astype(np.int64)
    _, inv = np.unique(keys, axis=0, return_inverse=True)
    inv = inv.reshape(-1)
    merged = np.zeros((int(inv.max()) + 1, 3), dtype=np.float64)
    np.add.at(merged, inv, acc)
    acc = merged[inv]
    ln = np.maximum(np.linalg.norm(acc, axis=-1, keepdims=True), 1e-6)
    return out_f, (acc / ln).astype(np.float32)


def build_sculpted_sidearm_and_beacon(make_beveled_box, make_cylinder_mesh, merge_meshes) -> dict:
    """
    Builds sculpted high-detail PBR meshes to replace primitive 21-box pistol & 2-box bomb (AT-01/AT-02):
      1. P9 Match Tactical Sidearm (CNC serrated slide, TiN fluted barrel, X300 weapon light, tritium sights, mag)
      2. Armored Relay Transponder Beacon (chamfered FDE case, gunmetal corner bumpers, UHF mast, amber core)
    """
    # 1. P9 Tactical Sidearm in 1P weapon local space (centered around [0, -0.02, -0.26])
    frame_parts = [
        make_beveled_box([0.0, -0.010, -0.245], [0.034, 0.026, 0.195], bevel=0.005),  # dust cover & polymer frame
        make_beveled_box([0.0, -0.086, -0.145], [0.035, 0.132, 0.052], bevel=0.008),  # ergonomic grip
        make_beveled_box([0.0, -0.042, -0.215], [0.010, 0.040, 0.058], bevel=0.003),  # trigger guard bottom
        make_beveled_box([0.0, -0.025, -0.244], [0.010, 0.036, 0.009], bevel=0.002),  # trigger guard front
        make_beveled_box([0.0, -0.150, -0.145], [0.041, 0.014, 0.060], bevel=0.004),  # flared magwell
        # Under-barrel SureFire X300 tactical weapon light
        make_beveled_box([0.0, -0.034, -0.305], [0.036, 0.026, 0.092], bevel=0.005),
        make_cylinder_mesh([0.0, -0.034, -0.348], [0.0, -0.034, -0.376], 0.0145, segs=18),
    ]
    slide_pivot = np.array([0.0, 0.022, -0.248], dtype=np.float32)
    slide_parts = [
        make_beveled_box([0.0, 0.022, -0.248], [0.033, 0.034, 0.210], bevel=0.006),
        # Rear & front CNC cocking serrations
        *[make_beveled_box([0.0, 0.022, z], [0.0355, 0.026, 0.0045], bevel=0.001) for z in (-0.168, -0.178, -0.188, -0.198, -0.312, -0.322, -0.332)],
        # Rear dovetail iron sight + front blade
        make_beveled_box([-0.009, 0.044, -0.156], [0.008, 0.012, 0.016], bevel=0.002),
        make_beveled_box([0.009, 0.044, -0.156], [0.008, 0.012, 0.016], bevel=0.002),
        make_beveled_box([0.0, 0.045, -0.342], [0.006, 0.013, 0.016], bevel=0.0015),
    ]
    barrel_parts = [
        make_cylinder_mesh([0.0, 0.020, -0.210], [0.0, 0.020, -0.372], 0.0095, segs=18),
        make_beveled_box([0.003, 0.025, -0.232], [0.022, 0.018, 0.046], bevel=0.003),  # ejection port barrel hood
    ]
    mag_pivot = np.array([0.0, -0.105, -0.145], dtype=np.float32)
    mag_parts = [
        make_beveled_box([0.0, -0.105, -0.145], [0.028, 0.135, 0.042], bevel=0.004),
        make_beveled_box([0.0, -0.174, -0.145], [0.036, 0.014, 0.052], bevel=0.003),
    ]

    def sub_pivot(mesh_t, piv):
        p, n, u, i = mesh_t
        return (p - piv, n, u, i)

    # 2. Sculpted Relay Transponder Beacon (replaces 2-box bomb in scene.ts, footprint ~0.44 x 0.36 x 0.35m)
    beacon_fde = merge_meshes([
        make_beveled_box([0.0, 0.155, 0.0], [0.42, 0.25, 0.32], bevel=0.024),  # armored FDE Pelican shell
        make_beveled_box([0.0, 0.295, -0.02], [0.30, 0.048, 0.22], bevel=0.012),  # upper telemetry lid
    ])
    beacon_dark = merge_meshes([
        # 4 corner impact bumpers + carry handle + latch clamps + UHF antenna mast
        *[make_beveled_box([sx * 0.195, 0.155, sz * 0.145], [0.055, 0.265, 0.055], bevel=0.010) for sx in (-1, 1) for sz in (-1, 1)],
        make_beveled_box([0.0, 0.155, 0.172], [0.18, 0.032, 0.038], bevel=0.008),
        make_cylinder_mesh([0.145, 0.28, -0.09], [0.145, 0.56, -0.09], 0.009, segs=12),
        make_cylinder_mesh([0.145, 0.55, -0.09], [0.145, 0.62, -0.09], 0.014, segs=12),
    ])
    beacon_steel = merge_meshes([
        *[make_beveled_box([sx * 0.10, 0.175, -0.164], [0.036, 0.085, 0.014], bevel=0.003) for sx in (-1, 1)],
        make_cylinder_mesh([-0.13, 0.32, 0.04], [-0.13, 0.355, 0.04], 0.032, segs=18),
    ])
    beacon_amber = make_beveled_box([0.02, 0.324, -0.02], [0.18, 0.018, 0.10], bevel=0.004)

    return {
        "p9_frame": merge_meshes(frame_parts),
        "p9_slide": sub_pivot(merge_meshes(slide_parts), slide_pivot),
        "p9_slide_pivot": slide_pivot,
        "p9_barrel": merge_meshes(barrel_parts),
        "p9_mag": sub_pivot(merge_meshes(mag_parts), mag_pivot),
        "p9_mag_pivot": mag_pivot,
        "p9_muzzle": np.array([0.0, 0.022, -0.385], dtype=np.float32),
        "beacon_fde": beacon_fde,
        "beacon_dark": beacon_dark,
        "beacon_steel": beacon_steel,
        "beacon_amber": beacon_amber,
    }
