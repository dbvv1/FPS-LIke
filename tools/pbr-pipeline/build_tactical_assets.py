#!/usr/bin/env python3
"""
build_tactical_assets.py — Deterministic 3A Tactical Operator & 1P RX-24 Carbine/Gloves GLB Compiler.

Compiles license-verified sculpted high-poly upstream assets cached outside the repo
(or from --upstream-dir) into self-contained, quantized/compact runtime GLBs:
  1. assets/characters/tactical-operator-v2/tactical_operator.glb
     - BAMEN Military Soldier (CC BY 4.0) evaluated at Quaternius CC0 `aim_idle` stance
       + contoured hard-shell knee pads & NVG shroud + held CC0 nisu M4A1 carbine.
  2. assets/weapons/rx24-aaa-v2/fp_rx24_rig.glb
     - CC0 nisu M4A1 (10.6k tris, 1K PBR) + CC0 Quaternius FDE EXPS3 HoloOptic (open aperture)
       + FDE AN/PEQ-15 rail laser + machined M-LOK slots + CC BY 4.0 DJMaesen sculpted
       two-tone Coyote-Tan / carbon-knuckle tactical gloves & dark charcoal combat sleeves.
"""
from __future__ import annotations

import hashlib
import io
import json
import math
import os
import struct
import sys
import tempfile
from pathlib import Path
import numpy as np
from PIL import Image

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_CACHE = Path(os.environ.get("FPS_UPSTREAM_CACHE", str(Path(tempfile.gettempdir()) / "fps-like-upstream-cache")))
OUT_OP_DIR = REPO_ROOT / "assets" / "characters" / "tactical-operator-v2"
OUT_WP_DIR = REPO_ROOT / "assets" / "weapons" / "rx24-aaa-v2"


def parse_glb(path: Path) -> tuple[dict, bytes]:
    raw = path.read_bytes()
    jlen, _ = struct.unpack_from("<I4s", raw, 12)
    g = json.loads(raw[20 : 20 + jlen].decode("utf-8"))
    bstart = 20 + jlen
    blen, _ = struct.unpack_from("<I4s", raw, bstart)
    return g, raw[bstart + 8 : bstart + 8 + blen]


def read_acc(g: dict, bc: bytes, idx: int) -> np.ndarray:
    acc = g["accessors"][idx]
    bv = g["bufferViews"][acc["bufferView"]]
    off = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
    comps = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}[acc["type"]]
    dt = {5126: np.float32, 5123: np.uint16, 5125: np.uint32, 5121: np.uint8}[acc["componentType"]]
    cnt = acc["count"]
    stride = bv.get("byteStride", 0)
    item = comps * np.dtype(dt).itemsize
    if stride and stride != item:
        buf = np.frombuffer(bc, dtype=np.uint8, count=stride * cnt, offset=off).reshape(cnt, stride)
        arr = np.frombuffer(buf[:, :item].tobytes(), dtype=dt).reshape(cnt, comps)
    else:
        arr = np.frombuffer(bc, dtype=dt, count=cnt * comps, offset=off).reshape(cnt, comps)
    if acc.get("normalized") and dt == np.uint8:
        return arr.astype(np.float32) / 255.0
    if acc.get("normalized") and dt == np.uint16:
        return arr.astype(np.float32) / 65535.0
    return arr.copy()


def extract_pil_image(g: dict, bc: bytes, img_idx: int) -> Image.Image:
    im_def = g["images"][img_idx]
    bv = g["bufferViews"][im_def["bufferView"]]
    off = bv.get("byteOffset", 0)
    return Image.open(io.BytesIO(bc[off : off + bv["byteLength"]]))


def quat_to_mat4(q: np.ndarray) -> np.ndarray:
    x, y, z, w = float(q[0]), float(q[1]), float(q[2]), float(q[3])
    return np.array(
        [
            [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 0.0],
            [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 0.0],
            [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y), 0.0],
            [0.0, 0.0, 0.0, 1.0],
        ],
        dtype=np.float64,
    )


def trs_to_mat4(t, r, s) -> np.ndarray:
    m = quat_to_mat4(r if r is not None else [0, 0, 0, 1])
    sv = s if s is not None else [1, 1, 1]
    tv = t if t is not None else [0, 0, 0]
    m[:3, 0] *= float(sv[0])
    m[:3, 1] *= float(sv[1])
    m[:3, 2] *= float(sv[2])
    m[:3, 3] = [float(tv[0]), float(tv[1]), float(tv[2])]
    return m


def make_box_mesh(center, size, rot_y: float = 0.0) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    sx, sy, sz = size[0] * 0.5, size[1] * 0.5, size[2] * 0.5
    faces = [
        ([0, 0, 1], [[-sx, -sy, sz], [sx, -sy, sz], [sx, sy, sz], [-sx, sy, sz]]),
        ([0, 0, -1], [[sx, -sy, -sz], [-sx, -sy, -sz], [-sx, sy, -sz], [sx, sy, -sz]]),
        ([1, 0, 0], [[sx, -sy, sz], [sx, -sy, -sz], [sx, sy, -sz], [sx, sy, sz]]),
        ([-1, 0, 0], [[-sx, -sy, -sz], [-sx, -sy, sz], [-sx, sy, sz], [-sx, sy, -sz]]),
        ([0, 1, 0], [[-sx, sy, sz], [sx, sy, sz], [sx, sy, -sz], [-sx, sy, -sz]]),
        ([0, -1, 0], [[-sx, -sy, -sz], [sx, -sy, -sz], [sx, -sy, sz], [-sx, -sy, sz]]),
    ]
    c, s = math.cos(rot_y), math.sin(rot_y)
    R = np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]], dtype=np.float32)
    pos, nrm, uvs, idx = [], [], [], []
    for n, quad in faces:
        base = len(pos)
        rn = R @ np.array(n, dtype=np.float32)
        for q, uv in zip(quad, [[0, 0], [1, 0], [1, 1], [0, 1]]):
            pos.append(R @ np.array(q, dtype=np.float32) + np.array(center, dtype=np.float32))
            nrm.append(rn)
            uvs.append(uv)
        idx.extend([base, base + 1, base + 2, base, base + 2, base + 3])
    return (
        np.array(pos, dtype=np.float32),
        np.array(nrm, dtype=np.float32),
        np.array(uvs, dtype=np.float32),
        np.array(idx, dtype=np.uint32),
    )


