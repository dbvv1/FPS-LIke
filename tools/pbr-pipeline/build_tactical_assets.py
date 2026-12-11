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
from tactical_atlas_and_props import (
    QuantizedGlbBuilder,
    bake_clean_two_tone_gloves,
    build_sculpted_sidearm_and_beacon,
    crouch_articulate_mesh,
    make_bdu_cloth_maps,
    make_molle_carrier_maps,
    project_cardinal_chart_uvs,
)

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


def make_box_mesh(center, size, rot_y: float = 0.0, rot_z: float = 0.0) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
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
    if rot_z:
        cz, sz_ = math.cos(rot_z), math.sin(rot_z)
        R = R @ np.array([[cz, sz_, 0], [-sz_, cz, 0], [0, 0, 1]], dtype=np.float32)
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


def make_cylinder_mesh(p0, p1, radius: float, segs: int = 16) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Closed smooth cylinder from p0 to p1 with clean UVs and flat endcaps."""
    a = np.array(p0, dtype=np.float32)
    b = np.array(p1, dtype=np.float32)
    axis = b - a
    length = float(np.linalg.norm(axis))
    if length < 1e-6:
        axis = np.array([0.0, 0.0, -1.0], dtype=np.float32)
        length = 1e-3
    else:
        axis = axis / length
    ref = np.array([0.0, 1.0, 0.0], dtype=np.float32) if abs(float(axis[1])) < 0.92 else np.array([1.0, 0.0, 0.0], dtype=np.float32)
    u_vec = np.cross(ref, axis)
    u_vec /= max(float(np.linalg.norm(u_vec)), 1e-6)
    v_vec = np.cross(axis, u_vec)

    pos, nrm, uvs, idx = [], [], [], []
    for i in range(segs + 1):
        t = i / segs
        ang = t * 2.0 * math.pi
        ca, sa = math.cos(ang), math.sin(ang)
        rn = u_vec * ca + v_vec * sa
        pos.append(a + rn * radius)
        nrm.append(rn)
        uvs.append([t, 0.0])
        pos.append(b + rn * radius)
        nrm.append(rn)
        uvs.append([t, 1.0])
    for i in range(segs):
        k = i * 2
        idx.extend([k, k + 2, k + 1, k + 1, k + 2, k + 3])

    c0 = len(pos)
    pos.append(a); nrm.append(-axis); uvs.append([0.5, 0.5])
    for i in range(segs + 1):
        ang = (i / segs) * 2.0 * math.pi
        ca, sa = math.cos(ang), math.sin(ang)
        rn = u_vec * ca + v_vec * sa
        pos.append(a + rn * radius); nrm.append(-axis); uvs.append([0.5 + 0.5 * ca, 0.5 + 0.5 * sa])
    for i in range(segs):
        idx.extend([c0, c0 + 1 + i + 1, c0 + 1 + i])

    c1 = len(pos)
    pos.append(b); nrm.append(axis); uvs.append([0.5, 0.5])
    for i in range(segs + 1):
        ang = (i / segs) * 2.0 * math.pi
        ca, sa = math.cos(ang), math.sin(ang)
        rn = u_vec * ca + v_vec * sa
        pos.append(b + rn * radius); nrm.append(axis); uvs.append([0.5 + 0.5 * ca, 0.5 + 0.5 * sa])
    for i in range(segs):
        idx.extend([c1, c1 + 1 + i, c1 + 1 + i + 1])

    return (
        np.array(pos, dtype=np.float32),
        np.array(nrm, dtype=np.float32),
        np.array(uvs, dtype=np.float32),
        np.array(idx, dtype=np.uint32),
    )


def recompute_vertex_normals(pos: np.ndarray, idx: np.ndarray, weld_ref: np.ndarray | None = None) -> np.ndarray:
    """Area-weighted smooth vertex normals so 3D cloth-fold displacement catches real raking sunlight."""
    tri = idx.reshape(-1, 3)
    v0 = pos[tri[:, 0]]
    v1 = pos[tri[:, 1]]
    v2 = pos[tri[:, 2]]
    fn = np.cross(v1 - v0, v2 - v0)
    acc = np.zeros_like(pos, dtype=np.float64)
    np.add.at(acc, tri[:, 0], fn)
    np.add.at(acc, tri[:, 1], fn)
    np.add.at(acc, tri[:, 2], fn)
    if weld_ref is not None:
        # Average across UV-seam / flat-shaded split duplicates (same rest position) so surfaces shade smoothly without facets
        keys = np.round(weld_ref.astype(np.float64) * 3500.0).astype(np.int64)
        _, inv = np.unique(keys, axis=0, return_inverse=True)
        inv = inv.reshape(-1)
        merged = np.zeros((int(inv.max()) + 1, 3), dtype=np.float64)
        np.add.at(merged, inv, acc)
        acc = merged[inv]
    ln = np.maximum(np.linalg.norm(acc, axis=-1, keepdims=True), 1e-6)
    return (acc / ln).astype(np.float32)


def phong_subdivide_organic(
    pos: np.ndarray, uv: np.ndarray | None, idx: np.ndarray, alpha: float = 0.38
) -> tuple[np.ndarray, np.ndarray, np.ndarray | None, np.ndarray]:
    """1-level curved Phong tessellation (1 -> 4 tris) + position-welded smooth normals to eliminate low-poly faceting."""
    tri = idx.reshape(-1, 3)
    n0 = recompute_vertex_normals(pos, idx, weld_ref=pos)
    p0, p1, p2 = pos[tri[:, 0]], pos[tri[:, 1]], pos[tri[:, 2]]
    na, nb, nc = n0[tri[:, 0]], n0[tri[:, 1]], n0[tri[:, 2]]

    def curved_mid(pa: np.ndarray, pb: np.ndarray, nrm_a: np.ndarray, nrm_b: np.ndarray) -> np.ndarray:
        mid = 0.5 * (pa + pb)
        dab = pb - pa
        proj_a = pa + 0.5 * (dab - np.sum(dab * nrm_a, axis=-1, keepdims=True) * nrm_a)
        proj_b = pb - 0.5 * (dab - np.sum(dab * nrm_b, axis=-1, keepdims=True) * nrm_b)
        return ((1.0 - alpha) * mid + alpha * 0.5 * (proj_a + proj_b)).astype(np.float32)

    m01 = curved_mid(p0, p1, na, nb)
    m12 = curved_mid(p1, p2, nb, nc)
    m20 = curved_mid(p2, p0, nc, na)

    nt = len(tri)
    # 6 vertices per original triangle -> 4 sub-triangles: (0,3,5), (3,1,4), (5,4,2), (3,4,5)
    pos_sub = np.stack([p0, p1, p2, m01, m12, m20], axis=1).reshape(-1, 3).astype(np.float32)
    base = (np.arange(nt, dtype=np.uint32) * 6)[:, None]
    sub_local = np.array([0, 3, 5, 3, 1, 4, 5, 4, 2, 3, 4, 5], dtype=np.uint32)[None, :]
    idx_sub = (base + sub_local).reshape(-1).astype(np.uint32)

    uv_sub = None
    if uv is not None and len(uv) == len(pos):
        u0, u1, u2 = uv[tri[:, 0]], uv[tri[:, 1]], uv[tri[:, 2]]
        um01, um12, um20 = 0.5 * (u0 + u1), 0.5 * (u1 + u2), 0.5 * (u2 + u0)
        uv_sub = np.stack([u0, u1, u2, um01, um12, um20], axis=1).reshape(-1, 2).astype(np.float32)

    nrm_sub = recompute_vertex_normals(pos_sub, idx_sub, weld_ref=pos_sub)
    return pos_sub, nrm_sub, uv_sub, idx_sub


MeshTuple = tuple  # (pos, nrm, uv, idx)


def merge_meshes(parts: list) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Concatenate several (pos, nrm, uv, idx) tuples into one."""
    p_l, n_l, u_l, i_l = [], [], [], []
    off = 0
    for p, n, u, i in parts:
        p_l.append(np.asarray(p, dtype=np.float32))
        n_l.append(np.asarray(n, dtype=np.float32))
        u_l.append(np.asarray(u, dtype=np.float32))
        i_l.append(np.asarray(i, dtype=np.uint32) + off)
        off += len(p)
    return np.vstack(p_l), np.vstack(n_l), np.vstack(u_l), np.concatenate(i_l).astype(np.uint32)


def rounded_rect_loop(hw: float, y0: float, y1: float, r_top: float, r_bot: float, segs_top: int = 12, segs_bot: int = 3) -> np.ndarray:
    """CCW rounded-rectangle loop in (x, y): 12 segments per top corner (24-segment arch), 3 per bottom corner."""
    r_top = min(r_top, hw * 0.98, (y1 - y0) * 0.45)
    r_bot = min(r_bot, hw * 0.98, (y1 - y0) * 0.45)
    corners = [
        (hw - r_bot, y0 + r_bot, r_bot, -0.5 * math.pi, 0.0, segs_bot),
        (hw - r_top, y1 - r_top, r_top, 0.0, 0.5 * math.pi, segs_top),
        (-hw + r_top, y1 - r_top, r_top, 0.5 * math.pi, math.pi, segs_top),
        (-hw + r_bot, y0 + r_bot, r_bot, math.pi, 1.5 * math.pi, segs_bot),
    ]
    pts: list[list[float]] = []
    for cx, cy, r, a0, a1, segs in corners:
        for k in range(segs + 1):
            ang = a0 + (a1 - a0) * (k / segs)
            pts.append([cx + r * math.cos(ang), cy + r * math.sin(ang)])
    return np.array(pts, dtype=np.float64)


