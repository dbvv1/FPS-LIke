#!/usr/bin/env python3
"""
glb_meshopt_packer.py — Pure-Python 16-bit KHR_mesh_quantization + EXT_meshopt_compression Supercompression Packer.

Aligned with a1dbv Wave AAA-4 R13 dynamic GLB standard:
  - Packs float32 vertex attributes to 4-byte-aligned 16-bit KHR_mesh_quantization
    (VEC3 SHORT normalized [-1, +1] POSITION/NORMAL, VEC4 UNSIGNED_SHORT normalized COLOR_0/WEIGHTS_0,
     VEC2 UNSIGNED_SHORT normalized TEXCOORD_0/1 with KHR_texture_transform when outside [0, 1]).
  - Preserves dynamic glTF skins via unified per-skin dequantization right-multiply (IBM'_j = IBM_j @ M_dequant)
    and wraps unskinned mesh nodes with non-singular child _q16 TRS nodes (scale = half_extent).
  - Supercompresses attribute bufferViews (EXT_meshopt_compression v0 0xA0) and triangle index bufferViews
    (EXT_meshopt_compression v1 0xE1) compatible with Three.js MeshoptDecoder.
"""
from __future__ import annotations

import copy
import json
import math
from pathlib import Path
import re
import struct
from typing import Any

TRADEMARK_RE = re.compile(
    r"(?:^|[^a-z0-9])(trademark|brand_logo|car_logo|logo_badge|badge_logo|emblem|hood_ornament|license_plate|number_plate|reg_plate|manufacturer_badge)(?:$|[^a-z0-9])",
    re.I,
)
COMP_BYTES = {5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4}
COMP_FMT = {5120: "b", 5121: "B", 5122: "h", 5123: "H", 5125: "I", 5126: "f"}
TYPE_ARITY = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT2": 4, "MAT3": 9, "MAT4": 16}


def _is_int(val: Any) -> bool:
    return isinstance(val, int) and not isinstance(val, bool)


def _dequant(raw: float, ct: int, norm: bool) -> float:
    if not norm or ct == 5126:
        return float(raw)
    if ct == 5120:
        return max(raw / 127.0, -1.0)
    if ct == 5121:
        return raw / 255.0
    if ct == 5122:
        return max(raw / 32767.0, -1.0)
    if ct == 5123:
        return raw / 65535.0
    return float(raw)


def _mat4_identity() -> list[list[float]]:
    return [[1.0 if r == c else 0.0 for c in range(4)] for r in range(4)]


def _mat4_mul(a: list[list[float]], b: list[list[float]]) -> list[list[float]]:
    return [[sum(a[r][k] * b[k][c] for k in range(4)) for c in range(4)] for r in range(4)]


def _mat4_from_col_major(cm: list[float]) -> list[list[float]]:
    return [[cm[c * 4 + r] for c in range(4)] for r in range(4)]


def _mat4_to_col_major(m: list[list[float]]) -> list[float]:
    return [m[r][c] for c in range(4) for r in range(4)]