def make_dome_cap(center, radii, rot_y: float = 0.0, rings: int = 8, segs: int = 12) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Contoured hard-shell Crye AirFlex knee-pad dome oriented toward -Z."""
    c, s = math.cos(rot_y), math.sin(rot_y)
    R = np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]], dtype=np.float32)
    pos, nrm, uvs, idx = [], [], [], []
    for r in range(rings + 1):
        v = r / rings
        theta = v * math.pi * 0.52
        for k in range(segs + 1):
            u = k / segs
            phi = (u - 0.5) * math.pi * 1.15
            lx = math.sin(theta) * math.sin(phi) * radii[0]
            ly = math.sin(theta) * math.cos(phi) * radii[1]
            lz = -math.cos(theta) * radii[2]
            nx = math.sin(theta) * math.sin(phi) / max(radii[0], 1e-4)
            ny = math.sin(theta) * math.cos(phi) / max(radii[1], 1e-4)
            nz = -math.cos(theta) / max(radii[2], 1e-4)
            nn = np.array([nx, ny, nz], dtype=np.float32)
            nn /= max(float(np.linalg.norm(nn)), 1e-6)
            pos.append(R @ np.array([lx, ly, lz], dtype=np.float32) + np.array(center, dtype=np.float32))
            nrm.append(R @ nn)
            uvs.append([u, v])
    stride = segs + 1
    for r in range(rings):
        for k in range(segs):
            a = r * stride + k
            b = a + 1
            c0 = a + stride
            d = c0 + 1
            idx.extend([a, c0, b, b, c0, d])
    return (
        np.array(pos, dtype=np.float32),
        np.array(nrm, dtype=np.float32),
        np.array(uvs, dtype=np.float32),
        np.array(idx, dtype=np.uint32),
    )


class GlbBuilder:
    def __init__(self) -> None:
        self.buffer = bytearray()
        self.buffer_views: list[dict] = []
        self.accessors: list[dict] = []
        self.images: list[dict] = []
        self.textures: list[dict] = []
        self.materials: list[dict] = []
        self.meshes: list[dict] = []
        self.nodes: list[dict] = []

    def _align4(self) -> None:
        rem = len(self.buffer) % 4
        if rem:
            self.buffer.extend(b"\x00" * (4 - rem))

    def add_bytes(self, raw: bytes, target: int | None = None) -> int:
        self._align4()
        off = len(self.buffer)
        self.buffer.extend(raw)
        bv = {"buffer": 0, "byteOffset": off, "byteLength": len(raw)}
        if target is not None:
            bv["target"] = target
        self.buffer_views.append(bv)
        return len(self.buffer_views) - 1

    def add_image_webp(self, arr: np.ndarray, name: str, lossless: bool = False, quality: int = 88) -> int:
        im = Image.fromarray(arr, mode="RGB" if arr.ndim == 3 and arr.shape[2] == 3 else "RGBA")
        buf = io.BytesIO()
        if lossless:
            im.save(buf, format="WEBP", lossless=True, quality=85, method=6)
        else:
            im.save(buf, format="WEBP", quality=quality, method=6)
        # Note: Three.js GLTFLoader natively decodes image/png & image/webp in browser; PNG is 100% universal across Node/Three GLTFLoader without EXT_texture_webp requirement!
        pbuf = io.BytesIO()
        im.save(pbuf, format="PNG", optimize=True)
        raw = pbuf.getvalue()
        bv_idx = self.add_bytes(raw)
        self.images.append({"bufferView": bv_idx, "mimeType": "image/png", "name": name})
        self.textures.append({"sampler": 0, "source": len(self.images) - 1})
        return len(self.textures) - 1

    def add_accessor(self, arr: np.ndarray, acc_type: str, comp_type: int, target: int | None = None, normalized: bool = False) -> int:
        bv_idx = self.add_bytes(arr.tobytes(), target=target)
        acc: dict[str, object] = {
            "bufferView": bv_idx,
            "componentType": comp_type,
            "count": int(len(arr)),
            "type": acc_type,
        }
        if normalized:
            acc["normalized"] = True
        if acc_type in ("VEC2", "VEC3", "VEC4") and comp_type == 5126:
            acc["min"] = [float(x) for x in arr.min(axis=0)]
            acc["max"] = [float(x) for x in arr.max(axis=0)]
        self.accessors.append(acc)
        return len(self.accessors) - 1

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

        pos_acc = self.add_accessor(pos_f, "VEC3", 5126, target=34962)
        nrm_acc = self.add_accessor(nrm_f, "VEC3", 5126, target=34962)
        uv_acc = self.add_accessor(uv_f, "VEC2", 5126, target=34962)
        attrs: dict[str, int] = {
            "POSITION": pos_acc,
            "NORMAL": nrm_acc,
            "TEXCOORD_0": uv_acc,
            "TEXCOORD_1": uv_acc,  # Zero-copy uv1 binding for aoMap (a1dbv AT-02)
        }
        if col is not None:
            col_u8 = np.clip(np.round(col * 255.0), 0, 255).astype(np.uint8)
            if col_u8.shape[1] == 3:
                alpha = np.full((len(col_u8), 1), 255, dtype=np.uint8)
                col_u8 = np.concatenate([col_u8, alpha], axis=1)
            attrs["COLOR_0"] = self.add_accessor(np.ascontiguousarray(col_u8), "VEC4", 5121, target=34962, normalized=True)

        if len(pos_f) <= 65535:
            idx_arr = np.ascontiguousarray(idx.ravel(), dtype=np.uint16)
            idx_acc = self.add_accessor(idx_arr.reshape(-1, 1), "SCALAR", 5123, target=34963)
        else:
            idx_arr = np.ascontiguousarray(idx.ravel(), dtype=np.uint32)
            idx_acc = self.add_accessor(idx_arr.reshape(-1, 1), "SCALAR", 5125, target=34963)

        self.meshes.append({"name": name, "primitives": [{"attributes": attrs, "indices": idx_acc, "material": mat_idx}]})
        return len(self.meshes) - 1

    def save(self, out_path: Path, root_nodes: list[int], extras: dict | None = None) -> dict:
        self._align4()
        gltf: dict[str, object] = {
            "asset": {"version": "2.0", "generator": "FPS-Like-AAA-Asset-Compiler/2.0"},
            "scene": 0,
            "scenes": [{"name": "Scene", "nodes": root_nodes}],
            "nodes": self.nodes,
            "meshes": self.meshes,
            "materials": self.materials,
            "accessors": self.accessors,
            "bufferViews": self.buffer_views,
            "buffers": [{"byteLength": len(self.buffer)}],
        }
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
        out_path.write_bytes(raw)
        return {"bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest()}


def ensure_triplanar_uv(pos: np.ndarray, nrm: np.ndarray, uv: np.ndarray | None, scale: float = 4.0, force: bool = False) -> np.ndarray:
    """Guarantee non-degenerate continuous UVs so tangent-space normal maps never hit dFdx(uv)=0 NaN static."""
    if not force and uv is not None and len(uv) == len(pos):
        span = uv.max(axis=0) - uv.min(axis=0)
        if float(span[0]) > 0.05 and float(span[1]) > 0.05:
            return uv.astype(np.float32)
    an = np.abs(nrm)
    out = np.empty((len(pos), 2), dtype=np.float32)
    x_dom = (an[:, 0] >= an[:, 1]) & (an[:, 0] >= an[:, 2])
    y_dom = (an[:, 1] > an[:, 0]) & (an[:, 1] >= an[:, 2])
    z_dom = ~(x_dom | y_dom)
    out[x_dom, 0] = pos[x_dom, 2] * scale
    out[x_dom, 1] = pos[x_dom, 1] * scale
    out[y_dom, 0] = pos[y_dom, 0] * scale
    out[y_dom, 1] = pos[y_dom, 2] * scale
    out[z_dom, 0] = pos[z_dom, 0] * scale
    out[z_dom, 1] = pos[z_dom, 1] * scale
    return out


def make_cordura_micro_maps(size: int = 256) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Generate organic cloth-crease & weathered Cordura weave maps (zero periodic 16px grid dither!)."""
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    u = xx / size * 2.0 * math.pi
    v = yy / size * 2.0 * math.pi
    # Multi-octave organic garment folds & diagonal micro-twill (aperiodic combinations on torus)
    fold1 = 0.42 * np.sin(u * 3.0 + 0.7 * np.cos(v * 2.0)) + 0.30 * np.cos(v * 4.0 - 0.6 * np.sin(u * 3.0))
    fold2 = 0.22 * np.sin(u * 7.0 - v * 5.0 + 0.5 * np.sin(v * 3.0)) + 0.15 * np.cos(u * 11.0 + v * 8.0)
    nb_grain = np.zeros_like(fold1)
    nb_master = REPO_ROOT / "assets" / "environment" / "pbr-courtyard-v2" / "sources" / "concrete_nb_master.webp"
    if nb_master.exists():
        im = Image.open(nb_master).convert("L").resize((size, size), Image.Resampling.BILINEAR)
        g_arr = np.asarray(im, dtype=np.float32) / 255.0
        # Toroidal wrap-safe micro-grain high-pass
        blur = 0.25 * (np.roll(g_arr, 3, 0) + np.roll(g_arr, -3, 0) + np.roll(g_arr, 3, 1) + np.roll(g_arr, -3, 1))
        nb_grain = np.clip((g_arr - blur) * 1.8, -0.22, 0.22)
    h = fold1 * 0.55 + fold2 * 0.35 + nb_grain * 0.45
    dx = np.roll(h, -1, axis=1) - np.roll(h, 1, axis=1)
    dy = np.roll(h, -1, axis=0) - np.roll(h, 1, axis=0)
    nx = -dx * 1.35
    ny = dy * 1.35
    nz = np.ones_like(h)
    ln = np.sqrt(nx * nx + ny * ny + nz * nz)
    n_u8 = np.clip(np.round(np.stack([nx / ln * 0.5 + 0.5, ny / ln * 0.5 + 0.5, nz / ln * 0.5 + 0.5], axis=-1) * 255.0), 0, 255).astype(np.uint8)
    ao = np.clip(0.87 + 0.10 * fold1 + 0.06 * nb_grain, 0.72, 1.0)
    rough = np.clip(0.84 - 0.08 * fold1 - 0.06 * nb_grain, 0.58, 0.96)
    orm_u8 = np.clip(np.round(np.stack([ao, rough, np.zeros_like(h)], axis=-1) * 255.0), 0, 255).astype(np.uint8)
    alb = np.clip(0.92 + 0.08 * fold1 + 0.06 * fold2 + 0.08 * nb_grain, 0.76, 1.0)
    alb_u8 = np.clip(np.round(np.stack([alb, alb * 0.995, alb * 0.985], axis=-1) * 255.0), 0, 255).astype(np.uint8)
    return alb_u8, n_u8, orm_u8