def make_rounded_tube(
    outer_loops: list[np.ndarray],
    inner_loops: list[np.ndarray],
    zs: list[float],
    uv_s: float = 14.0,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Hollow tube along Z. Walls get arc-length x z planar UVs; end caps get planar x/y UVs (zero cross-axis jumps)."""
    pos: list[np.ndarray] = []
    nrm: list[np.ndarray] = []
    uvs: list[list[float]] = []
    idx: list[int] = []

    def push_quad(q: list[np.ndarray], uv: list[list[float]], desired: np.ndarray) -> None:
        fn = np.cross(q[1] - q[0], q[2] - q[0])
        ln = float(np.linalg.norm(fn))
        if ln < 1e-12:
            fn = np.cross(q[2] - q[0], q[3] - q[0])
            ln = float(np.linalg.norm(fn))
        fn = fn / max(ln, 1e-12)
        if float(np.dot(fn, desired)) < 0.0:
            q = [q[0], q[3], q[2], q[1]]
            uv = [uv[0], uv[3], uv[2], uv[1]]
            fn = -fn
        base = len(pos)
        for pt, uvq in zip(q, uv):
            pos.append(pt.astype(np.float32))
            nrm.append(fn.astype(np.float32))
            uvs.append(uvq)
        idx.extend([base, base + 1, base + 2, base, base + 2, base + 3])

    def cum_len(loop: np.ndarray) -> np.ndarray:
        seg = np.linalg.norm(np.roll(loop, -1, axis=0) - loop, axis=1)
        return np.concatenate([[0.0], np.cumsum(seg)[:-1]])

    def wall(loops: list[np.ndarray], outward: float) -> None:
        for k in range(len(zs) - 1):
            la, lb = loops[k], loops[k + 1]
            ca, cb = cum_len(la), cum_len(lb)
            cen = la.mean(axis=0)
            n = len(la)
            for i in range(n):
                j = (i + 1) % n
                q = [
                    np.array([la[i][0], la[i][1], zs[k]]),
                    np.array([la[j][0], la[j][1], zs[k]]),
                    np.array([lb[j][0], lb[j][1], zs[k + 1]]),
                    np.array([lb[i][0], lb[i][1], zs[k + 1]]),
                ]
                span = float(np.linalg.norm(la[j] - la[i]))
                uv = [
                    [float(ca[i]) * uv_s, zs[k] * uv_s],
                    [float(ca[i] + span) * uv_s, zs[k] * uv_s],
                    [float(cb[i] + span) * uv_s, zs[k + 1] * uv_s],
                    [float(cb[i]) * uv_s, zs[k + 1] * uv_s],
                ]
                mid = (la[i] + la[j]) * 0.5 - cen
                push_quad(q, uv, np.array([mid[0] * outward, mid[1] * outward, 0.0]))

    def cap(k: int, z_sign: float) -> None:
        lo, li = outer_loops[k], inner_loops[k]
        n = len(lo)
        for i in range(n):
            j = (i + 1) % n
            q = [
                np.array([lo[i][0], lo[i][1], zs[k]]),
                np.array([lo[j][0], lo[j][1], zs[k]]),
                np.array([li[j][0], li[j][1], zs[k]]),
                np.array([li[i][0], li[i][1], zs[k]]),
            ]
            uv = [[float(p[0]) * uv_s, float(p[1]) * uv_s] for p in q]
            push_quad(q, uv, np.array([0.0, 0.0, z_sign]))

    wall(outer_loops, 1.0)
    wall(inner_loops, -1.0)
    cap(0, -1.0)
    cap(len(zs) - 1, 1.0)
    uv_arr = np.array(uvs, dtype=np.float32)
    if len(uv_arr):
        q_uv = uv_arr.reshape(-1, 4, 2)
        q_min = np.floor(q_uv.min(axis=1, keepdims=True))
        q_uv = q_uv - q_min
        q_span = np.maximum(q_uv.max(axis=1, keepdims=True), 1.0)
        uv_arr = np.clip((q_uv / q_span).reshape(-1, 2), 0.0, 1.0).astype(np.float32)
    return (
        np.array(pos, dtype=np.float32),
        np.array(nrm, dtype=np.float32),
        uv_arr,
        np.array(idx, dtype=np.uint32),
    )


def make_exps3_sight_meshes() -> tuple[tuple, tuple]:
    """EOTech EXPS3 in M4 local space centered at (0, 0.228, -0.180) with a 100% open sight tunnel.

    Returns (fde_hood_tuple, dark_chassis_tuple). Nothing opaque exists inside
    x in [-0.048, 0.048], y in [0.168, 0.284] along the whole sight axis.
    """
    z_front, z_rear, bev = -0.242, -0.118, 0.003

    def outer_loop(d: float) -> np.ndarray:
        return rounded_rect_loop(0.062 - d, 0.148 + d, 0.308 - d, max(0.012, 0.031 - d), max(0.008, 0.016 - d))

    def inner_loop(d: float) -> np.ndarray:
        return rounded_rect_loop(0.051 + d, 0.160 - d, 0.295 + d, 0.020 + d, 0.008 + d)

    # Chamfered 3 mm front & rear bevel lips: outer shrinks, inner flares
    zs = [z_front, z_front + bev, z_rear - bev, z_rear]
    hood_tube = make_rounded_tube(
        [outer_loop(bev), outer_loop(0.0), outer_loop(0.0), outer_loop(bev)],
        [inner_loop(bev), inner_loop(0.0), inner_loop(0.0), inner_loop(bev)],
        zs,
        uv_s=14.0,
    )
    hood_parts = [hood_tube]
    for sx in (-1.0, 1.0):
        for z in (-0.226, -0.180, -0.134):
            # Protective flared side ribs (outward flare via rot_z)
            hood_parts.append(make_box_mesh([sx * 0.0665, 0.222, z], [0.007, 0.090, 0.012], rot_z=sx * 0.06))
        # Top turret guard ears
        hood_parts.append(make_box_mesh([sx * 0.026, 0.3125, -0.180], [0.018, 0.012, 0.056]))
    # Forward right-side knurled CR123A battery cap
    hood_parts.append(make_cylinder_mesh([0.058, 0.162, -0.248], [0.074, 0.162, -0.248], 0.0215, segs=16))
    for k in range(6):
        zk = 0.060 + k * 0.0025
        hood_parts.append(make_cylinder_mesh([zk, 0.162, -0.248], [zk + 0.0012, 0.162, -0.248], 0.0228, segs=16))
    fde_hood = merge_meshes(hood_parts)

    # Recessed matte-black inner optical window frame (opening is exactly the guaranteed-clear tunnel)
    frame_o = rounded_rect_loop(0.051, 0.156, 0.289, 0.012, 0.010)
    frame_i = rounded_rect_loop(0.048, 0.168, 0.284, 0.004, 0.004)
    frame = make_rounded_tube([frame_o, frame_o], [frame_i, frame_i], [-0.226, -0.134], uv_s=14.0)
    dark_parts = [
        frame,
        # Picatinny lower-1/3 riser base (y 0.118..0.152) + left QD throw-lever clamp
        make_box_mesh([0.0, 0.135, -0.180], [0.060, 0.034, 0.092]),
        make_box_mesh([-0.066, 0.135, -0.190], [0.014, 0.020, 0.044]),
        make_cylinder_mesh([-0.062, 0.135, -0.168], [-0.084, 0.135, -0.168], 0.0065, segs=12),
        # Forward transverse CR123A battery tube
        make_cylinder_mesh([-0.056, 0.162, -0.248], [0.060, 0.162, -0.248], 0.019, segs=16),
        # Rear NV / brightness tactile buttons
        make_box_mesh([-0.024, 0.163, -0.122], [0.014, 0.008, 0.008]),
        make_box_mesh([0.024, 0.163, -0.122], [0.014, 0.008, 0.008]),
    ]
    dark_chassis = merge_meshes(dark_parts)
    return fde_hood, dark_chassis


def make_beveled_box(center, size, bevel: float = 0.006, rot_y: float = 0.0) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Chamfered (beveled) box: 6 inset faces + 12 edge chamfer strips + 8 corner tris, with per-polygon planar UVs."""
    h = np.array(size, dtype=np.float64) * 0.5
    b = float(min(bevel, float(h.min()) * 0.8))
    cen = np.array(center, dtype=np.float64)
    c, s = math.cos(rot_y), math.sin(rot_y)
    R = np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]], dtype=np.float64)
    polys: list[list[np.ndarray]] = []

    def vec(vals: dict[int, float]) -> np.ndarray:
        v = np.zeros(3)
        for ax, val in vals.items():
            v[ax] = val
        return v

    signs = (-1.0, 1.0)
    for a in range(3):
        o1, o2 = [ax for ax in range(3) if ax != a]
        for sa in signs:
            polys.append([vec({a: sa * h[a], o1: s1 * (h[o1] - b), o2: s2 * (h[o2] - b)}) for s1, s2 in ((-1, -1), (1, -1), (1, 1), (-1, 1))])
    for a in range(3):
        for bx in range(a + 1, 3):
            cx = 3 - a - bx
            for sa in signs:
                for sb in signs:
                    quad = []
                    for sc in (-1.0, 1.0):
                        quad.append(vec({a: sa * h[a], bx: sb * (h[bx] - b), cx: sc * (h[cx] - b)}))
                    for sc in (1.0, -1.0):
                        quad.append(vec({a: sa * (h[a] - b), bx: sb * h[bx], cx: sc * (h[cx] - b)}))
                    polys.append(quad)
    for sx in signs:
        for sy in signs:
            for sz in signs:
                polys.append(
                    [
                        vec({0: sx * h[0], 1: sy * (h[1] - b), 2: sz * (h[2] - b)}),
                        vec({0: sx * (h[0] - b), 1: sy * h[1], 2: sz * (h[2] - b)}),
                        vec({0: sx * (h[0] - b), 1: sy * (h[1] - b), 2: sz * h[2]}),
                    ]
                )
    pos, nrm, uvs, idx = [], [], [], []
    for poly in polys:
        pts = np.array(poly)
        fn = np.cross(pts[1] - pts[0], pts[2] - pts[0])
        fn /= max(float(np.linalg.norm(fn)), 1e-12)
        if float(np.dot(fn, pts.mean(axis=0))) < 0.0:
            pts = pts[::-1]
            fn = -fn
        up = np.array([1.0, 0.0, 0.0]) if abs(fn[1]) >= 0.92 else np.array([0.0, 1.0, 0.0])
        t_ax = np.cross(up, fn)
        t_ax /= max(float(np.linalg.norm(t_ax)), 1e-12)
        b_ax = np.cross(fn, t_ax)
        base = len(pos)
        poly_uv = []
        for p in pts:
            pw = R @ p + cen
            pos.append(pw)
            nrm.append(R @ fn)
            poly_uv.append([float(np.dot(p, t_ax)) * 14.0, float(np.dot(p, b_ax)) * 14.0])
        puv_arr = np.array(poly_uv, dtype=np.float32)
        puv_arr = puv_arr - np.floor(puv_arr.min(axis=0, keepdims=True))
        puv_span = np.maximum(puv_arr.max(axis=0, keepdims=True), 1.0)
        puv_arr = np.clip(puv_arr / puv_span, 0.0, 1.0)
        uvs.extend(puv_arr.tolist())
        for k in range(1, len(pts) - 1):
            idx.extend([base, base + k, base + k + 1])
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
            col_u16 = np.clip(np.round(col * 65535.0), 0, 65535).astype(np.uint16)
            if col_u16.shape[1] == 3:
                alpha = np.full((len(col_u16), 1), 65535, dtype=np.uint16)
                col_u16 = np.concatenate([col_u16, alpha], axis=1)
            attrs["COLOR_0"] = self.add_accessor(np.ascontiguousarray(col_u16), "VEC4", 5123, target=34962, normalized=True)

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