def encode_meshopt_v0_attributes(raw: bytes, count: int, stride: int) -> bytes:
    """Zero-dep pure-Python EXT_meshopt_compression v0 (0xA0) vertex attribute encoder."""
    if count <= 0 or (stride % 4) != 0 or stride > 256 or len(raw) != count * stride:
        raise ValueError("INVALID_MESHOPT_ENCODE_ATTR_ARGS")
    out = bytearray([0xA0])
    prev_cols = bytearray(raw[:stride])
    max_blk = min((8192 // stride) & ~15, 256)
    done = 0
    while done < count:
        blk_n = min(count - done, max_blk)
        grp_n = (blk_n + 15) // 16
        for bi in range(stride):
            zcol = [0] * (grp_n * 16)
            prev = prev_cols[bi]
            for ei in range(blk_n):
                cur = raw[(done + ei) * stride + bi]
                d = (cur - prev) & 0xFF
                zcol[ei] = ((~(d << 1)) & 0xFF) if (d & 0x80) else ((d << 1) & 0xFF)
                prev = cur
            prev_cols[bi] = prev
            gh = bytearray((grp_n + 3) // 4)
            g_payload = bytearray()
            for gi in range(grp_n):
                gv = zcol[gi * 16 : gi * 16 + 16]
                if all(x == 0 for x in gv):
                    gm = 0
                else:
                    c2 = 4 + sum(1 for x in gv if x >= 3)
                    c4 = 8 + sum(1 for x in gv if x >= 15)
                    if c2 <= c4 and c2 < 16:
                        gm = 1
                        for q in range(4):
                            b_pk = 0
                            for s in range(4):
                                b_pk |= min(gv[q * 4 + s], 3) << (6 - s * 2)
                            g_payload.append(b_pk)
                        for x in gv:
                            if x >= 3:
                                g_payload.append(x)
                    elif c4 < 16:
                        gm = 2
                        for q in range(8):
                            g_payload.append((min(gv[q * 2], 15) << 4) | min(gv[q * 2 + 1], 15))
                        for x in gv:
                            if x >= 15:
                                g_payload.append(x)
                    else:
                        gm = 3
                        g_payload.extend(gv)
                gh[gi >> 2] |= gm << ((gi & 3) * 2)
            out.extend(gh)
            out.extend(g_payload)
        done += blk_n
    if stride < 32:
        out.extend(b"\x00" * (32 - stride))
    out.extend(raw[:stride])
    return bytes(out)


def encode_meshopt_v1_triangles(raw: bytes, count: int, stride: int) -> bytes:
    """Zero-dep pure-Python EXT_meshopt_compression v1 (0xE1) triangle index encoder."""
    if (count % 3) != 0 or stride not in (2, 4) or len(raw) != count * stride:
        raise ValueError("INVALID_MESHOPT_ENCODE_TRI_ARGS")
    tri_cnt = count // 3
    ifmt = "<3H" if stride == 2 else "<3I"
    codeaux = bytes((0x00, 0x76, 0x87, 0x56, 0x67, 0x78, 0xA9, 0x86, 0x65, 0x89, 0x68, 0x98, 0x01, 0x69, 0x00, 0x00))
    codes = bytearray()
    extra = bytearray()
    efifo: list[tuple[int, int] | None] = [None] * 16
    vfifo: list[int | None] = [None] * 16
    ep, vp = 0, 0
    nxt, lst = 0, 0

    def _pe(ea: int, eb: int) -> None:
        nonlocal ep
        efifo[ep] = (ea, eb)
        ep = (ep + 1) & 15

    def _pv(vv: int) -> None:
        nonlocal vp
        vfifo[vp] = vv
        vp = (vp + 1) & 15

    def _find_edge(ea: int, eb: int) -> int:
        for idx_e in range(15):
            if efifo[(ep - 1 - idx_e) & 15] == (ea, eb):
                return idx_e
        return -1

    def _find_vert(vv: int, lo_min: int, lo_max: int) -> int:
        for idx_v in range(lo_min, lo_max + 1):
            if vfifo[(vp - 1 - idx_v) & 15] == vv:
                return idx_v
        return -1

    def _emit_v7_delta(target_v: int) -> None:
        nonlocal lst
        d32 = (target_v - lst) & 0xFFFFFFFF
        lst = target_v & 0xFFFFFFFF
        zz = ((~(d32 << 1)) & 0xFFFFFFFF) if (d32 & 0x80000000) else ((d32 << 1) & 0xFFFFFFFF)
        while zz >= 0x80:
            extra.append((zz & 0x7F) | 0x80)
            zz >>= 7
        extra.append(zz & 0x7F)

    for ti in range(tri_cnt):
        i0, i1, i2 = struct.unpack_from(ifmt, raw, ti * 3 * stride)
        matched = False
        for a, b_i, c_i in ((i0, i1, i2), (i1, i2, i0), (i2, i0, i1)):
            ehi = _find_edge(a, b_i)
            if ehi >= 0:
                if c_i == nxt:
                    codes.append((ehi << 4) | 0)
                    nxt = (nxt + 1) & 0xFFFFFFFF
                    _pe(c_i, b_i); _pe(a, c_i); _pv(c_i)
                else:
                    vlo = _find_vert(c_i, 1, 12)
                    if vlo >= 1:
                        codes.append((ehi << 4) | vlo)
                        _pe(c_i, b_i); _pe(a, c_i)
                    elif c_i == ((lst - 1) & 0xFFFFFFFF):
                        codes.append((ehi << 4) | 13)
                        lst = c_i
                        _pe(c_i, b_i); _pe(a, c_i); _pv(c_i)
                    elif c_i == ((lst + 1) & 0xFFFFFFFF):
                        codes.append((ehi << 4) | 14)
                        lst = c_i
                        _pe(c_i, b_i); _pe(a, c_i); _pv(c_i)
                    else:
                        codes.append((ehi << 4) | 15)
                        _emit_v7_delta(c_i)
                        _pe(c_i, b_i); _pe(a, c_i); _pv(c_i)
                matched = True
                break
        if matched:
            continue
        if i0 == nxt and i1 == ((nxt + 1) & 0xFFFFFFFF) and i2 == ((nxt + 2) & 0xFFFFFFFF):
            codes.append(0xF0)
            nxt = (nxt + 3) & 0xFFFFFFFF
            _pe(i1, i0); _pe(i2, i1); _pe(i0, i2)
            _pv(i0); _pv(i1); _pv(i2)
        else:
            codes.append(0xFF)
            extra.append(0xFF)
            _emit_v7_delta(i0)
            _emit_v7_delta(i1)
            _emit_v7_delta(i2)
            _pe(i1, i0); _pe(i2, i1); _pe(i0, i2)
            _pv(i0); _pv(i1); _pv(i2)
    return bytes([0xE1]) + bytes(codes) + bytes(extra) + codeaux


def _parse_glb_raw(raw: bytes) -> tuple[dict[str, Any], bytes]:
    jlen, _ = struct.unpack_from("<I4s", raw, 12)
    gltf = json.loads(raw[20 : 20 + jlen].decode("utf-8"))
    bstart = 20 + jlen
    blen, _ = struct.unpack_from("<I4s", raw, bstart)
    return gltf, raw[bstart + 8 : bstart + 8 + blen]


def _build_glb_bytes(gltf: dict[str, Any], bin_blob: bytes) -> bytes:
    jbytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    jpad = (4 - (len(jbytes) % 4)) % 4
    if jpad:
        jbytes += b" " * jpad
    bpad = (4 - (len(bin_blob) % 4)) % 4
    if bpad:
        bin_blob = bin_blob + (b"\x00" * bpad)
    total = 12 + 8 + len(jbytes) + 8 + len(bin_blob)
    out = bytearray()
    out.extend(struct.pack("<4sII", b"glTF", 2, total))
    out.extend(struct.pack("<I4s", len(jbytes), b"JSON"))
    out.extend(jbytes)
    out.extend(struct.pack("<I4s", len(bin_blob), b"BIN\x00"))
    out.extend(bin_blob)
    return bytes(out)


def quantize_pack_glb(
    in_path: Path,
    out_path: Path,
    *,
    strip_trademark_nodes: bool = True,
    meshopt_compress: bool = True,
) -> dict[str, Any]:
    """Repacks a float32 GLB into 16-bit KHR_mesh_quantization + EXT_meshopt_compression."""
    raw = in_path.read_bytes()
    gltf_in, bin_in = _parse_glb_raw(raw)
    gltf = copy.deepcopy(gltf_in)
    bvs_in = gltf.get("bufferViews") or []
    accs_in = gltf.get("accessors") or []
    nodes = gltf.get("nodes") or []
    meshes = gltf.get("meshes") or []
    skins = gltf.get("skins") or []
    mats = gltf.get("materials") or []

    if strip_trademark_nodes:
        drop_nodes = {ni for ni, nd in enumerate(nodes) if isinstance(nd, dict) and TRADEMARK_RE.search(str(nd.get("name", "")))}
        if drop_nodes:
            old_to_new = {}
            kept_nodes = []
            for ni, nd in enumerate(nodes):
                if ni not in drop_nodes:
                    old_to_new[ni] = len(kept_nodes)
                    kept_nodes.append(nd)
            for nd in kept_nodes:
                if isinstance(nd, dict) and isinstance(nd.get("children"), list):
                    nd["children"] = [old_to_new[c] for c in nd["children"] if c in old_to_new]
            for sc in gltf.get("scenes", []):
                if isinstance(sc, dict) and isinstance(sc.get("nodes"), list):
                    sc["nodes"] = [old_to_new[c] for c in sc["nodes"] if c in old_to_new]
            for sk in skins:
                if isinstance(sk, dict):
                    if isinstance(sk.get("joints"), list):
                        sk["joints"] = [old_to_new[j] for j in sk["joints"] if j in old_to_new]
                    if sk.get("skeleton") in old_to_new:
                        sk["skeleton"] = old_to_new[sk["skeleton"]]
                    elif "skeleton" in sk:
                        del sk["skeleton"]
            for anim in gltf.get("animations", []):
                if isinstance(anim, dict) and isinstance(anim.get("channels"), list):
                    anim["channels"] = [
                        ch for ch in anim["channels"]
                        if isinstance(ch, dict) and isinstance(ch.get("target"), dict) and ch["target"].get("node") in old_to_new
                    ]
                    for ch in anim["channels"]:
                        ch["target"]["node"] = old_to_new[ch["target"]["node"]]
            gltf["nodes"] = nodes = kept_nodes

    def _get_in_bv_slice(bvi: int) -> bytes:
        bv = bvs_in[bvi]
        bo = bv.get("byteOffset", 0)
        bl = bv["byteLength"]
        return bin_in[bo : bo + bl]

    def _read_acc_floats(ai: int) -> list[tuple[float, ...]]:
        ac = accs_in[ai]
        bv = bvs_in[ac["bufferView"]]
        bv_bytes = _get_in_bv_slice(ac["bufferView"])
        ct, atp, cnt, abo = ac["componentType"], ac["type"], ac["count"], ac.get("byteOffset", 0)
        norm = bool(ac.get("normalized", False))
        ar = TYPE_ARITY[atp]
        esz = COMP_BYTES[ct] * ar
        step = bv.get("byteStride", esz)
        fmt = f"<{ar}{COMP_FMT[ct]}"
        return [tuple(_dequant(v, ct, norm) for v in struct.unpack_from(fmt, bv_bytes, abo + k * step)) for k in range(cnt)]

    new_bin = bytearray()
    new_bvs: list[dict[str, Any]] = []
    new_accs: list[dict[str, Any]] = []
    fb_cursor = 0
    used_meshopt = False

    def _append_bv(
        payload: bytes,
        *,
        stride: int | None = None,
        target: int | None = None,
        meshopt_mode: str | None = None,
        elem_count: int = 0,
        elem_stride: int = 0,
    ) -> int:
        nonlocal fb_cursor, used_meshopt
        pad = (4 - (len(new_bin) % 4)) % 4
        if pad:
            new_bin.extend(b"\x00" * pad)
        if meshopt_compress and meshopt_mode in ("ATTRIBUTES", "TRIANGLES") and elem_count > 0 and elem_stride > 0:
            comp_bytes = (
                encode_meshopt_v0_attributes(payload, elem_count, elem_stride)
                if meshopt_mode == "ATTRIBUTES"
                else encode_meshopt_v1_triangles(payload, elem_count, elem_stride)
            )
            comp_bo = len(new_bin)
            new_bin.extend(comp_bytes)
            fb_pad = (4 - (fb_cursor % 4)) % 4
            fb_bo = fb_cursor + fb_pad
            fb_cursor = fb_bo + len(payload)
            used_meshopt = True
            bv_obj: dict[str, Any] = {
                "buffer": 1,
                "byteOffset": fb_bo,
                "byteLength": len(payload),
                "extensions": {
                    "EXT_meshopt_compression": {
                        "buffer": 0,
                        "byteOffset": comp_bo,
                        "byteLength": len(comp_bytes),
                        "byteStride": elem_stride,
                        "count": elem_count,
                        "mode": meshopt_mode,
                    }
                },
            }
            if stride is not None and target == 34962:
                bv_obj["byteStride"] = stride
            if target is not None:
                bv_obj["target"] = target
            new_bvs.append(bv_obj)
            return len(new_bvs) - 1

        bo = len(new_bin)
        new_bin.extend(payload)
        bv_obj = {"buffer": 0, "byteOffset": bo, "byteLength": len(payload)}
        if stride is not None:
            bv_obj["byteStride"] = stride
        if target is not None:
            bv_obj["target"] = target
        new_bvs.append(bv_obj)
        return len(new_bvs) - 1

    def _copy_raw_acc(ai: int, *, target: int | None = None, compress_triangles: bool = False) -> int:
        ac = copy.deepcopy(accs_in[ai])
        bv = bvs_in[ac["bufferView"]]
        bv_bytes = _get_in_bv_slice(ac["bufferView"])
        ct, atp, cnt, abo = ac["componentType"], ac["type"], ac["count"], ac.get("byteOffset", 0)
        esz = COMP_BYTES[ct] * TYPE_ARITY[atp]
        step = bv.get("byteStride", esz)
        chunks = bytearray()
        for k in range(cnt):
            chunks.extend(bv_bytes[abo + k * step : abo + k * step + esz])
        if target == 34963 and atp == "SCALAR" and ct in (5121, 5123, 5125) and (cnt % 3) == 0:
            ifmt_in = "<" + COMP_FMT[ct]
            idxs = [struct.unpack_from(ifmt_in, chunks, k * COMP_BYTES[ct])[0] for k in range(cnt)]
            max_idx = max(idxs, default=0)
            out_ct, out_esz, out_fmt = (5123, 2, "<H") if max_idx < 65535 else (5125, 4, "<I")
            repacked = b"".join(struct.pack(out_fmt, v) for v in idxs)
            bvi = _append_bv(
                repacked,
                target=34963,
                meshopt_mode=("TRIANGLES" if compress_triangles else None),
                elem_count=cnt,
                elem_stride=out_esz,
            )
            ac["componentType"] = out_ct
            ac["bufferView"] = bvi
            ac["byteOffset"] = 0
            new_accs.append(ac)
            return len(new_accs) - 1
        use_attr_mopt = target == 34962 and (esz % 4) == 0 and esz <= 256
        bvi = _append_bv(
            bytes(chunks),
            stride=(esz if target == 34962 and (esz % 4) == 0 else None),
            target=target,
            meshopt_mode=("ATTRIBUTES" if use_attr_mopt else None),
            elem_count=(cnt if use_attr_mopt else 0),
            elem_stride=(esz if use_attr_mopt else 0),
        )
        ac["bufferView"] = bvi
        ac["byteOffset"] = 0
        new_accs.append(ac)
        return len(new_accs) - 1

    for im in gltf.get("images", []):
        if isinstance(im, dict) and _is_int(im.get("bufferView")):
            im["bufferView"] = _append_bv(_get_in_bv_slice(im["bufferView"]))

    mesh_to_skin: dict[int, int] = {}
    for nd in nodes:
        if isinstance(nd, dict) and _is_int(nd.get("mesh")) and _is_int(nd.get("skin")):
            mesh_to_skin[nd["mesh"]] = nd["skin"]

    skin_pos_bounds: dict[int, list[float]] = {}
    mesh_pos_bounds: dict[int, list[float]] = {}
    for mi, mesh in enumerate(meshes):
        for pr in mesh.get("primitives", []):
            pa_i = pr.get("attributes", {}).get("POSITION")
            if _is_int(pa_i):
                pts = _read_acc_floats(pa_i)
                if pts:
                    b_box = [
                        min(p[0] for p in pts), min(p[1] for p in pts), min(p[2] for p in pts),
                        max(p[0] for p in pts), max(p[1] for p in pts), max(p[2] for p in pts),
                    ]
                    target_dict = skin_pos_bounds if mi in mesh_to_skin else mesh_pos_bounds
                    t_key = mesh_to_skin[mi] if mi in mesh_to_skin else mi
                    if t_key not in target_dict:
                        target_dict[t_key] = b_box
                    else:
                        cur = target_dict[t_key]
                        for d in range(3):
                            cur[d] = min(cur[d], b_box[d])
                            cur[d + 3] = max(cur[d + 3], b_box[d + 3])

    def _box_ch(bb: list[float]) -> tuple[tuple[float, float, float], tuple[float, float, float]]:
        cx, cy, cz = 0.5 * (bb[0] + bb[3]), 0.5 * (bb[1] + bb[4]), 0.5 * (bb[2] + bb[5])
        h_iso = max(0.5 * (bb[3] - bb[0]), 0.5 * (bb[4] - bb[1]), 0.5 * (bb[5] - bb[2]), 1e-4)
        return (cx, cy, cz), (h_iso, h_iso, h_iso)

    used_uv_transform = False
    for mi, mesh in enumerate(meshes):
        sk_i = mesh_to_skin.get(mi)
        c_pos, h_pos = _box_ch(skin_pos_bounds[sk_i] if sk_i is not None else mesh_pos_bounds[mi])
        for pr in mesh.get("primitives", []):
            at = pr.get("attributes", {})
            if _is_int(pr.get("indices")):
                pr["indices"] = _copy_raw_acc(pr["indices"], target=34963, compress_triangles=True)
            uv_acc_cache: dict[int, int] = {}
            for aname in list(at.keys()):
                ai = at[aname]
                if aname == "POSITION":
                    pts = _read_acc_floats(ai)
                    buf_p = bytearray()
                    qmin = [32767, 32767, 32767]
                    qmax = [-32767, -32767, -32767]
                    for x, y, z in pts:
                        qx = max(-32767, min(32767, int(round(((x - c_pos[0]) / h_pos[0]) * 32767.0))))
                        qy = max(-32767, min(32767, int(round(((y - c_pos[1]) / h_pos[1]) * 32767.0))))
                        qz = max(-32767, min(32767, int(round(((z - c_pos[2]) / h_pos[2]) * 32767.0))))
                        for d, qv in enumerate((qx, qy, qz)):
                            qmin[d] = min(qmin[d], qv)
                            qmax[d] = max(qmax[d], qv)
                        buf_p.extend(struct.pack("<4h", qx, qy, qz, 0))
                    bvi = _append_bv(bytes(buf_p), stride=8, target=34962, meshopt_mode="ATTRIBUTES", elem_count=len(pts), elem_stride=8)
                    new_accs.append({
                        "bufferView": bvi,
                        "componentType": 5122,
                        "normalized": True,
                        "count": len(pts),
                        "type": "VEC3",
                        "min": [round(q / 32767.0, 6) for q in qmin],
                        "max": [round(q / 32767.0, 6) for q in qmax],
                    })
                    at[aname] = len(new_accs) - 1
                elif aname == "NORMAL":
                    nrms = _read_acc_floats(ai)
                    buf_n = bytearray()
                    for nx, ny, nz in nrms:
                        ln = math.sqrt(nx * nx + ny * ny + nz * nz) or 1.0
                        buf_n.extend(struct.pack(
                            "<4h",
                            max(-32767, min(32767, int(round((nx / ln) * 32767.0)))),
                            max(-32767, min(32767, int(round((ny / ln) * 32767.0)))),
                            max(-32767, min(32767, int(round((nz / ln) * 32767.0)))),
                            0,
                        ))
                    bvi = _append_bv(bytes(buf_n), stride=8, target=34962, meshopt_mode="ATTRIBUTES", elem_count=len(nrms), elem_stride=8)
                    new_accs.append({"bufferView": bvi, "componentType": 5122, "normalized": True, "count": len(nrms), "type": "VEC3"})
                    at[aname] = len(new_accs) - 1
                elif aname == "TANGENT":
                    tans = _read_acc_floats(ai)
                    buf_t = bytearray()
                    for tv in tans:
                        tx, ty, tz = tv[0], tv[1], tv[2]
                        tw = tv[3] if len(tv) >= 4 else 1.0
                        lt = math.sqrt(tx * tx + ty * ty + tz * tz) or 1.0
                        buf_t.extend(struct.pack(
                            "<4h",
                            max(-32767, min(32767, int(round((tx / lt) * 32767.0)))),
                            max(-32767, min(32767, int(round((ty / lt) * 32767.0)))),
                            max(-32767, min(32767, int(round((tz / lt) * 32767.0)))),
                            32767 if tw >= 0.0 else -32767,
                        ))
                    bvi = _append_bv(bytes(buf_t), stride=8, target=34962, meshopt_mode="ATTRIBUTES", elem_count=len(tans), elem_stride=8)
                    new_accs.append({"bufferView": bvi, "componentType": 5122, "normalized": True, "count": len(tans), "type": "VEC4"})
                    at[aname] = len(new_accs) - 1
                elif aname in ("TEXCOORD_0", "TEXCOORD_1"):
                    if ai in uv_acc_cache:
                        at[aname] = uv_acc_cache[ai]
                        continue
                    uvs = _read_acc_floats(ai)
                    umin, vmin = min(u[0] for u in uvs), min(u[1] for u in uvs)
                    umax, vmax = max(u[0] for u in uvs), max(u[1] for u in uvs)
                    needs_xform = umin < -1e-5 or vmin < -1e-5 or umax > 1.00001 or vmax > 1.00001
                    u_off, v_off = (umin, vmin) if needs_xform else (0.0, 0.0)
                    u_scl, v_scl = (max(umax - umin, 1e-6), max(vmax - vmin, 1e-6)) if needs_xform else (1.0, 1.0)
                    buf_u = bytearray()
                    for u0, v0 in uvs:
                        qu = max(0, min(65535, int(round(((u0 - u_off) / u_scl) * 65535.0))))
                        qv = max(0, min(65535, int(round(((v0 - v_off) / v_scl) * 65535.0))))
                        buf_u.extend(struct.pack("<2H", qu, qv))
                    bvi = _append_bv(bytes(buf_u), stride=4, target=34962, meshopt_mode="ATTRIBUTES", elem_count=len(uvs), elem_stride=4)
                    new_accs.append({"bufferView": bvi, "componentType": 5123, "normalized": True, "count": len(uvs), "type": "VEC2"})
                    new_uv_idx = len(new_accs) - 1
                    uv_acc_cache[ai] = new_uv_idx
                    at[aname] = new_uv_idx
                    if needs_xform and aname == "TEXCOORD_0" and _is_int(pr.get("material")) and 0 <= pr["material"] < len(mats):
                        used_uv_transform = True
                        mat_obj = mats[pr["material"]]
                        pbr_m = mat_obj.get("pbrMetallicRoughness", {})
                        for tinfo in (pbr_m.get("baseColorTexture"), pbr_m.get("metallicRoughnessTexture"), mat_obj.get("normalTexture"), mat_obj.get("occlusionTexture"), mat_obj.get("emissiveTexture")):
                            if isinstance(tinfo, dict):
                                tinfo.setdefault("extensions", {})["KHR_texture_transform"] = {"offset": [u_off, v_off], "scale": [u_scl, v_scl]}
                elif aname == "COLOR_0":
                    cols = _read_acc_floats(ai)
                    buf_c = bytearray()
                    for cv in cols:
                        r, g, b_c = cv[0], cv[1], cv[2]
                        a_c = cv[3] if len(cv) >= 4 else 1.0
                        buf_c.extend(struct.pack(
                            "<4H",
                            max(0, min(65535, int(round(max(0.0, min(1.0, r)) * 65535.0)))),
                            max(0, min(65535, int(round(max(0.0, min(1.0, g)) * 65535.0)))),
                            max(0, min(65535, int(round(max(0.0, min(1.0, b_c)) * 65535.0)))),
                            max(0, min(65535, int(round(max(0.0, min(1.0, a_c)) * 65535.0)))),
                        ))
                    bvi = _append_bv(bytes(buf_c), stride=8, target=34962, meshopt_mode="ATTRIBUTES", elem_count=len(cols), elem_stride=8)
                    new_accs.append({"bufferView": bvi, "componentType": 5123, "normalized": True, "count": len(cols), "type": "VEC4"})
                    at[aname] = len(new_accs) - 1
                elif aname == "JOINTS_0":
                    jts_v = _read_acc_floats(ai)
                    max_j = max((int(round(max(v))) for v in jts_v), default=0)
                    use_u8 = max_j <= 255
                    jst = 4 if use_u8 else 8
                    buf_j = bytearray()
                    for j0, j1, j2, j3 in jts_v:
                        ij = (max(0, int(round(j0))), max(0, int(round(j1))), max(0, int(round(j2))), max(0, int(round(j3))))
                        buf_j.extend(struct.pack("<4B" if use_u8 else "<4H", *ij))
                    bvi = _append_bv(bytes(buf_j), stride=jst, target=34962, meshopt_mode="ATTRIBUTES", elem_count=len(jts_v), elem_stride=jst)
                    new_accs.append({"bufferView": bvi, "componentType": (5121 if use_u8 else 5123), "count": len(jts_v), "type": "VEC4"})
                    at[aname] = len(new_accs) - 1
                elif aname == "WEIGHTS_0":
                    wts = _read_acc_floats(ai)
                    buf_w = bytearray()
                    for w_raw in wts:
                        pos_w = [max(0.0, float(x)) for x in w_raw]
                        sw = sum(pos_w)
                        nw = [x / sw for x in pos_w] if sw > 1e-8 else [1.0, 0.0, 0.0, 0.0]
                        exact_f = [x * 65535.0 for x in nw]
                        qw = [int(math.floor(x)) for x in exact_f]
                        rem = 65535 - sum(qw)
                        order = sorted(range(4), key=lambda c: exact_f[c] - qw[c], reverse=True)
                        for c_idx in order[: max(0, rem)]:
                            qw[c_idx] += 1
                        buf_w.extend(struct.pack("<4H", *qw))
                    bvi = _append_bv(bytes(buf_w), stride=8, target=34962, meshopt_mode="ATTRIBUTES", elem_count=len(wts), elem_stride=8)
                    new_accs.append({"bufferView": bvi, "componentType": 5123, "normalized": True, "count": len(wts), "type": "VEC4"})
                    at[aname] = len(new_accs) - 1
                else:
                    at[aname] = _copy_raw_acc(ai, target=34962)

    for si, sk in enumerate(skins):
        if not isinstance(sk, dict) or not isinstance(sk.get("joints"), list):
            continue
        jcnt = len(sk["joints"])
        if _is_int(sk.get("inverseBindMatrices")):
            old_ibms = [_mat4_from_col_major(list(vals)) for vals in _read_acc_floats(sk["inverseBindMatrices"])]
        else:
            old_ibms = [_mat4_identity() for _ in range(jcnt)]
        if si in skin_pos_bounds:
            c_s, h_s = _box_ch(skin_pos_bounds[si])
            m_deq = [
                [h_s[0], 0.0, 0.0, c_s[0]],
                [0.0, h_s[1], 0.0, c_s[1]],
                [0.0, 0.0, h_s[2], c_s[2]],
                [0.0, 0.0, 0.0, 1.0],
            ]
            old_ibms = [_mat4_mul(ibm, m_deq) for ibm in old_ibms]
        buf_ibm = bytearray()
        for ibm_m in old_ibms:
            buf_ibm.extend(struct.pack("<16f", *_mat4_to_col_major(ibm_m)))
        bvi = _append_bv(bytes(buf_ibm))
        new_accs.append({"bufferView": bvi, "componentType": 5126, "count": len(old_ibms), "type": "MAT4"})
        sk["inverseBindMatrices"] = len(new_accs) - 1

    orig_node_count = len(nodes)
    for ni in range(orig_node_count):
        nd = nodes[ni]
        if isinstance(nd, dict) and _is_int(nd.get("mesh")) and "skin" not in nd and nd["mesh"] in mesh_pos_bounds:
            mi = nd.pop("mesh")
            c_m, h_m = _box_ch(mesh_pos_bounds[mi])
            child_idx = len(nodes)
            nodes.append({
                "name": f"{nd.get('name', f'mesh_{mi}')}_q16",
                "mesh": mi,
                "translation": [round(c_m[0], 6), round(c_m[1], 6), round(c_m[2], 6)],
                "scale": [round(h_m[0], 6), round(h_m[1], 6), round(h_m[2], 6)],
            })
            nd.setdefault("children", []).append(child_idx)

    for anim in gltf.get("animations", []):
        if isinstance(anim, dict):
            for smp in anim.get("samplers", []):
                if isinstance(smp, dict):
                    if _is_int(smp.get("input")):
                        smp["input"] = _copy_raw_acc(smp["input"])
                    if _is_int(smp.get("output")):
                        smp["output"] = _copy_raw_acc(smp["output"])

    ext_add = ["KHR_mesh_quantization"]
    if used_uv_transform:
        ext_add.append("KHR_texture_transform")
    if used_meshopt:
        ext_add.append("EXT_meshopt_compression")
    gltf["extensionsUsed"] = list(dict.fromkeys([*(gltf.get("extensionsUsed") or []), *ext_add]))
    gltf["extensionsRequired"] = list(dict.fromkeys([*(gltf.get("extensionsRequired") or []), *ext_add]))
    gltf["buffers"] = [{"byteLength": len(new_bin)}]
    if used_meshopt:
        gltf["buffers"].append({"byteLength": fb_cursor, "extensions": {"EXT_meshopt_compression": {"fallback": True}}})
    gltf["bufferViews"] = new_bvs
    gltf["accessors"] = new_accs

    out_bytes = _build_glb_bytes(gltf, bytes(new_bin))
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(out_bytes)
    return {
        "bytes": len(out_bytes),
        "inBytes": len(raw),
        "ratio": round(len(out_bytes) / max(1, len(raw)), 4),
        "meshoptCompressed": used_meshopt,
    }