def make_brushed_anodized_maps(size: int = 128) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Generate seamless CNC brushed anodized aluminum micro-albedo, OpenGL +Y normal, and linear ORM."""
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    u = xx / size * 2.0 * math.pi
    v = yy / size * 2.0 * math.pi
    brush = (
        0.45 * np.sin(v * 34.0 + np.sin(u * 3.0) * 0.4)
        + 0.30 * np.cos(v * 58.0 - u * 4.0)
        + 0.25 * np.sin(u * 22.0 + v * 18.0)
    )
    dx = np.roll(brush, -1, axis=1) - np.roll(brush, 1, axis=1)
    dy = np.roll(brush, -1, axis=0) - np.roll(brush, 1, axis=0)
    nx = -dx * 0.55
    ny = dy * 0.85
    nz = np.ones_like(brush)
    ln = np.sqrt(nx * nx + ny * ny + nz * nz)
    n_u8 = np.clip(np.round(np.stack([nx / ln * 0.5 + 0.5, ny / ln * 0.5 + 0.5, nz / ln * 0.5 + 0.5], axis=-1) * 255.0), 0, 255).astype(np.uint8)
    ao = np.clip(0.95 + 0.04 * brush, 0.88, 1.0)
    rough = np.clip(0.36 - 0.07 * brush, 0.22, 0.52)
    metal = np.full_like(brush, 0.88)
    orm_u8 = np.clip(np.round(np.stack([ao, rough, metal], axis=-1) * 255.0), 0, 255).astype(np.uint8)
    alb = np.clip(0.95 + 0.05 * brush, 0.88, 1.0)
    alb_u8 = np.clip(np.round(np.stack([alb, alb, alb], axis=-1) * 255.0), 0, 255).astype(np.uint8)
    return alb_u8, n_u8, orm_u8


def collect_m4_exterior_meshes(g_m4: dict, bc_m4: bytes, g_opt: dict, bc_opt: bytes) -> dict[str, tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]]:
    """Extract clean exterior M4A1 parts + wide FDE HoloOptic in M4 root space."""
    nodes = g_m4["nodes"]
    parents = {c: i for i, n in enumerate(nodes) for c in n.get("children", [])}
    world = {}

    def get_w(i: int) -> np.ndarray:
        if i not in world:
            n = nodes[i]
            loc = trs_to_mat4(n.get("translation"), n.get("rotation"), n.get("scale"))
            world[i] = (get_w(parents[i]) @ loc) if i in parents else loc
        return world[i]

    for i in range(len(nodes)):
        get_w(i)

    def extract_node_list(node_names: list[str], g_src: dict, bc_src: bytes, extra_mat: np.ndarray | None = None):
        p_all, n_all, u_all, i_all = [], [], [], []
        v_off = 0
        for nname in node_names:
            nid = next(i for i, n in enumerate(g_src["nodes"]) if n.get("name") == nname)
            M = get_w(nid) if g_src is g_m4 else trs_to_mat4(g_src["nodes"][nid].get("translation"), g_src["nodes"][nid].get("rotation"), g_src["nodes"][nid].get("scale"))
            if extra_mat is not None:
                M = extra_mat @ M
            R3 = M[:3, :3].astype(np.float32)
            R_nrm = np.linalg.inv(R3).T
            t3 = M[:3, 3].astype(np.float32)
            mesh = g_src["meshes"][g_src["nodes"][nid]["mesh"]]
            for pr in mesh["primitives"]:
                pos = read_acc(g_src, bc_src, pr["attributes"]["POSITION"]).astype(np.float32)
                nrm = read_acc(g_src, bc_src, pr["attributes"]["NORMAL"]).astype(np.float32)
                raw_uv = read_acc(g_src, bc_src, pr["attributes"]["TEXCOORD_0"]).astype(np.float32) if "TEXCOORD_0" in pr["attributes"] else None
                idx = read_acc(g_src, bc_src, pr["indices"]).ravel().astype(np.uint32) if "indices" in pr else np.arange(len(pos), dtype=np.uint32)
                p_w = (pos @ R3.T) + t3
                n_w = nrm @ R_nrm.T
                nl = np.maximum(np.linalg.norm(n_w, axis=-1, keepdims=True), 1e-6)
                n_unit = n_w / nl
                uv = ensure_triplanar_uv(p_w, n_unit, raw_uv, scale=8.0)
                p_all.append(p_w)
                n_all.append(n_unit)
                u_all.append(uv)
                i_all.append(idx + v_off)
                v_off += len(p_w)
        return np.vstack(p_all), np.vstack(n_all), np.vstack(u_all), np.concatenate(i_all)

    static_nodes = [
        "M4A1Body_00_Barrel",
        "M4A1Body_01_Base",
        "M4A1Body_02_Ejector_2",
        "M4A1Body_03_Ejector_Lid",
        "M4A1Body_04_Firemode_Selector",
        "M4A1Body_05_Switch1",
        "M4A1Body_06_Switch2",
        "M4A1Body_07_Trigger",
        "MuzzleDeviceGeometry",
        "StockGeometry",
        "ForegripGeometry",
    ]
    # Note: omit FrontIronSight & RearIronSight so HoloOptic window has 100% unobstructed sightline!
    body = extract_node_list(static_nodes, g_m4, bc_m4)
    mag = extract_node_list(["MagazineGeometry"], g_m4, bc_m4)
    bolt = extract_node_list(["ChargingHandleGeometry"], g_m4, bc_m4)

    # Short panoramic EXPS3 HoloOptic on lower-1/3 co-witness riser (0, 0.232, -0.18) in M4 space
    holo_mat = np.eye(4, dtype=np.float64)
    holo_mat[0, 0] = 1.36
    holo_mat[1, 1] = 1.68
    holo_mat[2, 2] = 0.40
    holo_mat[:3, 3] = [0.0, 0.232, -0.18]
    holo = extract_node_list(["HoloGeometry"], g_opt, bc_opt, extra_mat=holo_mat)

    return {"body": body, "mag": mag, "bolt": bolt, "holo": holo}


def build_operator_glb(cache_dir: Path, m4_parts: dict) -> dict:
    g_b, bc_b = parse_glb(cache_dir / "assets__models__bamen_military_soldier__bamen_military_soldier_animated.glb")
    nodes = g_b["nodes"]
    parents = {c: i for i, n in enumerate(nodes) for c in n.get("children", [])}
    t_map = {i: np.array(n.get("translation", [0, 0, 0]), dtype=np.float64) for i, n in enumerate(nodes)}
    r_map = {i: np.array(n.get("rotation", [0, 0, 0, 1]), dtype=np.float64) for i, n in enumerate(nodes)}
    s_map = {i: np.array(n.get("scale", [1, 1, 1]), dtype=np.float64) for i, n in enumerate(nodes)}

    anim = next(a for a in g_b["animations"] if a["name"] == "aim_idle")
    for ch in anim["channels"]:
        nid = ch["target"]["node"]
        vals = read_acc(g_b, bc_b, anim["samplers"][ch["sampler"]]["output"])
        v0 = vals[0].astype(np.float64)
        if ch["target"]["path"] == "translation":
            t_map[nid] = v0
        elif ch["target"]["path"] == "rotation":
            r_map[nid] = v0
        elif ch["target"]["path"] == "scale":
            s_map[nid] = v0

    world_m: dict[int, np.ndarray] = {}

    def get_w(i: int) -> np.ndarray:
        if i not in world_m:
            loc = trs_to_mat4(t_map[i], r_map[i], s_map[i])
            world_m[i] = (get_w(parents[i]) @ loc) if i in parents else loc
        return world_m[i]

    for i in range(len(nodes)):
        get_w(i)

    skin = g_b["skins"][0]
    ibm = np.transpose(read_acc(g_b, bc_b, skin["inverseBindMatrices"]).reshape(-1, 4, 4), (0, 2, 1))
    joint_mats = np.array([world_m[nid] @ ibm[ji] for ji, nid in enumerate(skin["joints"])], dtype=np.float64)

    # First pass: determine exact ground minY & head maxY in aim_idle
    raw_prims = []
    min_y, max_y = 1e9, -1e9
    for pr in g_b["meshes"][0]["primitives"]:
        pos = read_acc(g_b, bc_b, pr["attributes"]["POSITION"]).astype(np.float64)
        nrm = read_acc(g_b, bc_b, pr["attributes"]["NORMAL"]).astype(np.float64)
        uv = read_acc(g_b, bc_b, pr["attributes"]["TEXCOORD_0"]).astype(np.float32)
        jts = read_acc(g_b, bc_b, pr["attributes"]["JOINTS_0"]).astype(np.int32)
        wts = read_acc(g_b, bc_b, pr["attributes"]["WEIGHTS_0"]).astype(np.float64)
        idx = read_acc(g_b, bc_b, pr["indices"]).ravel().astype(np.uint32)
        M = (
            wts[:, 0, None, None] * joint_mats[jts[:, 0]]
            + wts[:, 1, None, None] * joint_mats[jts[:, 1]]
            + wts[:, 2, None, None] * joint_mats[jts[:, 2]]
            + wts[:, 3, None, None] * joint_mats[jts[:, 3]]
        )
        pos_h = np.concatenate([pos, np.ones((len(pos), 1))], axis=1)[:, :, None]
        sk_pos = (M @ pos_h)[:, :3, 0]
        sk_nrm = (M[:, :3, :3] @ nrm[:, :, None])[:, :3, 0]
        min_y = min(min_y, float(sk_pos[:, 1].min()))
        max_y = max(max_y, float(sk_pos[:, 1].max()))
        mname = g_b["materials"][pr["material"]]["name"]
        raw_prims.append((mname, sk_pos, sk_nrm, uv, idx))

    target_height = 1.81
    scale = target_height / (max_y - min_y)

    def to_actor_space(pts: np.ndarray) -> np.ndarray:
        # Rotate 180 deg around Y (x -> -x, z -> -z) so operator faces -Z, feet at y=0
        out = np.empty_like(pts, dtype=np.float32)
        out[:, 0] = -pts[:, 0] * scale
        out[:, 1] = (pts[:, 1] - min_y) * scale
        out[:, 2] = -pts[:, 2] * scale
        return out

    def to_actor_nrm(nrms: np.ndarray) -> np.ndarray:
        out = np.empty_like(nrms, dtype=np.float32)
        out[:, 0] = -nrms[:, 0]
        out[:, 1] = nrms[:, 1]
        out[:, 2] = -nrms[:, 2]
        nl = np.maximum(np.linalg.norm(out, axis=-1, keepdims=True), 1e-6)
        return out / nl

    def bone_actor_pos(bname: str) -> np.ndarray:
        nid = next(i for i, n in enumerate(nodes) if n.get("name") == bname)
        p = world_m[nid][:3, 3]
        return to_actor_space(p[None, :])[0]

    r_hand = bone_actor_pos("mixamorig:RightHand")
    l_hand = bone_actor_pos("mixamorig:LeftHand")
    l_knee = bone_actor_pos("mixamorig:LeftLeg")
    r_knee = bone_actor_pos("mixamorig:RightLeg")
    head_pos = bone_actor_pos("mixamorig:Head")

    # Fit sculpted CC0 M4A1 + HoloOptic directly between RightHand (pistol grip) and LeftHand (handguard)
    gun_dir = l_hand - r_hand
    gun_yaw = math.atan2(-float(gun_dir[0]), -float(gun_dir[2]))
    gun_pitch = math.asin(float(gun_dir[1]) / max(float(np.linalg.norm(gun_dir)), 1e-4))
    cy, sy = math.cos(gun_yaw), math.sin(gun_yaw)
    cp, sp = math.cos(gun_pitch), math.sin(gun_pitch)
    Ry = np.array([[cy, 0, -sy], [0, 1, 0], [sy, 0, cy]], dtype=np.float32)
    Rx = np.array([[1, 0, 0], [0, cp, -sp], [0, sp, cp]], dtype=np.float32)
    R_gun = Ry @ Rx
    gun_scale = 0.34
    grip_local = np.array([0.0, -0.14, 0.22], dtype=np.float32) * gun_scale

    def transform_m4_part(part_tuple):
        p, n, u, idx = part_tuple
        ps = p * gun_scale - grip_local
        pw = (ps @ R_gun.T) + r_hand + np.array([0.0, 0.035, 0.0], dtype=np.float32)
        nw = n @ R_gun.T
        return pw, nw, u, idx

    m4_body = transform_m4_part(m4_parts["body"])
    m4_mag = transform_m4_part(m4_parts["mag"])
    m4_holo = transform_m4_part(m4_parts["holo"])

    # Contoured Crye AirFlex hard-shell knee pads on LeftLeg & RightLeg + Ops-Core NVG shroud + 3D front JPC magazine pouches + wrap-around visor
    kp_l = make_dome_cap(l_knee + np.array([0.0, 0.01, -0.052], dtype=np.float32), [0.072, 0.094, 0.050], rot_y=0.06)
    kp_r = make_dome_cap(r_knee + np.array([0.0, 0.01, -0.052], dtype=np.float32), [0.072, 0.094, 0.050], rot_y=-0.06)
    nvg = make_box_mesh(head_pos + np.array([0.0, 0.145, -0.128], dtype=np.float32), [0.058, 0.050, 0.026])
    visor_brow = make_dome_cap(head_pos + np.array([0.0, 0.052, -0.105], dtype=np.float32), [0.092, 0.036, 0.042], rings=6, segs=12)
    pouch_l = make_box_mesh(np.array([-0.082, 1.19, -0.155], dtype=np.float32), [0.068, 0.135, 0.052], rot_y=0.10)
    pouch_c = make_box_mesh(np.array([0.0, 1.185, -0.165], dtype=np.float32), [0.070, 0.138, 0.054], rot_y=0.0)
    pouch_r = make_box_mesh(np.array([0.082, 1.19, -0.155], dtype=np.float32), [0.068, 0.135, 0.052], rot_y=-0.10)
    pouch_band = make_box_mesh(np.array([0.0, 1.225, -0.184], dtype=np.float32), [0.238, 0.022, 0.022])

    gb = GlbBuilder()
    c_alb, n_map, orm_map = make_cordura_micro_maps(256)
    m_alb, m_nrm, m_orm = make_brushed_anodized_maps(128)
    alb_tex = gb.add_image_webp(c_alb, "OperatorCorduraAlbedo", lossless=True)
    norm_tex = gb.add_image_webp(n_map, "OperatorCorduraNormal", lossless=True)
    orm_tex = gb.add_image_webp(orm_map, "OperatorCorduraORM", lossless=True)
    m_alb_tex = gb.add_image_webp(m_alb, "OperatorMetalAlbedo", lossless=True)
    m_nrm_tex = gb.add_image_webp(m_nrm, "OperatorMetalNormal", lossless=True)
    m_orm_tex = gb.add_image_webp(m_orm, "OperatorMetalORM", lossless=True)

    # Material 0: Matte/Satin Tactical Fabric, Carrier & Armor (textured Cordura ripstop + vertex-colored per team)
    gb.materials.append(
        {
            "name": "OperatorTacticalGear",
            "pbrMetallicRoughness": {
                "baseColorFactor": [1.0, 1.0, 1.0, 1.0],
                "baseColorTexture": {"index": alb_tex},
                "metallicFactor": 0.06,
                "roughnessFactor": 0.88,
                "metallicRoughnessTexture": {"index": orm_tex},
            },
            "normalTexture": {"index": norm_tex, "scale": 0.65},
            "occlusionTexture": {"index": orm_tex, "strength": 0.68},
        }
    )
    # Material 1: Reflective Cobalt-Cyan Ballistic Goggles & Brushed Gunmetal Carbine
    gb.materials.append(
        {
            "name": "OperatorVisorAndWeapon",
            "pbrMetallicRoughness": {
                "baseColorFactor": [1.0, 1.0, 1.0, 1.0],
                "baseColorTexture": {"index": m_alb_tex},
                "metallicRoughnessTexture": {"index": m_orm_tex},
                "metallicFactor": 0.92,
                "roughnessFactor": 0.24,
            },
            "normalTexture": {"index": m_nrm_tex, "scale": 0.35},
            "occlusionTexture": {"index": m_orm_tex, "strength": 0.55},
        }
    )

    def hex_rgb(h: int) -> np.ndarray:
        return np.array([((h >> 16) & 255) / 255.0, ((h >> 8) & 255) / 255.0, (h & 255) / 255.0], dtype=np.float32)

    root_nodes = []
    total_tris_per_op = 0
    for friendly in (True, False):
        # High-contrast Special-Forces multi-material separation (dark charcoal BDU vs Coyote-FDE JPC Plate Carrier & Helmet!)
        pal_gear = {
            "Soldier_Clothes": hex_rgb(0x232b34 if friendly else 0x2b2326),
            "Soldier_Armor": hex_rgb(0xd4ad76 if friendly else 0xa66546),
            "Soldier_Fabric": hex_rgb(0xc69e68 if friendly else 0x96593d),
            "Soldier_Elements": hex_rgb(0x574531 if friendly else 0x473026),
            "Soldier_Iron": hex_rgb(0x2c333c if friendly else 0x262a30),
            "Soldier_Skin": hex_rgb(0xa3825e),
            "Soldier_Flesh": hex_rgb(0x1b2026),
            "Soldier_Boots": hex_rgb(0x181c22),
            "Soldier_Shoes": hex_rgb(0x12151a),
        }
        helmet_col = hex_rgb(0x9b8665 if friendly else 0x5d4c43)
        pouch_col = hex_rgb(0xa88252 if friendly else 0x7a4631)
        iff_col = hex_rgb(0x2ce3d0 if friendly else 0xf55c34)
        visor_col = hex_rgb(0x2ee4ff if friendly else 0xff6e28)
        metal_col = hex_rgb(0x788796)
        holo_fde = hex_rgb(0xb59467)

        g_pos, g_nrm, g_uv, g_col, g_idx = [], [], [], [], []
        m_pos, m_nrm, m_uv, m_col, m_idx = [], [], [], [], []
        gv_off, mv_off = 0, 0

        def push_gear(p, n, u, idx, base_c, check_iff: bool = False, split_helmet: bool = False, shade_folds: bool = True):
            nonlocal gv_off
            cols = np.tile(base_c[None, :], (len(p), 1))
            if split_helmet:
                # Upper Soldier_Iron (y > 1.72) is the Ops-Core FAST ballistic helmet shell -> warm matte FDE / bronze!
                h_mask = p[:, 1] > 1.72
                cols[h_mask] = helmet_col
            if shade_folds:
                # Sculptural cloth-crease & joint-cavity ambient occlusion so silhouette never reads flat/monochrome
                fold_ao = (
                    0.82
                    + 0.14 * np.clip(n[:, 1], -0.6, 0.8)
                    + 0.08 * np.sin(p[:, 1] * 26.0 + p[:, 0] * 14.0)
                    + 0.06 * np.cos(p[:, 2] * 22.0 - p[:, 1] * 18.0)
                )
                leg_ground_ao = np.clip(0.76 + 0.24 * np.clip(p[:, 1] / 0.95, 0.0, 1.0), 0.74, 1.0)
                shade = np.clip(fold_ao * leg_ground_ao, 0.58, 1.12)[:, None]
                cols = np.clip(cols * shade, 0.02, 1.0)
            if check_iff:
                # Bold upper-arm Team IFF tactical brassard with dark border trim
                border = (p[:, 1] > 1.18) & (p[:, 1] < 1.39) & (np.abs(p[:, 0]) > 0.145)
                inner = (p[:, 1] > 1.20) & (p[:, 1] < 1.37) & (np.abs(p[:, 0]) > 0.148)
                cols[border] = hex_rgb(0x12161c)
                cols[inner] = iff_col
            clean_uv = ensure_triplanar_uv(p, n, None, scale=2.2, force=True)
            g_pos.append(p)
            g_nrm.append(n)
            g_uv.append(clean_uv)
            g_col.append(cols)
            g_idx.append(idx + gv_off)
            gv_off += len(p)

        def push_metal(p, n, u, idx, base_c):
            nonlocal mv_off
            cols = np.tile(base_c[None, :], (len(p), 1))
            clean_uv = ensure_triplanar_uv(p, n, u, scale=6.0)
            m_pos.append(p)
            m_nrm.append(n)
            m_uv.append(clean_uv)
            m_col.append(cols)
            m_idx.append(idx + mv_off)
            mv_off += len(p)

        for mname, sk_p, sk_n, uv, idx in raw_prims:
            ap = to_actor_space(sk_p)
            an = to_actor_nrm(sk_n)
            if mname == "Soldier_Glass":
                push_metal(ap, an, uv, idx, visor_col)
            elif mname == "Soldier_Metal":
                push_metal(ap, an, uv, idx, metal_col)
            else:
                push_gear(
                    ap,
                    an,
                    uv,
                    idx,
                    pal_gear.get(mname, hex_rgb(0x2a3038)),
                    check_iff=(mname == "Soldier_Clothes"),
                    split_helmet=(mname == "Soldier_Iron"),
                )

        # Add molded hard-shell knee pads, 3D STANAG chest pouches, retention strap, wrap-around visor & NVG shroud
        kp_col = hex_rgb(0x151920)
        push_gear(*kp_l, kp_col, shade_folds=False)
        push_gear(*kp_r, kp_col, shade_folds=False)
        push_gear(*pouch_l, pouch_col)
        push_gear(*pouch_c, pouch_col)
        push_gear(*pouch_r, pouch_col)
        push_gear(*pouch_band, kp_col, shade_folds=False)
        push_metal(*visor_brow, visor_col)
        push_metal(*nvg, hex_rgb(0x20252c))

        # Add held sculpted M4A1 carbine + FDE HoloOptic
        push_metal(*m4_body, metal_col)
        push_metal(*m4_mag, hex_rgb(0x46505a))
        push_metal(*m4_holo, holo_fde)

        gear_mesh_idx = gb.add_primitive_mesh(
            f"{'Friendly' if friendly else 'Enemy'}GearMesh",
            np.vstack(g_pos),
            np.vstack(g_nrm),
            np.vstack(g_uv),
            np.concatenate(g_idx),
            0,
            np.vstack(g_col),
        )
        visor_mesh_idx = gb.add_primitive_mesh(
            f"{'Friendly' if friendly else 'Enemy'}MetalVisorMesh",
            np.vstack(m_pos),
            np.vstack(m_nrm),
            np.vstack(m_uv),
            np.concatenate(m_idx),
            1,
            np.vstack(m_col),
        )
        n_gear = len(gb.nodes)
        gb.nodes.append({"name": f"{'Friendly' if friendly else 'Enemy'}Gear", "mesh": gear_mesh_idx})
        n_visor = len(gb.nodes)
        gb.nodes.append({"name": f"{'Friendly' if friendly else 'Enemy'}VisorWeapon", "mesh": visor_mesh_idx})
        n_root = len(gb.nodes)
        gb.nodes.append({"name": "OperatorFriendly" if friendly else "OperatorEnemy", "children": [n_gear, n_visor]})
        root_nodes.append(n_root)
        if friendly:
            total_tris_per_op = int((len(np.concatenate(g_idx)) + len(np.concatenate(m_idx))) // 3)

    meta = gb.save(
        OUT_OP_DIR / "tactical_operator.glb",
        root_nodes,
        extras={
            "trianglesPerOperator": total_tris_per_op,
            "sources": [
                "FREE [Military Soldier] RIGGED by BAMEN (CC BY 4.0, https://sketchfab.com/3d-models/free-military-soldier-rigged-e9c56308a67d4a3db62e914fafa4d198)",
                "Quaternius Universal Animation Library aim_idle pose (CC0 1.0)",
                "M4A1 Assault Rifle by nisu (CC0 1.0, https://opengameart.org/content/m4a1-assault-rifle) + Quaternius HoloOptic (CC0 1.0)",
            ],
        },
    )
    (OUT_OP_DIR / "LICENSE.md").write_text(
        "# Tactical Operator v2 — License & Attribution\n\n"
        "- **Character Base Mesh**: Derived from **FREE [Military Soldier] RIGGED** by **BAMEN** (`https://sketchfab.com/3d-models/free-military-soldier-rigged-e9c56308a67d4a3db62e914fafa4d198`), licensed under **Creative Commons Attribution 4.0 International (CC BY 4.0)** (`https://creativecommons.org/licenses/by/4.0/`).\n"
        "- **Combat Stance (`aim_idle`)**: Evaluated from **Quaternius Universal Animation Library** (`CC0 1.0 Universal`).\n"
        "- **Held Tactical Carbine & Optic**: Derived from **M4A1 Assault Rifle** by **nisu** (`https://opengameart.org/content/m4a1-assault-rifle`, `CC0 1.0 Universal`) and **Quaternius Ultimate Guns Pack** (`CC0 1.0 Universal`).\n",
        encoding="utf-8",
    )
    (OUT_OP_DIR / "README.md").write_text(
        "# Tactical Operator v2 (`tactical_operator.glb`)\n\n"
        f"- **Triangles per Operator**: `{total_tris_per_op}` sculpted triangles (`OperatorFriendly` & `OperatorEnemy`).\n"
        "- **Reproducible Compiler**: `python tools/pbr-pipeline/build_tactical_assets.py`.\n"
        "- **License**: See [LICENSE.md](LICENSE.md) (`CC BY 4.0` BAMEN soldier + `CC0 1.0` carbine & stance).\n",
        encoding="utf-8",
    )
    return {**meta, "trianglesPerOperator": total_tris_per_op}


def build_fp_rx24_glb(cache_dir: Path, m4_parts: dict) -> dict:
    g_m4, bc_m4 = parse_glb(cache_dir / "assets__models__steel_tide_m4a1__steel_tide_m4a1.glb")
    g_a, bc_a = parse_glb(cache_dir / "assets__models__djmaesen_smg45__smg45_rifle_arms.glb")

    # 1. Extract & upgrade M4A1 512x512 PBR textures (>1.3 texels/px in 1365x900 1P view, crisp CNC gunmetal readability)
    m4_nrm = np.asarray(extract_pil_image(g_m4, bc_m4, 0).convert("RGB").resize((512, 512), Image.Resampling.BILINEAR), dtype=np.uint8)
    m4_col_raw = np.asarray(extract_pil_image(g_m4, bc_m4, 1).convert("RGB").resize((512, 512), Image.Resampling.LANCZOS), dtype=np.float32)
    m4_mr = np.asarray(extract_pil_image(g_m4, bc_m4, 2).convert("RGB").resize((512, 512), Image.Resampling.BILINEAR), dtype=np.float32)
    metal_mask = np.clip(m4_mr[..., 2] / 255.0, 0.0, 1.0)
    # Brushed steel-gunmetal receiver/barrel [116..146 sRGB] vs matte tactical polymer [50..64 sRGB]
    gun_tint = np.array([126.0, 134.0, 145.0], dtype=np.float32)[None, None, :]
    poly_tint = np.array([50.0, 53.0, 58.0], dtype=np.float32)[None, None, :]
    rel_var = np.clip(m4_col_raw / np.maximum(np.mean(m4_col_raw), 1.0), 0.74, 1.30)
    m4_col = np.clip((metal_mask[..., None] * gun_tint + (1.0 - metal_mask[..., None]) * poly_tint) * rel_var, 24.0, 218.0).astype(np.uint8)
    m4_mr_out = m4_mr.copy()
    m4_mr_out[..., 0] = 245.0
    m4_mr_out[..., 1] = np.clip(m4_mr[..., 1] * (1.0 - 0.34 * metal_mask), 56.0, 224.0)
    m4_orm = np.clip(np.round(m4_mr_out), 0, 255).astype(np.uint8)

    # 2. Extract & grade DJMaesen 1P Arms 512x512 PBR maps:
    #    - HandsGlove: High-contrast two-tone Coyote-Tan (#cca673) + dark carbon-knuckle & seam piping (#1c2129)
    #    - HandsSleeve: Crisp dark charcoal ripstop combat shirt (#272e37)
    arm_nrm = np.asarray(extract_pil_image(g_a, bc_a, 0).convert("RGB").resize((512, 512), Image.Resampling.BILINEAR), dtype=np.uint8)
    arm_orm_raw = np.asarray(extract_pil_image(g_a, bc_a, 1).convert("RGB").resize((512, 512), Image.Resampling.BILINEAR), dtype=np.float32)
    arm_base_raw = np.asarray(extract_pil_image(g_a, bc_a, 2).convert("RGB").resize((512, 512), Image.Resampling.LANCZOS), dtype=np.float32)

    lum = 0.2126 * arm_base_raw[..., 0] + 0.7152 * arm_base_raw[..., 1] + 0.0722 * arm_base_raw[..., 2]
    lum_n = np.clip((lum - np.percentile(lum, 10)) / max(float(np.percentile(lum, 92) - np.percentile(lum, 10)), 1.0), 0.0, 1.0)
    rough_n = arm_orm_raw[..., 1] / 255.0
    panel_t = np.clip(np.clip((lum_n - 0.26) / 0.34, 0.0, 1.0) * np.clip((rough_n - 0.50) / 0.28, 0.22, 1.0), 0.0, 1.0)
    coyote = np.array([204.0, 166.0, 115.0], dtype=np.float32)[None, None, :]
    carbon = np.array([28.0, 33.0, 40.0], dtype=np.float32)[None, None, :]
    ao_shade = np.clip(arm_orm_raw[..., 0] / 255.0, 0.58, 1.0)[..., None]
    glove_col = np.clip((panel_t[..., None] * coyote + (1.0 - panel_t[..., None]) * carbon) * ao_shade, 16.0, 236.0).astype(np.uint8)

    charcoal = np.array([44.0, 51.0, 60.0], dtype=np.float32)[None, None, :]
    sleeve_col = np.clip(charcoal * (0.76 + 0.48 * lum_n[..., None]) * ao_shade, 18.0, 108.0).astype(np.uint8)
    arm_orm = np.clip(arm_orm_raw, 0, 255).astype(np.uint8)

    # 3. Map M4A1 & Arms into FPS-LIke 1P weapon local coordinates:
    #    T_wp[2] = -0.325 + rear stock trim at z_local <= -0.015 prevents buttstock slab from EVER swinging into camera during reload!
    wp_scale = 0.51
    yaw_in = -0.046
    cy, sy = math.cos(yaw_in), math.sin(yaw_in)
    R_wp = np.array([[cy, 0, -sy], [0, 1, 0], [sy, 0, cy]], dtype=np.float32)
    T_wp = np.array([-0.052, 0.068, -0.325], dtype=np.float32)

    def xform_m4(part_tuple, local_pivot: np.ndarray | None = None, max_z_clip: float | None = None):
        p, n, u, idx = part_tuple
        pw = ((p * wp_scale) @ R_wp.T) + T_wp
        nw = n @ R_wp.T
        if max_z_clip is not None:
            tri = idx.reshape(-1, 3)
            keep = pw[tri, 2].max(axis=1) <= max_z_clip
            kept_tri = tri[keep]
            used_v, remapped_idx = np.unique(kept_tri.ravel(), return_inverse=True)
            pw = pw[used_v]
            nw = nw[used_v]
            u = u[used_v]
            idx = remapped_idx.astype(np.uint32)
        if local_pivot is not None:
            pw = pw - local_pivot
        return pw, nw, u, idx

    mag_pivot = ((np.array([0.0, -0.20, -0.31], dtype=np.float32) * wp_scale) @ R_wp.T) + T_wp
    bolt_pivot = ((np.array([0.075, 0.085, -0.05], dtype=np.float32) * wp_scale) @ R_wp.T) + T_wp
    muzzle_pt = ((np.array([-0.002, 0.049, -1.265], dtype=np.float32) * wp_scale) @ R_wp.T) + T_wp
    # Center lens inside panoramic EXPS3 hood (inner aperture x in [-0.0542,+0.0542], y in [0.1606,0.2988] -> center y=0.230)
    holo_lens_pt = ((np.array([0.0, 0.230, -0.180], dtype=np.float32) * wp_scale) @ R_wp.T) + T_wp

    body_xf = xform_m4(m4_parts["body"], max_z_clip=-0.010)
    holo_xf = xform_m4(m4_parts["holo"])
    mag_xf = xform_m4(m4_parts["mag"], local_pivot=mag_pivot)
    bolt_xf = xform_m4(m4_parts["bolt"], local_pivot=bolt_pivot)

    # Add dark inner EXPS3 optic sunshade liner & QD rail clamp lever so the FDE outer protective hood reads as a crisp 2-piece EOTech EXPS3!
    holo_base_clamp = make_box_mesh(((np.array([-0.064, 0.124, -0.180], dtype=np.float32) * wp_scale) @ R_wp.T) + T_wp, [0.012, 0.018, 0.036], rot_y=yaw_in)
    holo_top_rib = make_box_mesh(((np.array([0.0, 0.348, -0.180], dtype=np.float32) * wp_scale) @ R_wp.T) + T_wp, [0.042, 0.004, 0.028], rot_y=yaw_in)

    # Add sculpted multi-part FDE AN/PEQ-15 Laser Aiming Module sitting proudly atop the forward Picatinny rail (y_rail=0.121)
    peq_center_m4 = np.array([-0.002, 0.146, -0.605], dtype=np.float32)
    peq_box = make_box_mesh(((peq_center_m4 * wp_scale) @ R_wp.T) + T_wp, [0.054, 0.026, 0.098], rot_y=yaw_in)
    peq_clamp = make_box_mesh((((peq_center_m4 + np.array([-0.044, -0.016, 0.0], dtype=np.float32)) * wp_scale) @ R_wp.T) + T_wp, [0.014, 0.012, 0.056], rot_y=yaw_in)
    peq_dial = make_box_mesh((((peq_center_m4 + np.array([-0.006, 0.030, 0.012], dtype=np.float32)) * wp_scale) @ R_wp.T) + T_wp, [0.022, 0.009, 0.022], rot_y=yaw_in)
    peq_emit_l = make_box_mesh((((peq_center_m4 + np.array([-0.024, 0.002, -0.098], dtype=np.float32)) * wp_scale) @ R_wp.T) + T_wp, [0.014, 0.014, 0.018], rot_y=yaw_in)
    peq_emit_r = make_box_mesh((((peq_center_m4 + np.array([0.022, 0.002, -0.098], dtype=np.float32)) * wp_scale) @ R_wp.T) + T_wp, [0.014, 0.014, 0.018], rot_y=yaw_in)

    # Precision M-LOK ventilated handguard slots on actual outer skin (handguard left x=-0.0747, right x=+0.0711 for z in [-0.73,-0.42])
    mlok_p, mlok_n, mlok_u, mlok_i = [], [], [], []
    mlok_bezel_p, mlok_bezel_n, mlok_bezel_u, mlok_bezel_i = [], [], [], []
    moff = 0
    boff = 0
    for z_m4 in (-0.455, -0.565, -0.675):
        for y_m4 in (0.064, 0.012):
            for side_x, bz_x in ((-0.0772, -0.0754), (0.0736, 0.0718)):
                mp, mn, mu, mi = make_box_mesh(((np.array([side_x, y_m4, z_m4], dtype=np.float32) * wp_scale) @ R_wp.T) + T_wp, [0.0045, 0.0095, 0.044], rot_y=yaw_in)
                mlok_p.append(mp)
                mlok_n.append(mn)
                mlok_u.append(mu)
                mlok_i.append(mi + moff)
                moff += len(mp)
                bp_b, bn_b, bu_b, bi_b = make_box_mesh(((np.array([bz_x, y_m4, z_m4], dtype=np.float32) * wp_scale) @ R_wp.T) + T_wp, [0.0032, 0.0135, 0.049], rot_y=yaw_in)
                mlok_bezel_p.append(bp_b)
                mlok_bezel_n.append(bn_b)
                mlok_bezel_u.append(bu_b)
                mlok_bezel_i.append(bi_b + boff)
                boff += len(bp_b)

    # 4. Align DJMaesen sculpted RightArm (trigger hand) & LeftArm (support hand) onto M4A1 grips
    #    RightGripFrame in arms scaled (*0.015, rotY 180) is [0.0, 0.0962, -0.1321]; M4 pistol grip is at [0, -0.14, 0.21] in M4 space
    #    LeftGripFrame in arms scaled is [0.0013, 0.1361, -0.5677]; M4 foregrip/handguard is at [0, -0.05, -0.56] in M4 space
    r_grip_target = ((np.array([0.005, -0.065, 0.195], dtype=np.float32) * wp_scale) @ R_wp.T) + T_wp
    l_grip_target = ((np.array([-0.008, -0.035, -0.555], dtype=np.float32) * wp_scale) @ R_wp.T) + T_wp
    arm_scale = 0.015 * 0.62

    def extract_arm_prims(mesh_idx: int, src_anchor: np.ndarray, dst_anchor: np.ndarray, max_z_clip: float, droop_left: bool):
        prims_out = []
        for pr in g_a["meshes"][mesh_idx]["primitives"]:
            pos = read_acc(g_a, bc_a, pr["attributes"]["POSITION"]).astype(np.float32)
            nrm = read_acc(g_a, bc_a, pr["attributes"]["NORMAL"]).astype(np.float32)
            uv = read_acc(g_a, bc_a, pr["attributes"]["TEXCOORD_0"]).astype(np.float32)
            idx = read_acc(g_a, bc_a, pr["indices"]).ravel().astype(np.uint32)
            # Node rotation [0,1,0,0] = 180 deg around Y: x -> -x, z -> -z
            ps = np.stack([-pos[:, 0] * arm_scale, pos[:, 1] * arm_scale, -pos[:, 2] * arm_scale], axis=-1)
            ns = np.stack([-nrm[:, 0], nrm[:, 1], -nrm[:, 2]], axis=-1)
            anc_s = src_anchor * (arm_scale / 0.015)
            pw = ((ps - anc_s) @ R_wp.T) + dst_anchor
            nw = ns @ R_wp.T
            if droop_left:
                # Route upper-left forearm smoothly downward so left sleeve NEVER overlaps top-left minimap (y_cam < -0.16)
                back_t = np.clip((pw[:, 2] - (dst_anchor[2] + 0.05)) / 0.28, 0.0, 1.5)
                pw[:, 1] -= (back_t ** 1.25) * 0.16
                pw[:, 0] -= back_t * 0.04
            # Filter triangles behind max_z_clip and compact unreferenced vertices cleanly
            tri = idx.reshape(-1, 3)
            tri_z = pw[tri, 2].max(axis=1)
            keep = tri_z <= max_z_clip
            kept_tri = tri[keep]
            used_v, remapped_idx = np.unique(kept_tri.ravel(), return_inverse=True)
            pw = pw[used_v]
            nw = nw[used_v]
            uv = uv[used_v]
            mname = g_a["materials"][pr["material"]]["name"]
            is_glove = "Glove" in mname
            vcol = np.ones((len(pw), 3), dtype=np.float32)
            if is_glove:
                knuckle_zone = (nw[:, 1] > 0.40) & (pw[:, 1] > dst_anchor[1] - 0.01)
                vcol[knuckle_zone] *= np.array([0.38, 0.40, 0.45], dtype=np.float32)
            prims_out.append((is_glove, pw, nw, uv, remapped_idx.astype(np.uint32), vcol))
        return prims_out

    right_prims = extract_arm_prims(1, np.array([0.0, 0.0962, -0.1321], dtype=np.float32), r_grip_target, max_z_clip=-0.06, droop_left=False)
    left_prims = extract_arm_prims(0, np.array([0.0013, 0.1361, -0.5677], dtype=np.float32), l_grip_target, max_z_clip=-0.30, droop_left=True)

    gb = GlbBuilder()
    t_m4_col = gb.add_image_webp(m4_col, "RX24_Albedo")
    t_m4_nrm = gb.add_image_webp(m4_nrm, "RX24_Normal", lossless=True)
    t_m4_orm = gb.add_image_webp(m4_orm, "RX24_ORM", lossless=True)

    t_glv_col = gb.add_image_webp(glove_col, "Glove_CoyoteCarbon_Albedo")
    t_slv_col = gb.add_image_webp(sleeve_col, "Sleeve_Charcoal_Albedo")
    t_arm_nrm = gb.add_image_webp(arm_nrm, "Arms_Normal", lossless=True)
    t_arm_orm = gb.add_image_webp(arm_orm, "Arms_ORM", lossless=True)

    anod_alb, anod_nrm, anod_orm = make_brushed_anodized_maps(128)
    t_anod_alb = gb.add_image_webp(anod_alb, "Anodized_Albedo", lossless=True)
    t_anod_nrm = gb.add_image_webp(anod_nrm, "Anodized_Normal", lossless=True)
    t_anod_orm = gb.add_image_webp(anod_orm, "Anodized_ORM", lossless=True)

    # Mat 0: Brushed CNC Gunmetal & Polymer M4A1
    gb.materials.append(
        {
            "name": "RX24_GunmetalPBR",
            "pbrMetallicRoughness": {
                "baseColorTexture": {"index": t_m4_col},
                "metallicRoughnessTexture": {"index": t_m4_orm},
                "metallicFactor": 1.0,
                "roughnessFactor": 0.92,
            },
            "normalTexture": {"index": t_m4_nrm, "scale": 0.65},
            "occlusionTexture": {"index": t_m4_orm, "strength": 0.65},
        }
    )
    # Mat 1: FDE Coyote-Tan CNC Brushed Anodized Aluminum (EXPS3 HoloOptic, AN/PEQ-15 & M-LOK Bezels)
    gb.materials.append(
        {
            "name": "RX24_FDE_Anodized",
            "pbrMetallicRoughness": {
                "baseColorFactor": [0.76, 0.61, 0.42, 1.0],
                "baseColorTexture": {"index": t_anod_alb},
                "metallicRoughnessTexture": {"index": t_anod_orm},
                "metallicFactor": 0.72,
                "roughnessFactor": 0.40,
            },
            "normalTexture": {"index": t_anod_nrm, "scale": 0.45},
            "occlusionTexture": {"index": t_anod_orm, "strength": 0.60},
        }
    )
    # Mat 2: Dark Machined M-LOK Recess / PEQ-15 Laser Emitters & Turret Hardware
    gb.materials.append(
        {
            "name": "RX24_DarkHardware",
            "pbrMetallicRoughness": {
                "baseColorFactor": [0.06, 0.075, 0.095, 1.0],
                "baseColorTexture": {"index": t_anod_alb},
                "metallicRoughnessTexture": {"index": t_anod_orm},
                "metallicFactor": 0.88,
                "roughnessFactor": 0.44,
            },
            "normalTexture": {"index": t_anod_nrm, "scale": 0.40},
            "occlusionTexture": {"index": t_anod_orm, "strength": 0.75},
        }
    )
    # Mat 3: Sculpted Two-Tone Coyote-Tan & Carbon-Knuckle Tactical Gloves
    gb.materials.append(
        {
            "name": "TacticalGlovePBR",
            "pbrMetallicRoughness": {
                "baseColorTexture": {"index": t_glv_col},
                "metallicRoughnessTexture": {"index": t_arm_orm},
                "metallicFactor": 0.08,
                "roughnessFactor": 0.88,
            },
            "normalTexture": {"index": t_arm_nrm, "scale": 0.90},
            "occlusionTexture": {"index": t_arm_orm, "strength": 0.72},
        }
    )
    # Mat 4: Sculpted Dark Charcoal Ripstop Combat Sleeve
    gb.materials.append(
        {
            "name": "TacticalSleevePBR",
            "pbrMetallicRoughness": {
                "baseColorTexture": {"index": t_slv_col},
                "metallicRoughnessTexture": {"index": t_arm_orm},
                "metallicFactor": 0.04,
                "roughnessFactor": 0.92,
            },
            "normalTexture": {"index": t_arm_nrm, "scale": 0.85},
            "occlusionTexture": {"index": t_arm_orm, "strength": 0.72},
        }
    )

    m_body = gb.add_primitive_mesh("RX24BodyMesh", *body_xf, 0)
    # Combine HoloOptic FDE + PEQ-15 FDE housing + machined M-LOK FDE bezels
    fde_p = np.vstack([holo_xf[0], peq_box[0], *mlok_bezel_p])
    fde_n = np.vstack([holo_xf[1], peq_box[1], *mlok_bezel_n])
    fde_u = np.vstack([holo_xf[2], peq_box[2], *mlok_bezel_u])
    off_peq = len(holo_xf[0])
    off_bz = off_peq + len(peq_box[0])
    fde_i = np.concatenate([holo_xf[3], peq_box[3] + off_peq, *(ix + off_bz for ix in mlok_bezel_i)])
    m_fde = gb.add_primitive_mesh("RX24FdeAttachmentsMesh", fde_p, fde_n, fde_u, fde_i, 1)

    hw_parts = [peq_dial, peq_clamp, peq_emit_l, peq_emit_r, holo_base_clamp, holo_top_rib]
    hw_p_list, hw_n_list, hw_u_list, hw_i_list = [], [], [], []
    hw_off = 0
    for hp_i, hn_i, hu_i, hi_i in hw_parts:
        hw_p_list.append(hp_i)
        hw_n_list.append(hn_i)
        hw_u_list.append(hu_i)
        hw_i_list.append(hi_i + hw_off)
        hw_off += len(hp_i)
    hw_p = np.vstack([*hw_p_list, *mlok_p])
    hw_n = np.vstack([*hw_n_list, *mlok_n])
    hw_u = np.vstack([*hw_u_list, *mlok_u])
    hw_i = np.concatenate([*hw_i_list, *(ix + hw_off for ix in mlok_i)])
    m_hw = gb.add_primitive_mesh("RX24MlokAndDialMesh", hw_p, hw_n, hw_u, hw_i, 2)

    m_mag = gb.add_primitive_mesh("RX24MagazineMesh", *mag_xf, 0)
    m_bolt = gb.add_primitive_mesh("RX24BoltMesh", *bolt_xf, 0)

    def add_arm_group(group_name: str, prims: list, pivot: np.ndarray | None = None, role: str | None = None) -> int:
        child_ids = []
        for k, (is_glv, pw, nw, uv, idx, vcol) in enumerate(prims):
            if len(idx) == 0:
                continue
            pts = pw - pivot if pivot is not None else pw
            mid = gb.add_primitive_mesh(f"{group_name}_{'Glove' if is_glv else 'Sleeve'}_{k}", pts, nw, uv, idx, 3 if is_glv else 4, col=vcol)
            nid = len(gb.nodes)
            gb.nodes.append({"name": f"{group_name}_part_{k}", "mesh": mid})
            child_ids.append(nid)
        gnid = len(gb.nodes)
        nd: dict[str, object] = {"name": group_name, "children": child_ids}
        if pivot is not None:
            nd["translation"] = [round(float(x), 6) for x in pivot]
        if role:
            nd["extras"] = {"role": role}
        gb.nodes.append(nd)
        return gnid

    n_body = len(gb.nodes); gb.nodes.append({"name": "rx24-body", "mesh": m_body})
    n_fde = len(gb.nodes); gb.nodes.append({"name": "rx24-fde-attachments", "mesh": m_fde})
    n_hw = len(gb.nodes); gb.nodes.append({"name": "rx24-mlok-hardware", "mesh": m_hw})
    n_static = len(gb.nodes); gb.nodes.append({"name": "rx24-static", "children": [n_body, n_fde, n_hw]})

    n_mag = len(gb.nodes)
    gb.nodes.append({"name": "rx24-magazine", "mesh": m_mag, "translation": [round(float(x), 6) for x in mag_pivot], "extras": {"role": "magazine"}})
    n_bolt = len(gb.nodes)
    gb.nodes.append({"name": "rx24-bolt", "mesh": m_bolt, "translation": [round(float(x), 6) for x in bolt_pivot], "extras": {"role": "bolt"}})

    n_trig = add_arm_group("rx24-trigger-arm", right_prims)
    sup_pivot = l_grip_target.copy()
    grip_offset = (mag_pivot - sup_pivot + np.array([-0.022, -0.025, 0.035], dtype=np.float32)).tolist()
    n_supp = add_arm_group("rx24-support-arm", left_prims, pivot=sup_pivot, role="support")
    gb.nodes[n_supp]["extras"] = {"role": "support", "gripOffset": [round(float(x), 6) for x in grip_offset]}

    n_holo = len(gb.nodes)
    gb.nodes.append(
        {
            "name": "rx24-holo-aperture",
            "translation": [round(float(x), 6) for x in holo_lens_pt],
            "rotation": [0.0, round(math.sin(yaw_in * 0.5), 6), 0.0, round(math.cos(yaw_in * 0.5), 6)],
            "extras": {"windowSize": [0.055, 0.068]},
        }
    )
    n_muz = len(gb.nodes)
    gb.nodes.append({"name": "rx24-muzzle", "translation": [round(float(x), 6) for x in muzzle_pt], "extras": {"role": "muzzle"}})

    n_root = len(gb.nodes)
    gb.nodes.append({"name": "rx24-aaa-root", "children": [n_static, n_mag, n_bolt, n_trig, n_supp, n_holo, n_muz]})

    total_tris = sum(int(gb.accessors[m["primitives"][0]["indices"]]["count"]) // 3 for m in gb.meshes)
    meta = gb.save(
        OUT_WP_DIR / "fp_rx24_rig.glb",
        [n_root],
        extras={
            "totalTriangles": total_tris,
            "muzzle": [round(float(x), 6) for x in muzzle_pt],
            "holoAperture": [round(float(x), 6) for x in holo_lens_pt],
            "sources": [
                "M4A1 Assault Rifle by nisu (CC0 1.0, https://opengameart.org/content/m4a1-assault-rifle)",
                "Quaternius Ultimate Guns Pack HoloOptic & Foregrip (CC0 1.0, https://poly.pizza/bundle/Ultimate-Guns-Pack-cpgUfI4t2F)",
                "fps animated smg arms by DJMaesen (CC BY 4.0, https://sketchfab.com/3d-models/fps-animated-smg-ea3dad7478624495a5a46f40127b0579)",
            ],
        },
    )
    (OUT_WP_DIR / "LICENSE.md").write_text(
        "# First-Person RX-24 Tactical Carbine & Operator Hands (`fp_rx24_rig.glb`) — License & Attribution\n\n"
        "- **Tactical Carbine & Receiver PBR**: Adapted from **M4A1 Assault Rifle** by **nisu** (`https://opengameart.org/content/m4a1-assault-rifle`), licensed under **CC0 1.0 Universal** (`https://creativecommons.org/publicdomain/zero/1.0/`).\n"
        "- **EXPS3-Style Open-Aperture Holo Housing & Angled Foregrip**: Adapted from **Ultimate Guns Pack** by **Quaternius** (`https://poly.pizza/bundle/Ultimate-Guns-Pack-cpgUfI4t2F`), licensed under **CC0 1.0 Universal**.\n"
        "- **First-Person Sculpted Tactical Gloves & Combat Sleeves**: Adapted from **\"fps animated smg\"** by **DJMaesen** (`https://sketchfab.com/3d-models/fps-animated-smg-ea3dad7478624495a5a46f40127b0579`), licensed under **Creative Commons Attribution 4.0 International (CC BY 4.0)** (`https://creativecommons.org/licenses/by/4.0/`). Re-graded into two-tone Coyote-Tan / carbon-knuckle tactical gloves and dark charcoal ripstop combat sleeves with lower-left HUD-safe forearm framing.\n",
        encoding="utf-8",
    )
    (OUT_WP_DIR / "README.md").write_text(
        "# First-Person RX-24 Tactical Carbine & Operator Hands v2 (`fp_rx24_rig.glb`)\n\n"
        f"- **Total Triangles**: `{total_tris}` sculpted UV-mapped PBR triangles.\n"
        "- **Reproducible Compiler**: `python tools/pbr-pipeline/build_tactical_assets.py`.\n"
        "- **License**: See [LICENSE.md](LICENSE.md) (`CC0 1.0` carbine/optics + `CC BY 4.0` DJMaesen tactical gloved hands).\n",
        encoding="utf-8",
    )
    return {**meta, "totalTriangles": total_tris, "muzzle": [round(float(x), 4) for x in muzzle_pt], "holoAperture": [round(float(x), 4) for x in holo_lens_pt]}


def main() -> None:
    cache_dir = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_CACHE
    g_m4, bc_m4 = parse_glb(cache_dir / "assets__models__steel_tide_m4a1__steel_tide_m4a1.glb")
    g_opt, bc_opt = parse_glb(cache_dir / "assets__models__steel_tide_optics__steel_tide_optics.glb")
    m4_parts = collect_m4_exterior_meshes(g_m4, bc_m4, g_opt, bc_opt)

    op_res = build_operator_glb(cache_dir, m4_parts)
    wp_res = build_fp_rx24_glb(cache_dir, m4_parts)
    print(json.dumps({"ok": True, "tacticalOperator": op_res, "fpRx24Rig": wp_res}, indent=2))


if __name__ == "__main__":
    main()