def prepare_mesh_uvs(
    pos: np.ndarray, nrm: np.ndarray, raw_uv: np.ndarray | None, idx: np.ndarray, scale: float = 3.0
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Preserve authored UVs; otherwise un-index and project each triangle onto its OWN face-normal tangent basis.

    All 3 vertices of a triangle share one planar basis, so there are zero cross-axis UV jumps inside any triangle.
    """
    tri = idx.reshape(-1, 3)
    if (
        raw_uv is not None
        and len(raw_uv) == len(pos)
        and float(np.ptp(raw_uv[:, 0])) > 0.05
        and float(np.ptp(raw_uv[:, 1])) > 0.05
    ):
        du1 = raw_uv[tri[:, 1]] - raw_uv[tri[:, 0]]
        du2 = raw_uv[tri[:, 2]] - raw_uv[tri[:, 0]]
        uv_area = np.abs(du1[:, 0] * du2[:, 1] - du1[:, 1] * du2[:, 0]) * 0.5
        if int(np.sum(uv_area < 1e-8)) == 0:
            return pos, nrm, raw_uv.astype(np.float32), idx
    tp = pos[tri].astype(np.float64)
    tn = nrm[tri]
    fn = np.cross(tp[:, 1] - tp[:, 0], tp[:, 2] - tp[:, 0])
    fl = np.linalg.norm(fn, axis=-1, keepdims=True)
    fn = np.where(fl > 1e-14, fn / np.maximum(fl, 1e-14), np.array([0.0, 1.0, 0.0]))
    flat = np.abs(fn[:, 1]) >= 0.92
    up = np.where(flat[:, None], np.array([1.0, 0.0, 0.0]), np.array([0.0, 1.0, 0.0]))
    t_axis = np.cross(up, fn)
    t_axis /= np.maximum(np.linalg.norm(t_axis, axis=-1, keepdims=True), 1e-14)
    b_axis = np.cross(fn, t_axis)
    u = np.einsum("tvc,tc->tv", tp, t_axis) * scale
    v = np.einsum("tvc,tc->tv", tp, b_axis) * scale
    pos_out = tp.reshape(-1, 3).astype(np.float32)
    nrm_out = tn.reshape(-1, 3).astype(np.float32)
    uv_out = np.stack([u.reshape(-1), v.reshape(-1)], axis=-1).astype(np.float32)
    return pos_out, nrm_out, uv_out, np.arange(len(pos_out), dtype=np.uint32)


def make_cordura_micro_maps(size: int = 256) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Matte Cordura: smooth band-limited cloth folds + subtle diagonal ripstop weave (min period >= 12 texels, zero 1px grit)."""
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    u = xx / size * 2.0 * math.pi
    v = yy / size * 2.0 * math.pi
    fold = (
        0.42 * np.sin(2.0 * u + 0.90 * np.cos(3.0 * v))
        + 0.34 * np.cos(3.0 * v - 0.60 * np.sin(2.0 * u))
        + 0.20 * np.sin(5.0 * u - 4.0 * v + 0.4 * np.sin(2.0 * v))
        + 0.12 * np.cos(7.0 * u + 6.0 * v)
    )
    # Ripstop: diagonal weave at k=14 -> period 256 / (14 * sqrt 2) = 12.9 texels
    weave = 0.55 * np.sin(14.0 * (u + v)) + 0.45 * np.sin(14.0 * (u - v))
    h = fold * 0.80 + weave * 0.12
    dx = np.roll(h, -1, axis=1) - np.roll(h, 1, axis=1)
    dy = np.roll(h, -1, axis=0) - np.roll(h, 1, axis=0)
    nx = -dx * 0.85
    ny = dy * 0.85
    nz = np.ones_like(h)
    ln = np.sqrt(nx * nx + ny * ny + nz * nz)
    n_u8 = np.clip(np.round(np.stack([nx / ln * 0.5 + 0.5, ny / ln * 0.5 + 0.5, nz / ln * 0.5 + 0.5], axis=-1) * 255.0), 0, 255).astype(np.uint8)
    ao = np.clip(0.91 + 0.07 * fold - 0.015 * weave, 0.82, 1.0)
    rough = np.clip(0.90 - 0.05 * fold + 0.02 * weave, 0.82, 0.97)
    orm_u8 = np.clip(np.round(np.stack([ao, rough, np.zeros_like(h)], axis=-1) * 255.0), 0, 255).astype(np.uint8)
    alb = np.clip(0.965 + 0.03 * fold + 0.01 * weave, 0.93, 1.0)
    alb_u8 = np.clip(np.round(np.stack([alb, alb * 0.996, alb * 0.990], axis=-1) * 255.0), 0, 255).astype(np.uint8)
    return alb_u8, n_u8, orm_u8


def make_brushed_anodized_maps(size: int = 256) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Seamless smooth fine CNC satin grain (min period ~8 texels): sleek crisp anodize, never sandy or noisy."""
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    u = xx / size * 2.0 * math.pi
    v = yy / size * 2.0 * math.pi
    brush = (
        0.45 * np.sin(v * 20.0 + np.sin(u * 3.0) * 0.4)
        + 0.30 * np.cos(v * 31.0 - u * 4.0)
        + 0.25 * np.sin(u * 10.0 + v * 14.0)
    )
    dx = np.roll(brush, -1, axis=1) - np.roll(brush, 1, axis=1)
    dy = np.roll(brush, -1, axis=0) - np.roll(brush, 1, axis=0)
    nx = -dx * 0.28
    ny = dy * 0.36
    nz = np.ones_like(brush)
    ln = np.sqrt(nx * nx + ny * ny + nz * nz)
    n_u8 = np.clip(np.round(np.stack([nx / ln * 0.5 + 0.5, ny / ln * 0.5 + 0.5, nz / ln * 0.5 + 0.5], axis=-1) * 255.0), 0, 255).astype(np.uint8)
    ao = np.clip(0.95 + 0.04 * brush, 0.88, 1.0)
    rough = np.clip(0.37 - 0.05 * brush, 0.30, 0.44)
    metal = np.full_like(brush, 0.86)
    orm_u8 = np.clip(np.round(np.stack([ao, rough, metal], axis=-1) * 255.0), 0, 255).astype(np.uint8)
    alb = np.clip(0.98 + 0.02 * brush, 0.96, 1.0)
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
                p_w, n_unit, uv, idx = prepare_mesh_uvs(p_w, n_unit, raw_uv, idx, scale=8.0)
                p_all.append(p_w)
                n_all.append(n_unit)
                u_all.append(uv)
                i_all.append(idx + v_off)
                v_off += len(p_w)
        return np.vstack(p_all), np.vstack(n_all), np.vstack(u_all), np.concatenate(i_all)

    static_nodes_1p = [
        "M4A1Body_00_Barrel",
        "M4A1Body_01_Base",
        "M4A1Body_02_Ejector_2",
        "M4A1Body_03_Ejector_Lid",
        "M4A1Body_04_Firemode_Selector",
        "M4A1Body_05_Switch1",
        "M4A1Body_06_Switch2",
        "M4A1Body_07_Trigger",
        "MuzzleDeviceGeometry",
        "ForegripGeometry",
    ]
    static_nodes_3p = [*static_nodes_1p, "StockGeometry"]
    # Note: omit FrontIronSight & RearIronSight so HoloOptic window has 100% unobstructed sightline!
    # 1P viewmodel omits rear StockGeometry (which rests inside shoulder off-screen) and seals receiver tang with a closed CNC castle-nut buffer cap.
    body = extract_node_list(static_nodes_3p, g_m4, bc_m4)
    body_1p_raw = extract_node_list(static_nodes_1p, g_m4, bc_m4)
    castle_cap = make_cylinder_mesh([0.0, 0.044, 0.18], [0.0, 0.044, 0.255], 0.022, segs=16)
    body_1p = merge_meshes([body_1p_raw, castle_cap])
    mag = extract_node_list(["MagazineGeometry"], g_m4, bc_m4)
    bolt = extract_node_list(["ChargingHandleGeometry"], g_m4, bc_m4)

    # True open-tunnel EXPS3 (hood + matte chassis) in M4 space; HoloGeometry from the optics pack is NOT used (center-blocking tris)
    holo, holo_dark = make_exps3_sight_meshes()

    return {"body": body, "body_1p": body_1p, "mag": mag, "bolt": bolt, "holo": holo, "holo_dark": holo_dark}


def build_operator_glb(cache_dir: Path, m4_parts: dict) -> dict:
    g_b, bc_b = parse_glb(cache_dir / "assets__models__bamen_military_soldier__bamen_military_soldier_animated.glb")
    nodes = g_b["nodes"]
    parents = {c: i for i, n in enumerate(nodes) for c in n.get("children", [])}
    t_map = {i: np.array(n.get("translation", [0, 0, 0]), dtype=np.float64) for i, n in enumerate(nodes)}
    r_map = {i: np.array(n.get("rotation", [0, 0, 0, 1]), dtype=np.float64) for i, n in enumerate(nodes)}
    s_map = {i: np.array(n.get("scale", [1, 1, 1]), dtype=np.float64) for i, n in enumerate(nodes)}

    # Hybrid upright tactical patrol stance: symmetric grounded Bind-Pose legs (zero retarget leg twist!) + ready_idle upper body
    bind_world_m: dict[int, np.ndarray] = {}

    def get_bind_w(i: int) -> np.ndarray:
        if i not in bind_world_m:
            loc = trs_to_mat4(t_map[i], r_map[i], s_map[i])
            bind_world_m[i] = (get_bind_w(parents[i]) @ loc) if i in parents else loc
        return bind_world_m[i]

    for i in range(len(nodes)):
        get_bind_w(i)

    UPPER_BODY_TOKENS = ("Spine", "Neck", "Head", "Shoulder", "Arm", "ForeArm", "Hand")
    anim = next(a for a in g_b["animations"] if a["name"] == "ready_idle")
    for ch in anim["channels"]:
        nid = ch["target"]["node"]
        bname = nodes[nid].get("name", "")
        if not any(tok in bname for tok in UPPER_BODY_TOKENS):
            continue
        vals = read_acc(g_b, bc_b, anim["samplers"][ch["sampler"]]["output"])
        v0 = vals[0].astype(np.float64)
        if ch["target"]["path"] == "rotation":
            r_map[nid] = v0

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
    bind_joint_mats = np.array([bind_world_m[nid] @ ibm[ji] for ji, nid in enumerate(skin["joints"])], dtype=np.float64)

    # Map BAMEN's 78 Mixamo joints (0..77) onto our clean 20-joint actor-space Mixamo humanoid skeleton (0..19)
    BAMEN78_TO_20 = np.zeros(78, dtype=np.int32)
    BAMEN78_TO_20[0] = 0       # mixamorig:Hips
    BAMEN78_TO_20[1] = 1       # mixamorig:Spine
    BAMEN78_TO_20[2] = 2       # mixamorig:Spine1
    BAMEN78_TO_20[3] = 3       # mixamorig:Spine2
    BAMEN78_TO_20[4] = 4       # mixamorig:Neck
    BAMEN78_TO_20[5:8] = 5     # mixamorig:Head (+ HeadTop_End)
    BAMEN78_TO_20[8] = 6       # mixamorig:LeftShoulder
    BAMEN78_TO_20[9] = 7       # mixamorig:LeftArm
    BAMEN78_TO_20[10] = 8      # mixamorig:LeftForeArm
    BAMEN78_TO_20[11:37] = 9   # mixamorig:LeftHand (+ fingers)
    BAMEN78_TO_20[37] = 10     # mixamorig:RightShoulder
    BAMEN78_TO_20[38] = 11     # mixamorig:RightArm
    BAMEN78_TO_20[39] = 12     # mixamorig:RightForeArm
    BAMEN78_TO_20[40:66] = 13  # mixamorig:RightHand (+ fingers)
    BAMEN78_TO_20[66] = 14     # mixamorig:LeftUpLeg
    BAMEN78_TO_20[67] = 15     # mixamorig:LeftLeg
    BAMEN78_TO_20[68:72] = 16  # mixamorig:LeftFoot (+ toes)
    BAMEN78_TO_20[72] = 17     # mixamorig:RightUpLeg
    BAMEN78_TO_20[73] = 18     # mixamorig:RightLeg
    BAMEN78_TO_20[74:78] = 19  # mixamorig:RightFoot (+ toes)

    def dense20_to_top4(w20: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        order = np.argsort(-w20, axis=1)[:, :4]
        top_w = np.take_along_axis(w20, order, axis=1).astype(np.float32)
        top_j = np.where(top_w > 1e-6, order, 0).astype(np.uint8)
        wsum = np.sum(top_w, axis=1, keepdims=True)
        bad = (wsum <= 1e-6).ravel()
        if np.any(bad):
            top_w[bad] = np.array([1.0, 0.0, 0.0, 0.0], dtype=np.float32)
            top_j[bad] = 0
            wsum = np.sum(top_w, axis=1, keepdims=True)
        return top_j, (top_w / wsum).astype(np.float32)

    # First pass: determine exact ground minY & head maxY + Bind-Pose vertex coordinates + 20-joint weights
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
        Mb = (
            wts[:, 0, None, None] * bind_joint_mats[jts[:, 0]]
            + wts[:, 1, None, None] * bind_joint_mats[jts[:, 1]]
            + wts[:, 2, None, None] * bind_joint_mats[jts[:, 2]]
            + wts[:, 3, None, None] * bind_joint_mats[jts[:, 3]]
        )
        pos_h = np.concatenate([pos, np.ones((len(pos), 1))], axis=1)[:, :, None]
        sk_pos = (M @ pos_h)[:, :3, 0]
        bind_pos = (Mb @ pos_h)[:, :3, 0].astype(np.float32)
        sk_nrm = (M[:, :3, :3] @ nrm[:, :, None])[:, :3, 0]
        min_y = min(min_y, float(sk_pos[:, 1].min()))
        max_y = max(max_y, float(sk_pos[:, 1].max()))
        mname = g_b["materials"][pr["material"]]["name"]
        w20 = np.zeros((len(pos), 20), dtype=np.float32)
        j20_raw = BAMEN78_TO_20[np.clip(jts, 0, 77)]
        for c in range(4):
            np.add.at(w20, (np.arange(len(pos)), j20_raw[:, c]), np.maximum(0.0, wts[:, c]).astype(np.float32))
        raw_prims.append((mname, sk_pos, sk_nrm, uv, idx, bind_pos, w20))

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
    m4_holo_dark = transform_m4_part(m4_parts["holo_dark"])

    # Dynamically measure the posed Ops-Core FAST helmet in upright ready_idle actor space
    helm_pts_list = [to_actor_space(sk_p) for mname, sk_p, *_ in raw_prims if mname == "Soldier_Iron"]
    helm_all = np.vstack(helm_pts_list) if helm_pts_list else head_pos[None, :]
    helm = helm_all[helm_all[:, 1] > 1.63]
    if len(helm) > 10:
        helm_cx = float(np.median(helm[:, 0]))
        helm_top_y = float(helm[:, 1].max())
        brow_pts = helm[(helm[:, 1] > 1.66) & (helm[:, 1] < 1.75)]
        helm_brow_z = float(np.percentile(brow_pts[:, 2], 3)) if len(brow_pts) > 4 else float(np.percentile(helm[:, 2], 3))
        helm_mid_z = float(np.median(helm[:, 2]))
    else:
        helm_cx, helm_top_y, helm_brow_z, helm_mid_z = 0.012, 1.80, -0.18, -0.06
    ax_ = np.array  # brevity

    # Torso extents (Soldier_Armor) — preserve BAMEN's native sculpted vest, hip gear, knee pads & ballistic goggles (ZERO boxy hip/chest slabs!)
    arm_pts_list = [to_actor_space(sk_p) for mname, sk_p, *_ in raw_prims if mname == "Soldier_Armor"]
    arm_all = np.vstack(arm_pts_list) if arm_pts_list else np.array([[0.0, 1.25, -0.14], [0.0, 1.25, 0.12]], dtype=np.float32)
    chest = arm_all[(arm_all[:, 1] > 1.18) & (arm_all[:, 1] < 1.48)]
    if len(chest) < 10:
        chest = arm_all
    chest_front_z = float(np.percentile(chest[:, 2], 3))
    chest_back_z = float(np.percentile(chest[:, 2], 97))
    chest_cx = float(np.median(chest[:, 0]))
    # 3 compact contoured STANAG chest magazine shingles + dark shadow borders & MOLLE straps on upper chest
    pouch_z = chest_front_z - 0.018
    pouch_y = 1.305
    pouches = [
        make_beveled_box([chest_cx + dx, pouch_y, pouch_z + abs(dx) * 0.14], [0.056, 0.112, 0.036], bevel=0.010, rot_y=ry)
        for dx, ry in ((-0.074, 0.16), (0.0, 0.0), (0.074, -0.16))
    ]
    pouch_frames = [
        make_beveled_box([chest_cx + dx, pouch_y, pouch_z + 0.014 + abs(dx) * 0.14], [0.064, 0.120, 0.012], bevel=0.004, rot_y=ry)
        for dx, ry in ((-0.074, 0.16), (0.0, 0.0), (0.074, -0.16))
    ]
    molle_straps = [
        make_beveled_box([chest_cx, my, pouch_z - 0.019], [0.205, 0.011, 0.008], bevel=0.002)
        for my in (pouch_y - 0.024, pouch_y + 0.018)
    ] + [
        make_beveled_box([chest_cx, 1.430, chest_front_z - 0.008], [0.190, 0.012, 0.008], bevel=0.002),
    ]
    back_pack_parts = [
        make_dome_cap([chest_cx, 1.335, chest_back_z + 0.006], [0.095, 0.125, 0.036], rot_y=math.pi, rings=7, segs=16),
    ]
    stanag_tops = [
        make_beveled_box([chest_cx + dx, pouch_y + 0.072, pouch_z - 0.002 + abs(dx) * 0.14], [0.038, 0.038, 0.026], bevel=0.005, rot_y=ry)
        for dx, ry in ((-0.074, 0.16), (0.0, 0.0), (0.074, -0.16))
    ]
    retention_tabs = [
        make_beveled_box([chest_cx + dx, pouch_y + 0.044, pouch_z - 0.020 + abs(dx) * 0.14], [0.016, 0.042, 0.007], bevel=0.002, rot_y=ry)
        for dx, ry in ((-0.074, 0.16), (0.0, 0.0), (0.074, -0.16))
    ]
    radio = make_beveled_box([chest_cx - 0.115, 1.465, chest_front_z - 0.010], [0.042, 0.078, 0.030], bevel=0.006)
    antenna = make_cylinder_mesh([chest_cx - 0.115, 1.500, chest_front_z - 0.010], [chest_cx - 0.115, 1.735, chest_front_z - 0.010], 0.0035, segs=8)

    # Wilcox G24 NVG shroud + articulated bridge + chunky stepped dual-tube AN/PVS-31 BNVD pods + rear battery pack + Peltor ComTac
    nvg_y, nvg_z = 1.728, helm_brow_z - 0.012
    nvg_shroud = make_beveled_box([helm_cx, nvg_y, nvg_z], [0.058, 0.052, 0.022], bevel=0.005)
    nvg_arm = make_beveled_box([helm_cx, 1.762, helm_brow_z - 0.034], [0.030, 0.060, 0.038], bevel=0.005)
    nvg_tubes, nvg_lenses = [], []
    for sx in (-1.0, 1.0):
        x = helm_cx + sx * 0.038
        t0 = ax_([x, 1.768, helm_brow_z - 0.022], dtype=np.float32)
        t1 = ax_([x, 1.836, helm_brow_z - 0.102], dtype=np.float32)
        d = (t1 - t0) / float(np.linalg.norm(t1 - t0))
        nvg_tubes.append(make_cylinder_mesh(t0 - d * 0.006, t0 + d * 0.022, 0.028, segs=16))
        nvg_tubes.append(make_cylinder_mesh(t0 + d * 0.018, t1 - d * 0.020, 0.025, segs=16))
        nvg_tubes.append(make_cylinder_mesh(t1 - d * 0.022, t1 + d * 0.004, 0.030, segs=16))
        nvg_lenses.append(make_cylinder_mesh(t1 + d * 0.001, t1 + d * 0.008, 0.024, segs=16))
    nvg_bridge = make_beveled_box([helm_cx, 1.800, helm_brow_z - 0.058], [0.102, 0.020, 0.026], bevel=0.005)
    nvg_counterweight = make_beveled_box([helm_cx, 1.695, helm_mid_z + 0.125], [0.082, 0.050, 0.030], bevel=0.006)
    earcup_l = make_dome_cap([helm_cx - 0.112, 1.652, helm_mid_z - 0.01], [0.044, 0.052, 0.036], rot_y=0.5 * math.pi, rings=7, segs=14)
    earcup_r = make_dome_cap([helm_cx + 0.112, 1.652, helm_mid_z - 0.01], [0.044, 0.052, 0.036], rot_y=-0.5 * math.pi, rings=7, segs=14)

    # Proud wrap-around ballistic goggles (reflective cobalt-cyan / solar-amber visor + matte black rubber gasket)
    goggle_y = 1.662
    goggle_z = helm_brow_z + 0.012
    goggle_gasket = make_dome_cap([helm_cx, goggle_y, goggle_z + 0.004], [0.088, 0.034, 0.036], rings=7, segs=18)
    goggle_visor = make_dome_cap([helm_cx, goggle_y, goggle_z - 0.003], [0.081, 0.027, 0.036], rings=8, segs=20)

    # Sculpted two-tone Crye AirFlex 3D knee pads + dark retention straps positioned proudly on both knees
    kpad_frames, kpad_caps, kpad_straps = [], [], []
    for kp in (l_knee, r_knee):
        kx, ky, kz = float(kp[0]), max(0.46, min(0.54, float(kp[1]))), float(kp[2]) - 0.058
        kpad_frames.append(make_dome_cap([kx, ky, kz + 0.006], [0.068, 0.088, 0.040], rings=7, segs=14))
        kpad_caps.append(make_dome_cap([kx, ky, kz - 0.004], [0.052, 0.066, 0.038], rings=7, segs=14))
        kpad_straps.append(make_beveled_box([kx, ky + 0.028, kz + 0.048], [0.132, 0.018, 0.105], bevel=0.003))
        kpad_straps.append(make_beveled_box([kx, ky - 0.030, kz + 0.048], [0.126, 0.018, 0.102], bevel=0.003))

    # Upper-chest Velcro admin callsign patch + dark plate-carrier shoulder/cummerbund edge framing
    admin_patch = make_beveled_box([chest_cx, 1.432, chest_front_z - 0.014], [0.115, 0.046, 0.010], bevel=0.002)
    admin_pip = make_beveled_box([chest_cx + 0.034, 1.432, chest_front_z - 0.018], [0.032, 0.022, 0.006], bevel=0.001)

    gb = QuantizedGlbBuilder(quantize=True)
    bdu_alb, bdu_nrm, bdu_orm = make_bdu_cloth_maps(512)
    car_alb, car_nrm, car_orm = make_molle_carrier_maps(512)
    m_alb, m_nrm, m_orm = make_brushed_anodized_maps(256)
    bdu_alb_tex = gb.add_image_webp(bdu_alb, "OperatorBduAlbedo", lossless=True)
    bdu_nrm_tex = gb.add_image_webp(bdu_nrm, "OperatorBduNormal", lossless=True)
    bdu_orm_tex = gb.add_image_webp(bdu_orm, "OperatorBduORM", lossless=True)
    car_alb_tex = gb.add_image_webp(car_alb, "OperatorMolleAlbedo", lossless=True)
    car_nrm_tex = gb.add_image_webp(car_nrm, "OperatorMolleNormal", lossless=True)
    car_orm_tex = gb.add_image_webp(car_orm, "OperatorMolleORM", lossless=True)
    m_alb_tex = gb.add_image_webp(m_alb, "OperatorMetalAlbedo", lossless=True)
    m_nrm_tex = gb.add_image_webp(m_nrm, "OperatorMetalNormal", lossless=True)
    m_orm_tex = gb.add_image_webp(m_orm, "OperatorMetalORM", lossless=True)

    gb.materials.append(  # Mat 0: Grounded Slate-Charcoal Ripstop Combat BDU with High-Relief Cloth Folds
        {
            "name": "OperatorMatteBDU",
            "pbrMetallicRoughness": {
                "baseColorFactor": [1.0, 1.0, 1.0, 1.0],
                "baseColorTexture": {"index": bdu_alb_tex},
                "metallicFactor": 0.0,
                "roughnessFactor": 0.93,
                "metallicRoughnessTexture": {"index": bdu_orm_tex},
            },
            "normalTexture": {"index": bdu_nrm_tex, "scale": 1.05},
            "occlusionTexture": {"index": bdu_orm_tex, "strength": 0.85},
        }
    )
    gb.materials.append(  # Mat 1: Coyote-FDE 1000D Cordura Plate Carrier with Stitched MOLLE PALS Webbing
        {
            "name": "OperatorCarrierAndHelmet",
            "pbrMetallicRoughness": {
                "baseColorFactor": [1.0, 1.0, 1.0, 1.0],
                "baseColorTexture": {"index": car_alb_tex},
                "metallicFactor": 0.03,
                "roughnessFactor": 0.80,
                "metallicRoughnessTexture": {"index": car_orm_tex},
            },
            "normalTexture": {"index": car_nrm_tex, "scale": 0.95},
            "occlusionTexture": {"index": car_orm_tex, "strength": 0.88},
        }
    )
    gb.materials.append(  # Mat 2: Reflective Ballistic Goggles, NVG Optics & Brushed Gunmetal Carbine
        {
            "name": "OperatorVisorAndWeapon",
            "pbrMetallicRoughness": {
                "baseColorFactor": [1.0, 1.0, 1.0, 1.0],
                "baseColorTexture": {"index": m_alb_tex},
                "metallicRoughnessTexture": {"index": m_orm_tex},
                "metallicFactor": 0.92,
                "roughnessFactor": 0.18,
            },
            "normalTexture": {"index": m_nrm_tex, "scale": 0.30},
            "occlusionTexture": {"index": m_orm_tex, "strength": 0.50},
        }
    )

    def hex_rgb(h: int) -> np.ndarray:
        """Convert sRGB hex integer to glTF 2.0 LINEAR COLOR_0 RGB (prevents 8x pastel wash-out!)."""
        srgb = np.array([((h >> 16) & 255) / 255.0, ((h >> 8) & 255) / 255.0, (h & 255) / 255.0], dtype=np.float64)
        lin = np.where(srgb <= 0.04045, srgb / 12.92, ((srgb + 0.055) / 1.055) ** 2.4)
        return lin.astype(np.float32)

    def smoothstep(e0: float, e1: float, x: np.ndarray) -> np.ndarray:
        t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
        return t * t * (3.0 - 2.0 * t)

    # Build 20-joint actor-space Mixamo Humanoid Skeleton (identity bind rotation -> det(IBM)=1.0, 0.0mm bind twist!)
    SKELETON_SPEC = [
        ("mixamorig:Hips", -1),
        ("mixamorig:Spine", 0),
        ("mixamorig:Spine1", 1),
        ("mixamorig:Spine2", 2),
        ("mixamorig:Neck", 3),
        ("mixamorig:Head", 4),
        ("mixamorig:LeftShoulder", 3),
        ("mixamorig:LeftArm", 6),
        ("mixamorig:LeftForeArm", 7),
        ("mixamorig:LeftHand", 8),
        ("mixamorig:RightShoulder", 3),
        ("mixamorig:RightArm", 10),
        ("mixamorig:RightForeArm", 11),
        ("mixamorig:RightHand", 12),
        ("mixamorig:LeftUpLeg", 0),
        ("mixamorig:LeftLeg", 14),
        ("mixamorig:LeftFoot", 15),
        ("mixamorig:RightUpLeg", 0),
        ("mixamorig:RightLeg", 17),
        ("mixamorig:RightFoot", 18),
    ]
    joint_world_pos = [bone_actor_pos(bname) for bname, _ in SKELETON_SPEC]
    n_armature = len(gb.nodes)
    gb.nodes.append({"name": "OperatorArmature", "children": []})
    joint_node_ids: list[int] = []
    ibm_bytes = bytearray()
    for ji, (bname, parent_ji) in enumerate(SKELETON_SPEC):
        wp = joint_world_pos[ji]
        lp = wp if parent_ji < 0 else (wp - joint_world_pos[parent_ji])
        jnid = len(gb.nodes)
        gb.nodes.append({
            "name": bname,
            "translation": [round(float(lp[0]), 6), round(float(lp[1]), 6), round(float(lp[2]), 6)],
            "rotation": [0.0, 0.0, 0.0, 1.0],
        })
        joint_node_ids.append(jnid)
        if parent_ji < 0:
            gb.nodes[n_armature]["children"].append(jnid)
        else:
            gb.nodes[joint_node_ids[parent_ji]].setdefault("children", []).append(jnid)
        # Column-major glTF 2.0 IBM = Translation(-wp)
        ibm_bytes.extend(struct.pack(
            "<16f",
            1.0, 0.0, 0.0, 0.0,
            0.0, 1.0, 0.0, 0.0,
            0.0, 0.0, 1.0, 0.0,
            -float(wp[0]), -float(wp[1]), -float(wp[2]), 1.0,
        ))
    ibm_acc = gb.add_accessor(bytes(ibm_bytes), len(SKELETON_SPEC), "MAT4", 5126)
    gb.skins.append({
        "name": "OperatorMixamoSkin",
        "skeleton": joint_node_ids[0],
        "joints": joint_node_ids,
        "inverseBindMatrices": ibm_acc,
    })

    # Exact bone-measured bent-knee crouch kinematics so boot soles plant at y=0.000m (zero float / zero clip)
    v_thigh = joint_world_pos[15] - joint_world_pos[14]  # LeftLeg - LeftUpLeg
    v_shin = joint_world_pos[16] - joint_world_pos[15]   # LeftFoot - LeftLeg
    th_crouch_thigh = 0.94   # +53.9 deg forward thigh raise
    th_crouch_shin = -1.60   # -91.7 deg knee bend (world shin = -0.66 rad)
    th_crouch_foot = 0.66    # +37.8 deg ankle compensation -> world foot rot = 0.0 rad (flat boot sole!)
    c_th, s_th = math.cos(th_crouch_thigh), math.sin(th_crouch_thigh)
    w_sh = th_crouch_thigh + th_crouch_shin
    c_sh, s_sh = math.cos(w_sh), math.sin(w_sh)
    dy_thigh_new = c_th * float(v_thigh[1]) - s_th * float(v_thigh[2])
    dy_shin_new = c_sh * float(v_shin[1]) - s_sh * float(v_shin[2])
    foot_rise = (dy_thigh_new + dy_shin_new) - float(v_thigh[1] + v_shin[1])
    hips_bind = joint_world_pos[0]
    crouch_hips_y = float(hips_bind[1]) - foot_rise
    crouch_hips_z = float(hips_bind[2]) + 0.045
    gb.nodes[n_armature]["extras"] = {
        "hipsBindY": round(float(hips_bind[1]), 6),
        "hipsBindZ": round(float(hips_bind[2]), 6),
        "crouchHipsY": round(crouch_hips_y, 6),
        "crouchHipsZ": round(crouch_hips_z, 6),
        "crouchAngles": [th_crouch_thigh, th_crouch_shin, th_crouch_foot],
    }

    def rigid_jw(n_verts: int, j0: int, j1: int = 0, w1: float = 0.0) -> tuple[np.ndarray, np.ndarray]:
        j_arr = np.zeros((n_verts, 4), dtype=np.uint8)
        w_arr = np.zeros((n_verts, 4), dtype=np.float32)
        j_arr[:, 0] = j0
        w_arr[:, 0] = 1.0 - w1
        if w1 > 0.0:
            j_arr[:, 1] = j1
            w_arr[:, 1] = w1
        return j_arr, w_arr

    root_nodes = [n_armature]
    total_tris_per_op = 0
    for friendly in (True, False):
        # Grounded slate-charcoal / ranger-charcoal BDU (sRGB ~90..102 — NEVER flat dead-black!) + rich MOLLE Coyote-FDE carrier
        bdu_col = hex_rgb(0x5A626B if friendly else 0x625650)
        boot_col = hex_rgb(0x22252A)
        carrier_col = hex_rgb(0xC99F69 if friendly else 0xAD6242)
        helmet_col = hex_rgb(0x6C5E4B if friendly else 0x56463D)
        skin_col = hex_rgb(0xAC8764)
        pouch_col = hex_rgb(0xB98E56 if friendly else 0x965134)
        dark_gear = hex_rgb(0x24282E)
        iff_col = hex_rgb(0x2CF2DC if friendly else 0xFF6236)
        visor_col = hex_rgb(0x40F4FF if friendly else 0xFF7D2A)
        nvg_lens_col = hex_rgb(0x32EBDA if friendly else 0x42D2B4)
        metal_col = hex_rgb(0x8C9AA8)
        holo_fde = hex_rgb(0xC29D6C)
        ear_col = hex_rgb(0x31363C if friendly else 0x3A2F2C)

        buckets = [dict(p=[], n=[], u=[], c=[], j=[], w=[], i=[], off=0) for _ in range(3)]

        def push(mat, p, n, u, idx, base_c, j_in, w_in, scale=3.2, shade=False, iff=False, dark_below=None, crease_ao=None, vest_trim=False):
            bk = buckets[mat]
            p = np.asarray(p, dtype=np.float32)
            n = np.asarray(n, dtype=np.float32)
            p_in_len = len(p)
            idx_in = idx
            p, n, uvq, idx_out = project_cardinal_chart_uvs(p, n, u, idx, scale=scale)
            if len(p) == p_in_len:
                j_out, w_out = j_in, w_in
            else:
                flat_tri = idx_in.reshape(-1)
                j_out, w_out = j_in[flat_tri], w_in[flat_tri]
            cols = np.tile(base_c[None, :], (len(p), 1))
            if crease_ao is not None:
                if len(p) == p_in_len:
                    cols = np.clip(cols * crease_ao[:, None], 0.03, 1.0)
                else:
                    cols = np.clip(cols * crease_ao[idx_in.reshape(-1, 3)].reshape(-1)[:, None], 0.03, 1.0)
            idx = idx_out
            if dark_below is not None:
                cols[p[:, 1] < dark_below] = bdu_col
            if vest_trim:
                border = (
                    ((p[:, 1] > 1.06) & (p[:, 1] < 1.135))
                    | ((p[:, 1] > 1.505) & (p[:, 1] < 1.565))
                    | ((p[:, 1] > 1.12) & (p[:, 1] < 1.48) & (np.abs(p[:, 0]) > 0.165))
                )
                cols[border] = dark_gear
            if shade:
                cav_ao = 0.88 + 0.14 * np.clip(n[:, 1], -0.6, 0.85)
                leg_ground_ao = np.clip(0.84 + 0.16 * np.clip(p[:, 1] / 0.85, 0.0, 1.0), 0.82, 1.0)
                cols = np.clip(cols * np.clip(cav_ao * leg_ground_ao, 0.72, 1.08)[:, None], 0.03, 1.0)
            if iff is not None and isinstance(iff, np.ndarray):
                iff_v = iff if len(p) == p_in_len else iff[idx_in.reshape(-1, 3)].reshape(-1)
                cols[iff_v == 1] = hex_rgb(0x161B22)
                cols[iff_v == 2] = iff_col
            bk["p"].append(p)
            bk["n"].append(n)
            bk["u"].append(uvq)
            bk["c"].append(cols)
            bk["j"].append(j_out)
            bk["w"].append(w_out)
            bk["i"].append(idx + bk["off"])
            bk["off"] += len(p)

        def push_part(mat, part, color, scale=6.0, joint: int = 3, joint2: int = 0, w2: float = 0.0):
            jp, wp = rigid_jw(len(part[0]), joint, joint2, w2)
            push(mat, part[0], part[1], part[2], part[3], color, jp, wp, scale=scale)

        for mname, sk_p, sk_n, uv, idx, bind_p, w20_raw in raw_prims:
            ap = to_actor_space(sk_p)
            an = to_actor_nrm(sk_n)
            if mname == "Soldier_Glass":
                gp, gn, guv, gidx = phong_subdivide_organic(ap, uv, idx, alpha=0.35)
                gj, gw = rigid_jw(len(gp), 5)
                push(2, gp, gn, guv if guv is not None else uv, gidx, visor_col, gj, gw, scale=6.0)
                continue
            if mname == "Soldier_Metal":
                mj, mw = dense20_to_top4(w20_raw)
                push(2, ap, recompute_vertex_normals(ap, idx, weld_ref=ap), uv, idx, metal_col, mj, mw, scale=6.0)
                continue

            w20_cur = w20_raw
            if mname == "Soldier_Flesh":
                tri0 = idx.reshape(-1, 3)
                w0, w1_s, w2_s = w20_raw[tri0[:, 0]], w20_raw[tri0[:, 1]], w20_raw[tri0[:, 2]]
                w20_cur = np.stack([w0, w1_s, w2_s, 0.5 * (w0 + w1_s), 0.5 * (w1_s + w2_s), 0.5 * (w2_s + w0)], axis=1).reshape(-1, 20)
                ap, an, uv_sub, idx = phong_subdivide_organic(ap, uv, idx, alpha=0.38)
                uv = uv_sub if uv_sub is not None else uv
            else:
                an = recompute_vertex_normals(ap, idx, weld_ref=ap)

            iff_code_all = None
            if mname == "Soldier_Clothes":
                abx = np.abs(bind_p[:, 0])
                by = bind_p[:, 1]
                iff_code_all = np.zeros(len(bind_p), dtype=np.int32)
                border_m = (abx > 0.225) & (abx < 0.345) & (by > 1.54) & (by < 1.76)
                inner_m = (abx > 0.242) & (abx < 0.328) & (by > 1.555) & (by < 1.745)
                iff_code_all[border_m] = 1
                iff_code_all[inner_m] = 2

            j4_cur, w4_cur = dense20_to_top4(w20_cur)
            crease_ao_all = None
            if mname in ("Soldier_Clothes", "Soldier_Fabric"):
                y = ap[:, 1]
                mask = smoothstep(0.20, 0.32, y) * (1.0 - smoothstep(1.44, 1.54, y))
                if mname == "Soldier_Fabric":
                    mask = mask * (1.0 - smoothstep(1.05, 1.15, y))
                fold_wave = (
                    0.0095 * np.sin(y * 25.0 + ap[:, 0] * 13.0 + ap[:, 2] * 9.0)
                    + 0.0055 * np.cos(y * 42.0 - ap[:, 2] * 16.0)
                    + 0.0028 * np.sin(y * 64.0 + ap[:, 0] * 20.0)
                )
                disp = fold_wave * mask
                ap_ref = ap.copy()
                ap = (ap + an * disp[:, None].astype(np.float32)).astype(np.float32)
                an = recompute_vertex_normals(ap, idx, weld_ref=ap_ref)
                crease_ao_all = np.clip(1.0 + disp * 48.0, 0.54, 1.28).astype(np.float32)
            tri = idx.reshape(-1, 3)
            cen_y = ap[tri, 1].mean(axis=1)
            if mname in ("Soldier_Clothes", "Soldier_Flesh", "Soldier_Boots", "Soldier_Shoes", "Soldier_Skin"):
                mat_tri = np.zeros(len(tri), dtype=np.int32)
            elif mname == "Soldier_Armor":
                mat_tri = np.ones(len(tri), dtype=np.int32)
            elif mname in ("Soldier_Fabric", "Soldier_Elements"):
                mat_tri = np.where(cen_y < 1.15, 0, 1).astype(np.int32)
            elif mname == "Soldier_Iron":
                mat_tri = np.where(cen_y >= 1.62, 1, 0).astype(np.int32)
            else:
                mat_tri = np.zeros(len(tri), dtype=np.int32)
            for mat in (0, 1):
                sel = tri[mat_tri == mat]
                if len(sel) == 0:
                    continue
                used, inv = np.unique(sel.ravel(), return_inverse=True)
                sub_idx = inv.reshape(-1).astype(np.uint32)
                if mat == 0:
                    col = {"Soldier_Boots": boot_col, "Soldier_Shoes": boot_col, "Soldier_Skin": dark_gear, "Soldier_Flesh": skin_col}.get(mname, bdu_col)
                    push(
                        0,
                        ap[used],
                        an[used],
                        uv[used],
                        sub_idx,
                        col,
                        j4_cur[used],
                        w4_cur[used],
                        scale=2.2,
                        shade=(mname != "Soldier_Flesh"),
                        iff=(iff_code_all[used] if iff_code_all is not None else None),
                        crease_ao=(crease_ao_all[used] if crease_ao_all is not None else None),
                    )
                else:
                    col = helmet_col if mname == "Soldier_Iron" else carrier_col
                    push(
                        1,
                        ap[used],
                        an[used],
                        None if mname in ("Soldier_Armor", "Soldier_Elements") else uv[used],
                        sub_idx,
                        col,
                        j4_cur[used],
                        w4_cur[used],
                        scale=3.8,
                        shade=True,
                        vest_trim=(mname == "Soldier_Armor"),
                    )

        # Chest gear & held M4A1 carbine bound to Spine2 (joint 3); Head gear bound to Head (joint 5); Knee pads bound to LeftLeg(15)/RightLeg(18)
        for part in pouch_frames + molle_straps + stanag_tops:
            push_part(0, part, dark_gear, scale=3.2, joint=3)
        for side_i, shin_j, thigh_j in ((0, 15, 14), (1, 18, 17)):
            push_part(0, kpad_caps[side_i], dark_gear, scale=3.2, joint=shin_j, joint2=thigh_j, w2=0.15)
            push_part(0, kpad_straps[side_i * 2], dark_gear, scale=3.2, joint=shin_j, joint2=thigh_j, w2=0.15)
            push_part(0, kpad_straps[side_i * 2 + 1], dark_gear, scale=3.2, joint=shin_j, joint2=thigh_j, w2=0.15)
            push_part(1, kpad_frames[side_i], pouch_col, scale=4.2, joint=shin_j, joint2=thigh_j, w2=0.15)
        push_part(0, goggle_gasket, hex_rgb(0x15181D), scale=3.2, joint=5)
        push_part(0, admin_patch, dark_gear, scale=3.2, joint=3)
        push_part(0, admin_pip, iff_col, scale=3.2, joint=3)
        for part in retention_tabs:
            push_part(1, part, carrier_col, scale=3.8, joint=3)
        push_part(0, radio, dark_gear, scale=3.2, joint=3)
        push_part(0, nvg_counterweight, dark_gear, scale=3.2, joint=5)
        for part in back_pack_parts:
            push_part(0, part, dark_gear, scale=3.2, joint=3)
        for part in pouches:
            push_part(1, part, pouch_col, scale=4.2, joint=3)
        push_part(1, earcup_l, ear_col, scale=3.2, joint=5)
        push_part(1, earcup_r, ear_col, scale=3.2, joint=5)
        push_part(1, nvg_shroud, hex_rgb(0x524639), scale=3.2, joint=5)
        push_part(2, goggle_visor, visor_col, scale=6.0, joint=5)
        push_part(2, nvg_arm, hex_rgb(0x3A424C), joint=5)
        for part in nvg_tubes:
            push_part(2, part, hex_rgb(0x1B2027), joint=5)
        for part in nvg_lenses:
            push_part(2, part, nvg_lens_col, joint=5)
        push_part(2, nvg_bridge, hex_rgb(0x242A32), joint=5)
        push_part(2, antenna, hex_rgb(0x1B2027), joint=3)
        push_part(2, m4_body, metal_col, joint=3)
        push_part(2, m4_mag, hex_rgb(0x46505A), joint=3)
        push_part(2, m4_holo, holo_fde, joint=3)
        push_part(2, m4_holo_dark, hex_rgb(0x14181E), joint=3)

        team = "Friendly" if friendly else "Enemy"
        prim_specs = []
        tris_now = 0
        for mat, bk in enumerate(buckets):
            vp = np.vstack(bk["p"])
            vn = np.vstack(bk["n"])
            vu = np.vstack(bk["u"])
            vc = np.vstack(bk["c"])
            vj = np.vstack(bk["j"])
            vw = np.vstack(bk["w"])
            gidx = np.concatenate(bk["i"])
            tris_now += len(gidx) // 3
            prim_specs.append((vp, vn, vu, vc, vj, vw, gidx, mat))

        skinned_mid = gb.add_skinned_multi_primitive_mesh(f"Operator{team}SkinnedMesh", prim_specs)
        n_root = len(gb.nodes)
        gb.nodes.append({"name": f"Operator{team}", "mesh": skinned_mid, "skin": 0})
        root_nodes.append(n_root)
        if friendly:
            total_tris_per_op = int(tris_now)

    # Author 4 twist-free monotonic skeletal animation clips (ready_idle, walk, crouch_idle, death)
    def q_rx(a: float) -> list[float]:
        return [math.sin(a * 0.5), 0.0, 0.0, math.cos(a * 0.5)]

    def q_ry(a: float) -> list[float]:
        return [0.0, math.sin(a * 0.5), 0.0, math.cos(a * 0.5)]

    def add_clip(clip_name: str, times: list[float], tracks: list[tuple[int, str, list[list[float]]]]) -> None:
        t_arr = np.array(times, dtype=np.float32)
        in_acc = gb.add_accessor(t_arr.tobytes(), len(times), "SCALAR", 5126, vmin=[float(times[0])], vmax=[float(times[-1])])
        samplers, channels = [], []
        for j_ord, path, kfs in tracks:
            v_arr = np.array(kfs, dtype=np.float32)
            atype = "VEC4" if path == "rotation" else "VEC3"
            out_acc = gb.add_accessor(v_arr.tobytes(), len(kfs), atype, 5126)
            s_idx = len(samplers)
            samplers.append({"input": in_acc, "interpolation": "LINEAR", "output": out_acc})
            channels.append({"sampler": s_idx, "target": {"node": joint_node_ids[j_ord], "path": path}})
        gb.animations.append({"name": clip_name, "samplers": samplers, "channels": channels})

    hx, hy, hz = float(hips_bind[0]), float(hips_bind[1]), float(hips_bind[2])
    add_clip("ready_idle", [0.0, 0.8, 1.6], [
        (0, "translation", [[hx, hy, hz], [hx, hy - 0.008, hz], [hx, hy, hz]]),
        (2, "rotation", [q_rx(0.0), q_rx(-0.022), q_rx(0.0)]),
        (4, "rotation", [q_rx(0.0), q_rx(0.022), q_rx(0.0)]),
    ])
    add_clip("walk", [0.0, 0.25, 0.50, 0.75, 1.00], [
        (0, "translation", [[hx, hy, hz], [hx, hy - 0.024, hz], [hx, hy, hz], [hx, hy - 0.024, hz], [hx, hy, hz]]),
        (1, "rotation", [q_ry(0.0), q_ry(-0.055), q_ry(0.0), q_ry(0.055), q_ry(0.0)]),
        (14, "rotation", [q_rx(0.0), q_rx(0.44), q_rx(0.0), q_rx(-0.36), q_rx(0.0)]),
        (15, "rotation", [q_rx(-0.10), q_rx(-0.26), q_rx(-0.12), q_rx(-0.48), q_rx(-0.10)]),
        (16, "rotation", [q_rx(0.10), q_rx(-0.14), q_rx(0.12), q_rx(0.24), q_rx(0.10)]),
        (17, "rotation", [q_rx(0.0), q_rx(-0.36), q_rx(0.0), q_rx(0.44), q_rx(0.0)]),
        (18, "rotation", [q_rx(-0.10), q_rx(-0.48), q_rx(-0.12), q_rx(-0.26), q_rx(-0.10)]),
        (19, "rotation", [q_rx(0.10), q_rx(0.24), q_rx(0.12), q_rx(-0.14), q_rx(0.10)]),
    ])
    add_clip("crouch_idle", [0.0, 0.5, 1.0], [
        (0, "translation", [[hx, crouch_hips_y, crouch_hips_z], [hx, crouch_hips_y - 0.006, crouch_hips_z], [hx, crouch_hips_y, crouch_hips_z]]),
        (1, "rotation", [q_rx(-0.12), q_rx(-0.135), q_rx(-0.12)]),
        (4, "rotation", [q_rx(0.12), q_rx(0.135), q_rx(0.12)]),
        (14, "rotation", [q_rx(th_crouch_thigh), q_rx(th_crouch_thigh), q_rx(th_crouch_thigh)]),
        (15, "rotation", [q_rx(th_crouch_shin), q_rx(th_crouch_shin), q_rx(th_crouch_shin)]),
        (16, "rotation", [q_rx(th_crouch_foot), q_rx(th_crouch_foot), q_rx(th_crouch_foot)]),
        (17, "rotation", [q_rx(th_crouch_thigh), q_rx(th_crouch_thigh), q_rx(th_crouch_thigh)]),
        (18, "rotation", [q_rx(th_crouch_shin), q_rx(th_crouch_shin), q_rx(th_crouch_shin)]),
        (19, "rotation", [q_rx(th_crouch_foot), q_rx(th_crouch_foot), q_rx(th_crouch_foot)]),
    ])
    add_clip("death", [0.0, 0.35, 0.70], [
        (0, "translation", [[hx, hy, hz], [hx, crouch_hips_y, hz + 0.12], [hx, 0.22, hz + 0.36]]),
        (0, "rotation", [q_rx(0.0), q_rx(0.55), q_rx(1.42)]),
        (14, "rotation", [q_rx(0.0), q_rx(0.75), q_rx(0.25)]),
        (15, "rotation", [q_rx(0.0), q_rx(-1.20), q_rx(-0.40)]),
        (17, "rotation", [q_rx(0.0), q_rx(0.68), q_rx(0.20)]),
        (18, "rotation", [q_rx(0.0), q_rx(-1.10), q_rx(-0.35)]),
    ])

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

    # 1. Extract & upgrade M4A1 PBR textures to 1024x1024 (upstream 2048x2048; palette 'P' images converted to RGB BEFORE resize)
    TEX = 1024

    def load_tex(g_src: dict, bc_src: bytes, img_idx: int, resample) -> np.ndarray:
        im = extract_pil_image(g_src, bc_src, img_idx).convert("RGB")
        return np.asarray(im.resize((TEX, TEX), resample), dtype=np.float32)

    m4_nrm_raw = load_tex(g_m4, bc_m4, 0, Image.Resampling.BILINEAR)
    m4_col_raw = load_tex(g_m4, bc_m4, 1, Image.Resampling.LANCZOS)
    m4_mr = load_tex(g_m4, bc_m4, 2, Image.Resampling.BILINEAR)
    metal_mask = np.clip(m4_mr[..., 2] / 255.0, 0.0, 1.0)

    # Fine longitudinal CNC brushed-steel micro-grain on metallic texels (deterministic)
    rng = np.random.default_rng(24)
    rows = np.convolve(rng.standard_normal(TEX + 8), np.ones(3, dtype=np.float64) / 3.0, mode="same")[4:-4]
    rows = np.clip(rows / max(float(rows.std()) * 2.4, 1e-6), -1.0, 1.0).astype(np.float32)
    rows_b = np.roll(rows, 5)
    xs = np.linspace(0.0, 2.0 * math.pi, TEX, dtype=np.float32)[None, :]
    streak = rows[:, None] * (0.80 + 0.20 * np.sin(xs * 3.0 + rows[:, None] * 2.0))
    streak_b = rows_b[:, None] * (0.80 + 0.20 * np.cos(xs * 2.0 + rows_b[:, None] * 2.0))
    brush_w = np.clip((metal_mask - 0.4) / 0.3, 0.0, 1.0)

    gun_tint = np.array([118.0, 128.0, 142.0], dtype=np.float32)[None, None, :]
    poly_tint = np.array([36.0, 39.0, 44.0], dtype=np.float32)[None, None, :]
    rel_var = np.clip(m4_col_raw / np.maximum(np.mean(m4_col_raw), 1.0), 0.72, 1.42)
    m4_col_f = (metal_mask[..., None] * gun_tint + (1.0 - metal_mask[..., None]) * poly_tint) * rel_var
    m4_col_f = m4_col_f * (1.0 + 0.08 * streak * brush_w)[..., None]  # +-8% brushed-steel albedo streaks
    m4_col = np.clip(m4_col_f, 20.0, 232.0).astype(np.uint8)

    nv = m4_nrm_raw / 255.0 * 2.0 - 1.0
    nv[..., 0] += 0.08 * streak * brush_w
    nv[..., 1] += 0.08 * streak_b * brush_w
    nv /= np.maximum(np.linalg.norm(nv, axis=-1, keepdims=True), 1e-6)
    m4_nrm = np.clip(np.round((nv * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)

    m4_mr_out = m4_mr.copy()
    m4_mr_out[..., 0] = 245.0
    rough_metal = np.clip(m4_mr[..., 1] * 0.50 + 6.0 * streak, 42.0, 98.0)  # 0.16..0.38 crisp brushed gunmetal speculars!
    rough_poly = np.clip(m4_mr[..., 1] * 1.08, 192.0, 232.0)
    m4_mr_out[..., 1] = np.clip(metal_mask * rough_metal + (1.0 - metal_mask) * rough_poly, 38.0, 236.0)
    m4_orm = np.clip(np.round(m4_mr_out), 0, 255).astype(np.uint8)

    # 2. DJMaesen 1P arms at 1024x1024: razor-clean UV-island two-tone Coyote-Tan suede + woven Carbon-Knuckle shells (zero pixel-noise speckling!)
    arm_nrm_raw = load_tex(g_a, bc_a, 0, Image.Resampling.BILINEAR).astype(np.uint8)
    arm_orm_raw = load_tex(g_a, bc_a, 1, Image.Resampling.BILINEAR)
    arm_base_raw = load_tex(g_a, bc_a, 2, Image.Resampling.LANCZOS)
    glove_col, sleeve_col, arm_nrm, arm_orm = bake_clean_two_tone_gloves(arm_nrm_raw, arm_orm_raw, arm_base_raw)

    # 3. Map M4A1 & Arms into FPS-LIke 1P weapon local coordinates:
    #    T_wp[2] = -0.325 + rear stock trim at z_local <= -0.015 prevents buttstock slab from EVER swinging into camera during reload!
    wp_scale = 0.51
    yaw_in = -0.046
    cy, sy = math.cos(yaw_in), math.sin(yaw_in)
    R_wp = np.array([[cy, 0, -sy], [0, 1, 0], [sy, 0, cy]], dtype=np.float32)
    T_wp = np.array([-0.052, 0.068, -0.325], dtype=np.float32)

    def xform_m4(part_tuple, local_pivot: np.ndarray | None = None):
        p, n, u, idx = part_tuple
        pw = ((p * wp_scale) @ R_wp.T) + T_wp
        nw = n @ R_wp.T
        if local_pivot is not None:
            pw = pw - local_pivot
        return pw, nw, u, idx

    mag_pivot = ((np.array([0.0, -0.20, -0.31], dtype=np.float32) * wp_scale) @ R_wp.T) + T_wp
    bolt_pivot = ((np.array([0.075, 0.085, -0.05], dtype=np.float32) * wp_scale) @ R_wp.T) + T_wp
    muzzle_pt = ((np.array([-0.002, 0.049, -1.265], dtype=np.float32) * wp_scale) @ R_wp.T) + T_wp
    # Coated glass + reticle sit inside the inner black bezel of the open-tunnel EXPS3 (hood center y=0.228, z=-0.180)
    holo_lens_pt = ((np.array([0.0, 0.224, -0.180], dtype=np.float32) * wp_scale) @ R_wp.T) + T_wp

    body_xf = xform_m4(m4_parts["body_1p"])  # 100% closed manifold 1P receiver + CNC buffer cap (zero buttstock intrusion during reload)
    exps3_fde_hood, exps3_dark_chassis = make_exps3_sight_meshes()
    exps3_fde_parts = [xform_m4(exps3_fde_hood)]
    exps3_hw_parts = [xform_m4(exps3_dark_chassis)]
    mag_xf = xform_m4(m4_parts["mag"], local_pivot=mag_pivot)
    bolt_xf = xform_m4(m4_parts["bolt"], local_pivot=bolt_pivot)

    # Add sculpted multi-part FDE AN/PEQ-15 Laser Aiming Module sitting proudly atop the forward Picatinny rail (y_rail=0.121)
    peq_center_m4 = np.array([-0.002, 0.146, -0.605], dtype=np.float32)
    peq_box = make_box_mesh(((peq_center_m4 * wp_scale) @ R_wp.T) + T_wp, [0.054, 0.026, 0.098], rot_y=yaw_in)
    peq_clamp = make_box_mesh((((peq_center_m4 + np.array([-0.044, -0.016, 0.0], dtype=np.float32)) * wp_scale) @ R_wp.T) + T_wp, [0.014, 0.012, 0.056], rot_y=yaw_in)
    peq_dial = make_box_mesh((((peq_center_m4 + np.array([-0.006, 0.030, 0.012], dtype=np.float32)) * wp_scale) @ R_wp.T) + T_wp, [0.022, 0.009, 0.022], rot_y=yaw_in)
    peq_emit_l = make_box_mesh((((peq_center_m4 + np.array([-0.024, 0.002, -0.098], dtype=np.float32)) * wp_scale) @ R_wp.T) + T_wp, [0.014, 0.014, 0.018], rot_y=yaw_in)
    peq_emit_r = make_box_mesh((((peq_center_m4 + np.array([0.022, 0.002, -0.098], dtype=np.float32)) * wp_scale) @ R_wp.T) + T_wp, [0.014, 0.014, 0.018], rot_y=yaw_in)

    def to_wp(pt_m4) -> np.ndarray:
        return ((np.array(pt_m4, dtype=np.float32) * wp_scale) @ R_wp.T) + T_wp

    # Legible 3D M-LOK slots (bright chamfered bezels + deep dark cutouts) on both vertical side faces AND the
    # 1P-camera-facing upper-left / upper-right 45-degree oblique handguard flats, + stainless gas tube + Picatinny teeth
    mlok_cut_parts, mlok_bezel_parts, steel_parts, tooth_parts = [], [], [], []
    for z_m4 in (-0.42, -0.52, -0.62, -0.72):
        for y_m4 in (0.064, 0.012):
            for side_x, bz_x in ((-0.0778, -0.0756), (0.0742, 0.0720)):
                mlok_cut_parts.append(make_box_mesh(to_wp([side_x, y_m4, z_m4]), [0.0055, 0.0115, 0.038], rot_y=yaw_in))
                mlok_bezel_parts.append(make_box_mesh(to_wp([bz_x, y_m4, z_m4]), [0.0038, 0.0160, 0.044], rot_y=yaw_in))
        for ox, rz in ((-0.054, 0.78), (0.051, -0.78)):
            mlok_cut_parts.append(make_box_mesh(to_wp([ox, 0.092, z_m4]), [0.005, 0.012, 0.038], rot_y=yaw_in, rot_z=rz))
            mlok_bezel_parts.append(make_box_mesh(to_wp([ox, 0.092, z_m4]), [0.0038, 0.0165, 0.044], rot_y=yaw_in, rot_z=rz))
    steel_parts.append(make_cylinder_mesh(to_wp([0.0, 0.082, -0.36]), to_wp([0.0, 0.082, -0.76]), 0.008, segs=12))
    for k in range(14):
        z_t = -0.34 - k * (0.44 / 13.0)
        tooth_parts.append(make_box_mesh(to_wp([0.0, 0.123, z_t]), [0.030, 0.007, 0.010], rot_y=yaw_in))

    # 4. Align DJMaesen sculpted RightArm (trigger hand) & LeftArm (support hand) onto M4A1 grips
    #    RightGripFrame in arms scaled (*0.015, rotY 180) is [0.0, 0.0962, -0.1321]; M4 pistol grip is at [0, -0.14, 0.21] in M4 space
    #    LeftGripFrame in arms scaled is [0.0013, 0.1361, -0.5677]; M4 foregrip/handguard is at [0, -0.05, -0.56] in M4 space
    r_grip_target = ((np.array([0.005, -0.065, 0.195], dtype=np.float32) * wp_scale) @ R_wp.T) + T_wp
    l_grip_target = ((np.array([-0.008, -0.035, -0.555], dtype=np.float32) * wp_scale) @ R_wp.T) + T_wp
    arm_scale = 0.015 * 0.62

    def extract_arm_prims(mesh_idx: int, src_anchor: np.ndarray, dst_anchor: np.ndarray, droop_left: bool):
        """Keep 100% of sleeve/glove triangles intact; route forearms smoothly down and out of view instead of clipping."""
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
                # Proximal left forearm bends smoothly downward and closes into a neat taper far below the screen
                back_t = np.clip((pw[:, 2] - (dst_anchor[2] + 0.04)) / 0.26, 0.0, 2.0)
                pw[:, 1] -= (back_t ** 1.25) * 0.22
                pw[:, 0] -= back_t * 0.05
                far = back_t > 1.0
                if np.any(far):
                    center_xy = pw[far][:, :2].mean(axis=0)
                    tp = np.clip((back_t - 1.15) / 0.85, 0.0, 1.0)
                    tp = tp * tp * (3.0 - 2.0 * tp)
                    pw[:, :2] += (center_xy[None, :] - pw[:, :2]) * (tp * 0.92)[:, None]
            else:
                # Right forearm exits cleanly below the bottom-right viewport edge and closes into a neat taper off-screen
                back_r = np.clip((pw[:, 2] - (dst_anchor[2] + 0.04)) / 0.24, 0.0, 2.2)
                pw[:, 1] -= (back_r ** 1.15) * 0.30
                pw[:, 0] += back_r * 0.055
                pw[:, 2] = np.minimum(pw[:, 2], -0.065) - back_r * 0.02
                far_r = back_r > 1.0
                if np.any(far_r):
                    center_xy_r = pw[far_r][:, :2].mean(axis=0)
                    tp_r = np.clip((back_r - 1.15) / 0.85, 0.0, 1.0)
                    tp_r = tp_r * tp_r * (3.0 - 2.0 * tp_r)
                    pw[:, :2] += (center_xy_r[None, :] - pw[:, :2]) * (tp_r * 0.92)[:, None]
            tri = idx.reshape(-1, 3)
            used_v, remapped_idx = np.unique(tri.ravel(), return_inverse=True)
            pw = pw[used_v]
            nw = nw[used_v]
            uv = uv[used_v]
            mname = g_a["materials"][pr["material"]]["name"]
            is_glove = "Glove" in mname
            prims_out.append((is_glove, pw, nw, uv, remapped_idx.reshape(-1).astype(np.uint32)))
        return prims_out

    right_prims = extract_arm_prims(1, np.array([0.0, 0.0962, -0.1321], dtype=np.float32), r_grip_target, droop_left=False)
    left_prims = extract_arm_prims(0, np.array([0.0013, 0.1361, -0.5677], dtype=np.float32), l_grip_target, droop_left=True)

    gb = QuantizedGlbBuilder(quantize=True)
    t_m4_col = gb.add_image_webp(m4_col, "RX24_Albedo")
    t_m4_nrm = gb.add_image_webp(m4_nrm, "RX24_Normal", lossless=True)
    t_m4_orm = gb.add_image_webp(m4_orm, "RX24_ORM", lossless=True)

    t_glv_col = gb.add_image_webp(glove_col, "Glove_CoyoteCarbon_Albedo")
    t_slv_col = gb.add_image_webp(sleeve_col, "Sleeve_Charcoal_Albedo")
    t_arm_nrm = gb.add_image_webp(arm_nrm, "Arms_Normal", lossless=True)
    t_arm_orm = gb.add_image_webp(arm_orm, "Arms_ORM", lossless=True)

    anod_alb, anod_nrm, anod_orm = make_brushed_anodized_maps(256)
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
                "roughnessFactor": 0.76,
            },
            "normalTexture": {"index": t_m4_nrm, "scale": 0.72},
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

    # Mat 5: Bright brushed stainless-steel gas tube, M-LOK machined bezels & Picatinny top-rail teeth
    gb.materials.append(
        {
            "name": "RX24_StainlessSteel",
            "pbrMetallicRoughness": {
                "baseColorFactor": [0.76, 0.80, 0.86, 1.0],
                "baseColorTexture": {"index": t_anod_alb},
                "metallicRoughnessTexture": {"index": t_anod_orm},
                "metallicFactor": 0.96,
                "roughnessFactor": 0.36,
            },
            "normalTexture": {"index": t_anod_nrm, "scale": 0.32},
        }
    )

    m_body = gb.add_primitive_mesh("RX24BodyMesh", *body_xf, 0)
    # Combine precision CNC EXPS3 FDE outer hood/battery cradle + PEQ-15 FDE housing
    fde_all = merge_meshes([*exps3_fde_parts, peq_box])
    m_fde = gb.add_primitive_mesh("RX24FdeAttachmentsMesh", *fde_all, 1)

    hw_parts = [*exps3_hw_parts, peq_dial, peq_clamp, peq_emit_l, peq_emit_r]
    hw_all = merge_meshes([*hw_parts, *mlok_cut_parts])
    m_hw = gb.add_primitive_mesh("RX24MlokAndDialMesh", *hw_all, 2)
    m_steel = gb.add_primitive_mesh("RX24SteelMesh", *merge_meshes([*steel_parts, *mlok_bezel_parts, *tooth_parts]), 5)

    m_mag = gb.add_primitive_mesh("RX24MagazineMesh", *mag_xf, 0)
    m_bolt = gb.add_primitive_mesh("RX24BoltMesh", *bolt_xf, 0)

    def add_arm_group(group_name: str, prims: list, pivot: np.ndarray | None = None, role: str | None = None) -> int:
        child_ids = []
        for k, (is_glv, pw, nw, uv, idx) in enumerate(prims):
            if len(idx) == 0:
                continue
            pts = pw - pivot if pivot is not None else pw
            mid = gb.add_primitive_mesh(f"{group_name}_{'Glove' if is_glv else 'Sleeve'}_{k}", pts, nw, uv, idx, 3 if is_glv else 4, col=None)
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
    n_steel = len(gb.nodes); gb.nodes.append({"name": "rx24-steel", "mesh": m_steel})
    n_static = len(gb.nodes); gb.nodes.append({"name": "rx24-static", "children": [n_body, n_fde, n_hw, n_steel]})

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
            "extras": {"windowSize": [0.047, 0.066]},
        }
    )
    n_muz = len(gb.nodes)
    gb.nodes.append({"name": "rx24-muzzle", "translation": [round(float(x), 6) for x in muzzle_pt], "extras": {"role": "muzzle"}})

    # Canonical a1dbv Wave AAA-4 R13 1P Weapon Sockets (Muzzle_Socket, Sight_Aim_Socket, Grip_R_Socket, Mag_Grab_Socket)
    grip_r_pt = to_wp([0.0, -0.10, 0.04])
    q_wp = [0.0, round(math.sin(yaw_in * 0.5), 6), 0.0, round(math.cos(yaw_in * 0.5), 6)]
    n_sock_muzzle = len(gb.nodes)
    gb.nodes.append({"name": "Muzzle_Socket", "translation": [round(float(x), 6) for x in muzzle_pt], "rotation": q_wp})
    n_sock_sight = len(gb.nodes)
    gb.nodes.append({"name": "Sight_Aim_Socket", "translation": [round(float(x), 6) for x in holo_lens_pt], "rotation": q_wp})
    n_sock_grip = len(gb.nodes)
    gb.nodes.append({"name": "Grip_R_Socket", "translation": [round(float(x), 6) for x in grip_r_pt], "rotation": q_wp})
    n_sock_mag = len(gb.nodes)
    gb.nodes.append({"name": "Mag_Grab_Socket", "translation": [0.0, 0.0, 0.0]})
    gb.nodes[n_mag].setdefault("children", []).append(n_sock_mag)

    n_root = len(gb.nodes)
    gb.nodes.append({
        "name": "rx24-aaa-root",
        "children": [n_static, n_mag, n_bolt, n_trig, n_supp, n_holo, n_muz, n_sock_muzzle, n_sock_sight, n_sock_grip],
    })

    # 5. Sculpted PBR 1P P9 Tactical Sidearm + Sculpted Armored Relay Beacon (eliminates AT-01/AT-02 primitive boxes)
    props = build_sculpted_sidearm_and_beacon(make_beveled_box, make_cylinder_mesh, merge_meshes)
    p9_r_grip = np.array([0.004, -0.068, -0.145], dtype=np.float32)
    p9_l_grip = np.array([-0.016, -0.068, -0.165], dtype=np.float32)
    p9_right_prims = extract_arm_prims(1, np.array([0.0, 0.0962, -0.1321], dtype=np.float32), p9_r_grip, droop_left=False)
    p9_left_prims = extract_arm_prims(0, np.array([0.0013, 0.1361, -0.5677], dtype=np.float32), p9_l_grip, droop_left=True)

    m_p9_frame = gb.add_primitive_mesh("P9FrameMesh", *props["p9_frame"], 2)
    m_p9_barrel = gb.add_primitive_mesh("P9BarrelMesh", *props["p9_barrel"], 5)
    m_p9_slide = gb.add_primitive_mesh("P9SlideMesh", *props["p9_slide"], 5)
    m_p9_mag = gb.add_primitive_mesh("P9MagMesh", *props["p9_mag"], 2)

    n_p9_fr = len(gb.nodes); gb.nodes.append({"name": "p9-frame", "mesh": m_p9_frame})
    n_p9_br = len(gb.nodes); gb.nodes.append({"name": "p9-barrel", "mesh": m_p9_barrel})
    n_p9_st = len(gb.nodes); gb.nodes.append({"name": "p9-static", "children": [n_p9_fr, n_p9_br]})
    n_p9_sl = len(gb.nodes); gb.nodes.append({"name": "p9-slide", "mesh": m_p9_slide, "translation": [round(float(x), 6) for x in props["p9_slide_pivot"]]})
    n_p9_mg = len(gb.nodes); gb.nodes.append({"name": "p9-magazine", "mesh": m_p9_mag, "translation": [round(float(x), 6) for x in props["p9_mag_pivot"]]})
    n_p9_tr = add_arm_group("p9-trigger-arm", p9_right_prims)
    n_p9_sp = add_arm_group("p9-support-arm", p9_left_prims, pivot=p9_l_grip, role="support")
    n_p9_mz = len(gb.nodes); gb.nodes.append({"name": "p9-muzzle", "translation": [round(float(x), 6) for x in props["p9_muzzle"]]})
    n_p9_root = len(gb.nodes)
    gb.nodes.append({"name": "p9-aaa-root", "children": [n_p9_st, n_p9_sl, n_p9_mg, n_p9_tr, n_p9_sp, n_p9_mz]})

    # Mat 6: Glowing Amber Relay Transponder Core (full PBR texture bindings for a1dbv AT-02 gate compliance)
    gb.materials.append(
        {
            "name": "RelayBeaconAmberCore",
            "pbrMetallicRoughness": {
                "baseColorFactor": [1.0, 0.68, 0.20, 1.0],
                "baseColorTexture": {"index": t_anod_alb},
                "metallicRoughnessTexture": {"index": t_anod_orm},
                "metallicFactor": 0.15,
                "roughnessFactor": 0.28,
            },
            "normalTexture": {"index": t_anod_nrm, "scale": 0.25},
            "occlusionTexture": {"index": t_anod_orm, "strength": 0.45},
            "emissiveFactor": [1.0, 0.58, 0.12],
        }
    )
    m_bc_fde = gb.add_primitive_mesh("BeaconFdeMesh", *props["beacon_fde"], 1)
    m_bc_drk = gb.add_primitive_mesh("BeaconDarkMesh", *props["beacon_dark"], 2)
    m_bc_stl = gb.add_primitive_mesh("BeaconSteelMesh", *props["beacon_steel"], 5)
    m_bc_amb = gb.add_primitive_mesh("BeaconAmberMesh", *props["beacon_amber"], 6)
    n_bc_1 = len(gb.nodes); gb.nodes.append({"name": "beacon-fde", "mesh": m_bc_fde})
    n_bc_2 = len(gb.nodes); gb.nodes.append({"name": "beacon-dark", "mesh": m_bc_drk})
    n_bc_3 = len(gb.nodes); gb.nodes.append({"name": "beacon-steel", "mesh": m_bc_stl})
    n_bc_4 = len(gb.nodes); gb.nodes.append({"name": "beacon-core", "mesh": m_bc_amb})
    n_beacon_root = len(gb.nodes)
    gb.nodes.append({"name": "relay-beacon-root", "children": [n_bc_1, n_bc_2, n_bc_3, n_bc_4]})

    total_tris = sum(int(gb.accessors[m["primitives"][0]["indices"]]["count"]) // 3 for m in gb.meshes)
    meta = gb.save(
        OUT_WP_DIR / "fp_rx24_rig.glb",
        [n_root, n_p9_root, n_beacon_root],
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
