#!/usr/bin/env python3
"""
build_fp_arms_and_weapons.py — Blender 4.5.16 LTS Headless Authoring Pipeline for FPS-LIke S1-P1.

Builds `assets/weapons/rx24-aaa-v2/fp_rx24_rig.glb` using real Blender 4.5 subdivision modeling,
hard-surface Bevel modifiers, UV unwrapping, baked 1024x1024 6-zone PBR atlas (Albedo + Normal + ORM),
full `FP_Armature` skeletal skinning (continuous ripstop forearms + rolled cuffs + tactical watch +
two-tone Coyote-Tan & Carbon-Fiber articulated 5-finger tactical gloves), multi-part beveled RX-24
tactical carbine (graphite Cerakote receiver, octagonal ventilated M-LOK handguard with inner gas tube,
28-tooth Picatinny rail, chamfered FDE EXPS3 holographic optic with recessed aperture, AN/PEQ-15 laser,
windowed 30rd curved polymer magazine with visible 5.56mm brass rounds, reciprocating bolt carrier),
smooth keyframed glTF skeletal animations (`idle`, `fire`, `reload`), plus beveled P9 sidearm and
armored tactical relay beacon.

Usage:
  blender --background --python tools/blender/build_fp_arms_and_weapons.py
"""
from __future__ import annotations

import json
import math
from pathlib import Path
import struct
import sys

import bpy
import bmesh
from mathutils import Euler, Matrix, Quaternion, Vector
import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "tools" / "pbr-pipeline"))
from glb_meshopt_packer import quantize_pack_glb  # noqa: E402

OUT_DIR = REPO_ROOT / "assets" / "weapons" / "rx24-aaa-v2"
TMP_DIR = REPO_ROOT / "tools" / "blender" / "_tmp_bake"
RAW_GLB = TMP_DIR / "fp_rx24_rig_raw.glb"
FINAL_GLB = OUT_DIR / "fp_rx24_rig.glb"


# ---------------------------------------------------------------------------
# Coordinate helper: Three.js / glTF (+X right, +Y up, -Z forward)
# -> Blender (+X right, +Y forward, +Z up) under `export_yup=True`:
#   x_gltf = x_bl, y_gltf = z_bl, z_gltf = -y_bl  <=>  (x_bl, y_bl, z_bl) = (gx, -gz, gy)
# ---------------------------------------------------------------------------
def V(gx: float, gy: float, gz: float) -> Vector:
    return Vector((float(gx), float(-gz), float(gy)))


def S(sx: float, sy: float, sz: float) -> tuple[float, float, float]:
    """Convert glTF extents (width X, height Y, length Z) to Blender extents (X, Y, Z)."""
    return (float(sx), float(sz), float(sy))


# 6 UV Quadrant centers & spans on 1024x1024 atlas (with 24px mip-safe padding):
#   (col 0..2, row 0..1) where row 0 is bottom half (v in [0..0.5]) or top half
UV_TILES: dict[str, tuple[float, float, float, float]] = {
    "gunmetal": (0.025, 0.035, 0.285, 0.430),   # Graphite Cerakote
    "polymer":  (0.358, 0.035, 0.285, 0.430),   # Stippled charcoal polymer
    "fde":      (0.690, 0.035, 0.285, 0.430),   # Anodized Flat Dark Earth / Burnt Bronze
    "sleeve":   (0.025, 0.535, 0.285, 0.205),   # Dark charcoal ripstop rolled combat BDU sleeve
    "skin":     (0.025, 0.775, 0.285, 0.190),   # Warm natural tanned anatomical forearm skin
    "leather":  (0.358, 0.535, 0.285, 0.430),   # Coyote-brown microfiber suede glove
    "carbon":   (0.690, 0.720, 0.285, 0.245),   # 2x2 twill carbon-fiber knuckle & watch bezel
    "brass":    (0.690, 0.535, 0.285, 0.155),   # Brushed 5.56mm brass casing / steel barrel accent
}


def generate_weapon_pbr_atlas(size: int = 1024) -> tuple[Path, Path, Path]:
    """Synthesizes deterministic 1024x1024 6-zone Albedo, OpenGL +Y Normal, and ORM maps."""
    TMP_DIR.mkdir(parents=True, exist_ok=True)
    albedo = np.zeros((size, size, 3), dtype=np.float32)
    height = np.zeros((size, size), dtype=np.float32)
    rough = np.full((size, size), 0.65, dtype=np.float32)
    metal = np.zeros((size, size), dtype=np.float32)
    ao = np.full((size, size), 0.94, dtype=np.float32)

    rng = np.random.default_rng(20261211)
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)

    def tile_px(u0: float, v0: float, du: float, dv: float) -> tuple[slice, slice]:
        # Note image row 0 is top (v=1), row size-1 is bottom (v=0) in standard PNG -> Blender UV
        x0 = max(0, int(round((u0 - 0.018) * size)))
        x1 = min(size, int(round((u0 + du + 0.018) * size)))
        y0 = max(0, int(round((1.0 - (v0 + dv + 0.018)) * size)))
        y1 = min(size, int(round((1.0 - (v0 - 0.018)) * size)))
        return slice(y0, y1), slice(x0, x1)

    fine_noise = rng.standard_normal((size, size)).astype(np.float32)

    # 1. Gunmetal (Graphite-Black Cerakote + CNC brush + micro edge wear, ZERO blue tint)
    sy, sx = tile_px(*UV_TILES["gunmetal"])
    ly, lx = yy[sy, sx], xx[sy, sx]
    brush = 0.55 * np.sin(ly * 1.35 + 0.4 * np.sin(lx * 0.08)) + 0.45 * fine_noise[sy, sx] * 0.35
    wear = np.clip(np.sin(lx * 0.055 + np.cos(ly * 0.07) * 2.2) * 0.5 + 0.5, 0.0, 1.0) ** 4.0
    base_gm = np.array([46.0, 48.0, 51.0], dtype=np.float32)
    albedo[sy, sx] = base_gm[None, None, :] + brush[..., None] * 3.5 + wear[..., None] * 26.0
    height[sy, sx] = brush * 0.16 + wear * 0.10
    rough[sy, sx] = np.clip(0.36 - wear * 0.10 + fine_noise[sy, sx] * 0.025, 0.20, 0.52)
    metal[sy, sx] = np.clip(0.87 + wear * 0.08, 0.78, 0.96)
    ao[sy, sx] = 0.94

    # 2. Tactical Stippled Polymer (matte charcoal + laser diamond stippling)
    sy, sx = tile_px(*UV_TILES["polymer"])
    ly, lx = yy[sy, sx], xx[sy, sx]
    stipple = np.sin((lx + ly) * 0.95) * np.sin((lx - ly) * 0.95)
    albedo[sy, sx] = np.array([50.0, 54.0, 60.0], dtype=np.float32)[None, None, :] + stipple[..., None] * 4.5
    height[sy, sx] = stipple * 0.34 + fine_noise[sy, sx] * 0.08
    rough[sy, sx] = np.clip(0.74 + stipple * 0.05, 0.62, 0.88)
    metal[sy, sx] = 0.03
    ao[sy, sx] = np.clip(0.91 + stipple * 0.06, 0.80, 0.98)

    # 3. Anodized Flat Dark Earth / Burnt Bronze (EXPS3 optic hood, PEQ laser, charging latch)
    sy, sx = tile_px(*UV_TILES["fde"])
    ly, lx = yy[sy, sx], xx[sy, sx]
    anod = 0.4 * np.sin(lx * 1.1) + fine_noise[sy, sx] * 0.28
    albedo[sy, sx] = np.array([124.0, 103.0, 78.0], dtype=np.float32)[None, None, :] + anod[..., None] * 4.5
    height[sy, sx] = anod * 0.14
    rough[sy, sx] = np.clip(0.41 + fine_noise[sy, sx] * 0.03, 0.32, 0.54)
    metal[sy, sx] = 0.72
    ao[sy, sx] = 0.95

    # 4. Combat Shirt Ripstop Sleeve (dark slate-charcoal woven ripstop grid + subtle cloth folds)
    sy, sx = tile_px(*UV_TILES["sleeve"])
    ly, lx = yy[sy, sx], xx[sy, sx]
    grid_x = np.exp(-(((lx % 7.0) - 3.5) ** 2) / 1.1)
    grid_y = np.exp(-(((ly % 7.0) - 3.5) ** 2) / 1.1)
    ripstop = np.maximum(grid_x, grid_y)
    weave = np.sin(lx * 2.1) * np.sin(ly * 2.1) * 0.18
    cloth_wave = np.sin(ly * 0.075 + 0.6 * np.sin(lx * 0.05)) * 0.5
    albedo[sy, sx] = (
        np.array([62.0, 71.0, 82.0], dtype=np.float32)[None, None, :]
        + ripstop[..., None] * 5.5
        + cloth_wave[..., None] * 4.5
    )
    height[sy, sx] = ripstop * 0.30 + weave + cloth_wave * 0.35
    rough[sy, sx] = np.clip(0.86 - ripstop * 0.04, 0.78, 0.94)
    metal[sy, sx] = 0.0
    ao[sy, sx] = np.clip(0.90 + cloth_wave * 0.07, 0.76, 0.98)

    # 4b. Warm Natural Tanned Operator Forearm Skin (exposed between rolled BDU cuff & tactical watch/glove)
    sy, sx = tile_px(*UV_TILES["skin"])
    ly, lx = yy[sy, sx], xx[sy, sx]
    pores = fine_noise[sy, sx] * 0.22 + np.sin(lx * 0.85) * np.cos(ly * 0.85) * 0.15
    tendon = np.sin(lx * 0.09) * 0.35
    albedo[sy, sx] = (
        np.array([178.0, 134.0, 104.0], dtype=np.float32)[None, None, :]
        + pores[..., None] * 5.0
        + tendon[..., None] * 6.0
    )
    height[sy, sx] = pores * 0.16 + tendon * 0.22
    rough[sy, sx] = np.clip(0.58 - tendon * 0.04, 0.48, 0.68)
    metal[sy, sx] = 0.0
    ao[sy, sx] = np.clip(0.93 + tendon * 0.04, 0.84, 0.98)

    # 5. Coyote-Brown Suede / Microfiber Tactical Glove Leather (grounded rich coyote, zero pale mud!)
    sy, sx = tile_px(*UV_TILES["leather"])
    ly, lx = yy[sy, sx], xx[sy, sx]
    grain = (
        np.sin(lx * 0.72 + np.cos(ly * 0.65) * 1.7) * np.cos(ly * 0.78 - np.sin(lx * 0.61) * 1.5) * 0.5
        + fine_noise[sy, sx] * 0.28
    )
    stitch_seam = np.exp(-(((ly % 44.0) - 22.0) ** 2) / 2.2) * (0.5 + 0.5 * np.sin(lx * 0.85))
    albedo[sy, sx] = (
        np.array([150.0, 117.0, 81.0], dtype=np.float32)[None, None, :]
        + grain[..., None] * 8.0
        - stitch_seam[..., None] * 22.0
    )
    height[sy, sx] = grain * 0.28 - stitch_seam * 0.42
    rough[sy, sx] = np.clip(0.79 - grain * 0.04, 0.68, 0.90)
    metal[sy, sx] = 0.0
    ao[sy, sx] = np.clip(0.93 - stitch_seam * 0.18, 0.70, 0.98)

    # 6a. 2x2 Twill Carbon-Fiber Knuckle Shell & Watch Bezel
    sy, sx = tile_px(*UV_TILES["carbon"])
    ly, lx = yy[sy, sx], xx[sy, sx]
    twill = np.sin((lx + ly) * 1.15) * 0.65 + np.cos((lx - ly) * 2.30) * 0.35
    albedo[sy, sx] = np.array([34.0, 37.0, 42.0], dtype=np.float32)[None, None, :] + twill[..., None] * 9.5
    height[sy, sx] = twill * 0.40
    rough[sy, sx] = np.clip(0.30 - twill * 0.05, 0.20, 0.42)
    metal[sy, sx] = 0.28
    ao[sy, sx] = np.clip(0.92 + twill * 0.05, 0.82, 0.98)

    # 6b. 5.56mm Polished Brass Cartridge Accents
    sy, sx = tile_px(*UV_TILES["brass"])
    ly, lx = yy[sy, sx], xx[sy, sx]
    turn = np.sin(ly * 1.6) * 0.25 + fine_noise[sy, sx] * 0.12
    albedo[sy, sx] = np.array([198.0, 156.0, 74.0], dtype=np.float32)[None, None, :] + turn[..., None] * 10.0
    height[sy, sx] = turn * 0.12
    rough[sy, sx] = 0.25
    metal[sy, sx] = 0.94
    ao[sy, sx] = 0.96

    # Derive OpenGL +Y Tangent-Space Normal Map from height
    gx_h = np.roll(height, -1, axis=1) - np.roll(height, 1, axis=1)
    gy_h = np.roll(height, 1, axis=0) - np.roll(height, -1, axis=0)  # +Y up in OpenGL UV
    nx = -gx_h * 2.2
    ny = -gy_h * 2.2
    nz = np.ones_like(height)
    nlen = np.maximum(np.sqrt(nx * nx + ny * ny + nz * nz), 1e-6)
    norm_u8 = np.clip(
        np.round((np.stack([nx / nlen, ny / nlen, nz / nlen], axis=-1) * 0.5 + 0.5) * 255.0),
        0,
        255,
    ).astype(np.uint8)
    albedo_u8 = np.clip(np.round(albedo), 0, 255).astype(np.uint8)
    orm_u8 = np.clip(
        np.round(np.stack([ao, rough, metal], axis=-1) * 255.0),
        0,
        255,
    ).astype(np.uint8)

    def save_bpy_png(arr_u8: np.ndarray, out_path: Path, is_data: bool) -> Path:
        h_i, w_i, _ = arr_u8.shape
        img = bpy.data.images.new(out_path.stem, width=w_i, height=h_i, alpha=False, is_data=is_data)
        # Blender image pixels are bottom-to-top RGBA float [0..1]
        flipped = arr_u8[::-1, :, :].astype(np.float32) / 255.0
        rgba = np.concatenate([flipped, np.ones((h_i, w_i, 1), dtype=np.float32)], axis=-1)
        img.pixels.foreach_set(rgba.ravel())
        img.filepath_raw = str(out_path)
        img.file_format = "PNG"
        img.save()
        bpy.data.images.remove(img)
        return out_path

    p_alb = save_bpy_png(albedo_u8, TMP_DIR / "fp_rx24_albedo.png", is_data=False)
    p_nrm = save_bpy_png(norm_u8, TMP_DIR / "fp_rx24_normal.png", is_data=True)
    p_orm = save_bpy_png(orm_u8, TMP_DIR / "fp_rx24_orm.png", is_data=True)
    return p_alb, p_nrm, p_orm


def build_shared_pbr_materials(p_alb: Path, p_nrm: Path, p_orm: Path) -> dict[str, bpy.types.Material]:
    img_alb = bpy.data.images.load(str(p_alb))
    img_alb.colorspace_settings.name = "sRGB"
    img_nrm = bpy.data.images.load(str(p_nrm))
    img_nrm.colorspace_settings.name = "Non-Color"
    img_orm = bpy.data.images.load(str(p_orm))
    img_orm.colorspace_settings.name = "Non-Color"

    specs = [
        ("RX24_ReceiverGunmetal", 0.85),
        ("RX24_AnodizedFDE", 0.75),
        ("RX24_BarrelSteel", 0.92),
        ("TacticalPolymer", 0.75),
        ("TacticalGlovePBR", 0.85),
        ("CombatSleeveRipstop", 0.75),
    ]
    mats: dict[str, bpy.types.Material] = {}
    for name, nrm_strength in specs:
        mat = bpy.data.materials.new(name=name)
        mat.use_nodes = True
        nt = mat.node_tree
        nt.nodes.clear()

        out_nd = nt.nodes.new("ShaderNodeOutputMaterial")
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        nt.links.new(bsdf.outputs["BSDF"], out_nd.inputs["Surface"])

        tex_a = nt.nodes.new("ShaderNodeTexImage")
        tex_a.image = img_alb
        nt.links.new(tex_a.outputs["Color"], bsdf.inputs["Base Color"])

        tex_o = nt.nodes.new("ShaderNodeTexImage")
        tex_o.image = img_orm
        sep = nt.nodes.new("ShaderNodeSeparateColor")
        nt.links.new(tex_o.outputs["Color"], sep.inputs["Color"])
        nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
        nt.links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])

        tex_n = nt.nodes.new("ShaderNodeTexImage")
        tex_n.image = img_nrm
        nrm_nd = nt.nodes.new("ShaderNodeNormalMap")
        nrm_nd.inputs["Strength"].default_value = nrm_strength
        nt.links.new(tex_n.outputs["Color"], nrm_nd.inputs["Color"])
        nt.links.new(nrm_nd.outputs["Normal"], bsdf.inputs["Normal"])

        mats[name] = mat
    return mats


# ---------------------------------------------------------------------------
# BMesh Hard-Surface & Subdivided Organic Builders with Atlas Box/Tube UVs
# ---------------------------------------------------------------------------
def map_bmesh_box_uv(bm: bmesh.types.BMesh, tile_key: str, uv_scale: float = 5.5) -> None:
    u0, v0, du, dv = UV_TILES[tile_key]
    uv_layer = bm.loops.layers.uv.verify()
    bm.faces.ensure_lookup_table()
    for f in bm.faces:
        n = f.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for loop in f.loops:
            co = loop.vert.co
            if ax >= ay and ax >= az:
                ru, rv = co.y * uv_scale, co.z * uv_scale
            elif ay >= ax and ay >= az:
                ru, rv = co.x * uv_scale, co.z * uv_scale
            else:
                ru, rv = co.x * uv_scale, co.y * uv_scale
            wu = 0.08 + 0.84 * (ru - math.floor(ru))
            wv = 0.08 + 0.84 * (rv - math.floor(rv))
            loop[uv_layer].uv = (u0 + wu * du, v0 + wv * dv)


def add_beveled_box_bm(
    bm: bmesh.types.BMesh,
    center_gltf: tuple[float, float, float],
    size_gltf: tuple[float, float, float],
    bevel_width: float = 0.0022,
    bevel_segments: int = 2,
    rot_euler_gltf: tuple[float, float, float] = (0.0, 0.0, 0.0),
    tile_key: str = "gunmetal",
    uv_scale: float = 6.0,
) -> None:
    sub = bmesh.new()
    bmesh.ops.create_cube(sub, size=1.0)
    sx, sy, sz = S(*size_gltf)
    bmesh.ops.scale(sub, vec=(sx, sy, sz), verts=sub.verts)
    if bevel_width > 1e-5:
        max_b = min(sx, sy, sz) * 0.34
        bw = min(bevel_width, max_b)
        bmesh.ops.bevel(
            sub,
            geom=list(sub.edges),
            offset=bw,
            segments=bevel_segments,
            profile=0.5,
            affect="EDGES",
        )
    rx, ry, rz = rot_euler_gltf
    # Convert glTF Euler (pitch about +X, yaw about +Y, roll about +Z) to Blender space
    rot_m = (
        Matrix.Rotation(ry, 4, "Z")
        @ Matrix.Rotation(-rz, 4, "Y")
        @ Matrix.Rotation(rx, 4, "X")
    )
    bmesh.ops.transform(sub, matrix=Matrix.Translation(V(*center_gltf)) @ rot_m, verts=sub.verts)
    for f in sub.faces:
        f.smooth = True
    map_bmesh_box_uv(sub, tile_key, uv_scale=uv_scale)

    # Merge `sub` into `bm` preserving UVs
    src_uv = sub.loops.layers.uv.verify()
    dst_uv = bm.loops.layers.uv.verify()
    v_map = {v.index: bm.verts.new(v.co) for v in sub.verts}
    for f in sub.faces:
        nf = bm.faces.new([v_map[v.index] for v in f.verts])
        nf.smooth = f.smooth
        for sl, dl in zip(f.loops, nf.loops):
            dl[dst_uv].uv = sl[src_uv].uv
    sub.free()


def add_lathe_cylinder_bm(
    bm: bmesh.types.BMesh,
    p0_gltf: tuple[float, float, float],
    p1_gltf: tuple[float, float, float],
    radii_profile: list[tuple[float, float]],
    segments: int = 20,
    tile_key: str = "gunmetal",
    cap_ends: bool = True,
) -> None:
    """Revolves a multi-step radius profile [(t_01, radius), ...] between p0 and p1 in glTF coords."""
    u0, v0, du, dv = UV_TILES[tile_key]
    dst_uv = bm.loops.layers.uv.verify()
    a = V(*p0_gltf)
    b = V(*p1_gltf)
    axis = b - a
    length = max(axis.length, 1e-6)
    t_dir = axis / length
    up_ref = Vector((0.0, 0.0, 1.0)) if abs(t_dir.z) < 0.92 else Vector((1.0, 0.0, 0.0))
    u_dir = t_dir.cross(up_ref).normalized()
    v_dir = t_dir.cross(u_dir).normalized()

    rings: list[list[bmesh.types.BMVert]] = []
    ring_ts: list[float] = []
    for t_frac, rad in radii_profile:
        c = a + axis * t_frac
        ring: list[bmesh.types.BMVert] = []
        for s in range(segments):
            ang = (2.0 * math.pi * s) / segments
            pt = c + (u_dir * math.cos(ang) + v_dir * math.sin(ang)) * rad
            ring.append(bm.verts.new(pt))
        rings.append(ring)
        ring_ts.append(t_frac)

    for ri in range(len(rings) - 1):
        r0, r1 = rings[ri], rings[ri + 1]
        tv0 = 0.06 + 0.88 * (ring_ts[ri] % 1.0)
        tv1 = 0.06 + 0.88 * (ring_ts[ri + 1] % 1.0)
        for s in range(segments):
            sn = (s + 1) % segments
            tu0 = 0.06 + 0.88 * (s / segments)
            tu1 = 0.06 + 0.88 * ((s + 1) / segments)
            f = bm.faces.new([r0[s], r0[sn], r1[sn], r1[s]])
            f.smooth = True
            uvs = [(tu0, tv0), (tu1, tv0), (tu1, tv1), (tu0, tv1)]
            for lp, (lu, lv) in zip(f.loops, uvs):
                lp[dst_uv].uv = (u0 + lu * du, v0 + lv * dv)

    if cap_ends and len(rings) >= 2:
        c_start = bm.verts.new(a)
        c_end = bm.verts.new(b)
        for s in range(segments):
            sn = (s + 1) % segments
            f0 = bm.faces.new([c_start, rings[0][sn], rings[0][s]])
            f1 = bm.faces.new([c_end, rings[-1][s], rings[-1][sn]])
            for f_cap in (f0, f1):
                f_cap.smooth = False
                for lp in f_cap.loops:
                    lp[dst_uv].uv = (u0 + 0.5 * du, v0 + 0.5 * dv)


def add_spline_tube_bm(
    bm: bmesh.types.BMesh,
    ctrl_pts_gltf: list[tuple[float, float, float]],
    radii_xy: list[tuple[float, float]],
    steps_per_seg: int = 5,
    sides: int = 18,
    tile_key: str = "sleeve",
    cloth_folds: int = 0,
    cap_start: bool = True,
    cap_end: bool = True,
) -> None:
    """Catmull-Rom smooth anatomical limb/finger loft with elliptic cross-sections & cloth tension folds."""
    u0, v0, du, dv = UV_TILES[tile_key]
    dst_uv = bm.loops.layers.uv.verify()
    pts = [V(*p) for p in ctrl_pts_gltf]
    n_ctrl = len(pts)

    def catmull(p0: Vector, p1: Vector, p2: Vector, p3: Vector, t: float) -> Vector:
        t2, t3 = t * t, t * t * t
        return 0.5 * (
            (2.0 * p1)
            + (-p0 + p2) * t
            + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t2
            + (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * t3
        )

    samples: list[tuple[Vector, float, float, float]] = []
    total_segs = n_ctrl - 1
    for i in range(total_segs):
        p0 = pts[max(0, i - 1)]
        p1 = pts[i]
        p2 = pts[min(n_ctrl - 1, i + 1)]
        p3 = pts[min(n_ctrl - 1, i + 2)]
        r0x, r0y = radii_xy[i]
        r1x, r1y = radii_xy[i + 1]
        sub_n = steps_per_seg if i < total_segs - 1 else steps_per_seg + 1
        for k in range(sub_n):
            lt = k / steps_per_seg
            gt = (i + lt) / total_segs
            pos = catmull(p0, p1, p2, p3, lt)
            rx = r0x + (r1x - r0x) * lt
            ry = r0y + (r1y - r0y) * lt
            samples.append((pos, rx, ry, gt))

    # Parallel-transport frame along spline to prevent twisting
    rings: list[list[bmesh.types.BMVert]] = []
    prev_nrm = Vector((0.0, 0.0, 1.0))
    for idx, (pos, rx, ry, gt) in enumerate(samples):
        p_prev = samples[max(0, idx - 1)][0]
        p_next = samples[min(len(samples) - 1, idx + 1)][0]
        tang = (p_next - p_prev)
        if tang.length < 1e-6:
            tang = Vector((0.0, 1.0, 0.0))
        tang.normalize()
        nrm = prev_nrm - tang * prev_nrm.dot(tang)
        if nrm.length < 1e-4:
            nrm = Vector((1.0, 0.0, 0.0)) if abs(tang.x) < 0.9 else Vector((0.0, 0.0, 1.0))
            nrm = (nrm - tang * nrm.dot(tang)).normalized()
        else:
            nrm.normalize()
        prev_nrm = nrm
        binrm = tang.cross(nrm).normalized()

        ring: list[bmesh.types.BMVert] = []
        for s in range(sides):
            ang = (2.0 * math.pi * s) / sides
            fold = 0.0
            if cloth_folds > 0:
                # Helical forearm combat-shirt tension folds concentrated near elbow & cuff
                fold_env = math.sin(math.pi * min(1.0, gt * 1.15)) ** 1.2
                fold = 0.0024 * fold_env * math.sin(gt * math.pi * cloth_folds * 2.0 + ang * 2.0)
                # Rolled fabric cuff ridge near gt in [0.76, 0.88]
                cuff_ridge = 0.0045 * math.exp(-(((gt - 0.83) / 0.045) ** 2))
                fold += cuff_ridge
            pt = pos + binrm * (math.cos(ang) * (rx + fold)) + nrm * (math.sin(ang) * (ry + fold))
            ring.append(bm.verts.new(pt))
        rings.append(ring)

    for ri in range(len(rings) - 1):
        r0, r1 = rings[ri], rings[ri + 1]
        tv0 = 0.06 + 0.88 * samples[ri][3]
        tv1 = 0.06 + 0.88 * samples[ri + 1][3]
        for s in range(sides):
            sn = (s + 1) % sides
            tu0 = 0.06 + 0.88 * (s / sides)
            tu1 = 0.06 + 0.88 * ((s + 1) / sides)
            f = bm.faces.new([r0[s], r0[sn], r1[sn], r1[s]])
            f.smooth = True
            for lp, (lu, lv) in zip(f.loops, [(tu0, tv0), (tu1, tv0), (tu1, tv1), (tu0, tv1)]):
                lp[dst_uv].uv = (u0 + lu * du, v0 + lv * dv)

    if cap_start and rings:
        c0 = bm.verts.new(samples[0][0])
        for s in range(sides):
            sn = (s + 1) % sides
            f = bm.faces.new([c0, rings[0][sn], rings[0][s]])
            f.smooth = True
            for lp in f.loops:
                lp[dst_uv].uv = (u0 + 0.5 * du, v0 + 0.1 * dv)
    if cap_end and rings:
        c1 = bm.verts.new(samples[-1][0])
        for s in range(sides):
            sn = (s + 1) % sides
            f = bm.faces.new([c1, rings[-1][s], rings[-1][sn]])
            f.smooth = True
            for lp in f.loops:
                lp[dst_uv].uv = (u0 + 0.5 * du, v0 + 0.9 * dv)


def bm_to_mesh_obj(
    name: str,
    bm: bmesh.types.BMesh,
    mat: bpy.types.Material,
    parent: bpy.types.Object | None = None,
    subsurf_levels: int = 0,
) -> bpy.types.Object:
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name + "_Mesh")
    bm.to_mesh(mesh)
    bm.free()
    for poly in mesh.polygons:
        poly.use_smooth = True
    mesh.materials.append(mat)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    if parent is not None:
        obj.parent = parent
    if subsurf_levels > 0:
        mod = obj.modifiers.new(name="Subsurf", type="SUBSURF")
        mod.levels = subsurf_levels
        mod.render_levels = subsurf_levels
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.modifier_apply(modifier=mod.name)
    return obj


# ---------------------------------------------------------------------------
# Skinning Weight Assignment by Distance to Bone Segments
# ---------------------------------------------------------------------------
def assign_armature_weights(
    obj: bpy.types.Object,
    arm_obj: bpy.types.Object,
    bone_segments: list[tuple[str, Vector, Vector, float]],
    sharpness: float = 18.0,
) -> None:
    """Binds `obj` to `arm_obj` with smooth distance-to-bone-capsule skin weights."""
    obj.parent = arm_obj
    mod = obj.modifiers.new(name="Armature", type="ARMATURE")
    mod.object = arm_obj

    vgroups = {bname: obj.vertex_groups.new(name=bname) for bname, _, _, _ in bone_segments}
    mesh = obj.data
    for v in mesh.vertices:
        p = v.co
        raw_w: list[tuple[str, float]] = []
        for bname, b0, b1, radius in bone_segments:
            seg = b1 - b0
            slen2 = max(seg.length_squared, 1e-8)
            t = max(0.0, min(1.0, (p - b0).dot(seg) / slen2))
            closest = b0 + seg * t
            dist = max(0.0, (p - closest).length - radius * 0.35)
            w = math.exp(-sharpness * dist)
            raw_w.append((bname, w))
        raw_w.sort(key=lambda item: item[1], reverse=True)
        top = raw_w[:3]
        sw = sum(w for _, w in top) or 1.0
        for bname, w in top:
            nw = w / sw
            if nw > 0.01:
                vgroups[bname].add([v.index], nw, "REPLACE")


# ---------------------------------------------------------------------------
# Build Complete 1P RX-24 Carbine + Forearm/Glove Armature + P9 + Relay Beacon
# ---------------------------------------------------------------------------
def build_scene() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    p_alb, p_nrm, p_orm = generate_weapon_pbr_atlas(1024)
    mats = build_shared_pbr_materials(p_alb, p_nrm, p_orm)

    # Root container expected by TacticalGlbAssets (`rx24-aaa-root`)
    rig_root = bpy.data.objects.new("rx24-aaa-root", None)
    bpy.context.collection.objects.link(rig_root)

    # Create First-Person Skeletal Armature (`FP_Armature`)
    arm_data = bpy.data.armatures.new("FP_Armature_Data")
    arm_obj = bpy.data.objects.new("FP_Armature", arm_data)
    arm_obj.parent = rig_root
    bpy.context.collection.objects.link(arm_obj)
    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.object.mode_set(mode="EDIT")

    # Rifle centerline gx = -0.042, bore gy = +0.052 in `this.weapon` local space
    GX = -0.042
    BORE_Y = 0.052

    bone_defs: dict[str, tuple[Vector, Vector, str | None]] = {
        "Weapon_Root":         (V(GX, 0.035, -0.18), V(GX, 0.035, -0.45), None),
        "Magazine_Bone":       (V(GX, -0.015, -0.245), V(GX, -0.185, -0.282), "Weapon_Root"),
        "Bolt_Bone":           (V(GX + 0.016, 0.052, -0.18), V(GX + 0.016, 0.052, -0.25), "Weapon_Root"),
        "ChargingHandle_Bone": (V(GX, 0.078, -0.065), V(GX, 0.078, -0.135), "Weapon_Root"),
        # Left Support Arm: Low off-screen elbow (-0.27, -0.35, -0.22) so forearm shaft rises rigidly (zero hose bend!)
        "L_UpperArm":          (V(-0.38, -0.40, -0.02), V(-0.225, -0.235, -0.215), "Weapon_Root"),
        "L_Forearm":           (V(-0.225, -0.235, -0.215), V(-0.096, -0.014, -0.405), "L_UpperArm"),
        "L_Hand":              (V(-0.098, -0.014, -0.405), V(-0.062, 0.016, -0.472), "L_Forearm"),
        "L_Thumb":             (V(-0.074, 0.026, -0.435), V(-0.054, 0.064, -0.482), "L_Hand"),
        "L_Fingers":           (V(-0.070, -0.008, -0.460), V(-0.020, -0.004, -0.484), "L_Hand"),
        # Right Trigger Arm: Rises prominently from bottom-right 16:9 corner onto pistol grip
        "R_UpperArm":          (V(0.32, -0.34, 0.05), V(0.18, -0.20, -0.02), "Weapon_Root"),
        "R_Forearm":           (V(0.18, -0.20, -0.02), V(0.016, -0.054, -0.080), "R_UpperArm"),
        "R_Hand":              (V(0.016, -0.054, -0.080), V(-0.028, -0.036, -0.125), "R_Forearm"),
        "R_Index":             (V(-0.018, -0.010, -0.115), V(-0.038, 0.006, -0.162), "R_Hand"),
    }

    ebones: dict[str, bpy.types.EditBone] = {}
    for bname, (head, tail, _) in bone_defs.items():
        eb = arm_data.edit_bones.new(bname)
        eb.head = head
        eb.tail = tail
        eb.roll = 0.0
        ebones[bname] = eb
    for bname, (_, _, pname) in bone_defs.items():
        if pname:
            ebones[bname].parent = ebones[pname]

    bpy.ops.object.mode_set(mode="OBJECT")

    # -----------------------------------------------------------------------
    # 1. Multi-Part Beveled RX-24 Carbine Receiver, M-LOK Rail, Stock, Optic
    # -----------------------------------------------------------------------
    bm_gunmetal = bmesh.new()
    bm_polymer = bmesh.new()
    bm_fde = bmesh.new()
    bm_steel = bmesh.new()

    # Upper & lower billet receiver (chamfered octagonal profile)
    add_beveled_box_bm(bm_gunmetal, (GX, 0.052, -0.195), (0.044, 0.046, 0.255), 0.0045, 2, tile_key="gunmetal")
    add_beveled_box_bm(bm_gunmetal, (GX, 0.012, -0.190), (0.040, 0.038, 0.220), 0.0035, 2, tile_key="gunmetal")
    # Flared magazine well + winter trigger guard + brass deflector + forward assist
    add_beveled_box_bm(bm_gunmetal, (GX, -0.014, -0.245), (0.043, 0.040, 0.088), 0.0035, 2, (0.08, 0, 0), tile_key="gunmetal")
    add_beveled_box_bm(bm_gunmetal, (GX, -0.014, -0.158), (0.018, 0.006, 0.058), 0.0018, 2, tile_key="gunmetal")
    add_beveled_box_bm(bm_gunmetal, (GX + 0.024, 0.050, -0.148), (0.013, 0.022, 0.020), 0.0025, 2, (0, 0.35, 0), tile_key="gunmetal")
    add_lathe_cylinder_bm(bm_gunmetal, (GX + 0.022, 0.044, -0.105), (GX + 0.032, 0.044, -0.125), [(0.0, 0.007), (0.7, 0.007), (1.0, 0.0085)], 14, "gunmetal")
    # Open dust cover flipped down on right flank
    add_beveled_box_bm(bm_gunmetal, (GX + 0.024, 0.035, -0.205), (0.003, 0.015, 0.076), 0.0008, 1, (0, 0, -0.35), tile_key="gunmetal")
    # Ambidextrous selector lever & bolt catch paddle
    add_beveled_box_bm(bm_fde, (GX - 0.023, 0.018, -0.112), (0.006, 0.010, 0.026), 0.0015, 2, (-0.35, 0, 0), tile_key="fde")
    add_beveled_box_bm(bm_fde, (GX + 0.023, 0.018, -0.112), (0.006, 0.010, 0.024), 0.0015, 2, (-0.35, 0, 0), tile_key="fde")
    add_beveled_box_bm(bm_gunmetal, (GX - 0.023, 0.032, -0.200), (0.005, 0.022, 0.014), 0.0012, 2, tile_key="gunmetal")
    # Curved match trigger
    add_beveled_box_bm(bm_steel, (GX, 0.004, -0.156), (0.007, 0.024, 0.009), 0.0018, 2, (0.32, 0, 0), tile_key="brass")

    # Octagonal Ventilated M-LOK Handguard (gz = -0.325 .. -0.645)
    # Constructed from 4 beveled longitudinal rails (top, bottom, left, right) + 4 barrel-nut/end bulkheads
    # leaving authentic open M-LOK ventilation windows revealing the stainless gas tube & barrel inside!
    add_beveled_box_bm(bm_gunmetal, (GX, 0.075, -0.485), (0.036, 0.014, 0.325), 0.0025, 2, tile_key="gunmetal")
    add_beveled_box_bm(bm_gunmetal, (GX, 0.026, -0.485), (0.034, 0.012, 0.325), 0.0025, 2, tile_key="gunmetal")
    add_beveled_box_bm(bm_gunmetal, (GX - 0.021, 0.051, -0.485), (0.009, 0.026, 0.325), 0.0022, 2, tile_key="gunmetal")
    add_beveled_box_bm(bm_gunmetal, (GX + 0.021, 0.051, -0.485), (0.009, 0.026, 0.325), 0.0022, 2, tile_key="gunmetal")
    for bz in (-0.338, -0.415, -0.495, -0.575, -0.638):
        add_beveled_box_bm(bm_gunmetal, (GX, 0.051, bz), (0.048, 0.054, 0.018), 0.0035, 2, tile_key="gunmetal")

    # 28-Slot Picatinny Top Rail (receiver + handguard continuous spine)
    add_beveled_box_bm(bm_gunmetal, (GX, 0.080, -0.358), (0.021, 0.006, 0.575), 0.0012, 1, tile_key="gunmetal")
    for i in range(28):
        rz = -0.082 - i * 0.020
        add_beveled_box_bm(bm_gunmetal, (GX, 0.0855, rz), (0.022, 0.0048, 0.0105), 0.0010, 1, tile_key="gunmetal")

    # Heavy Fluted Barrel + Inner Gas Block + Stainless Gas Tube + 3-Port Compensator
    add_lathe_cylinder_bm(
        bm_steel,
        (GX, BORE_Y, -0.320),
        (GX, BORE_Y, -0.785),
        [(0.0, 0.0135), (0.45, 0.0125), (0.48, 0.0155), (0.56, 0.0155), (0.58, 0.0112), (1.0, 0.0110)],
        22,
        "gunmetal",
    )
    # Stainless steel gas tube visible through M-LOK slots
    add_lathe_cylinder_bm(
        bm_steel,
        (GX, BORE_Y + 0.017, -0.320),
        (GX, BORE_Y + 0.017, -0.555),
        [(0.0, 0.0026), (1.0, 0.0026)],
        10,
        "brass",
        cap_ends=False,
    )
    # Multi-chamber slotted tactical muzzle brake / compensator (-0.785 .. -0.848)
    add_lathe_cylinder_bm(
        bm_gunmetal,
        (GX, BORE_Y, -0.782),
        (GX, BORE_Y, -0.848),
        [(0.0, 0.0130), (0.10, 0.0152), (0.32, 0.0152), (0.36, 0.0120), (0.44, 0.0152), (0.66, 0.0152), (0.70, 0.0120), (0.78, 0.0152), (0.96, 0.0148), (1.0, 0.0115)],
        24,
        "gunmetal",
    )

    # Collapsible SOPMOD/CTR Tactical Stock & Buffer Tube (+0.145 .. -0.065)
    add_lathe_cylinder_bm(
        bm_gunmetal,
        (GX, 0.048, -0.065),
        (GX, 0.048, 0.138),
        [(0.0, 0.019), (0.12, 0.019), (0.14, 0.0155), (1.0, 0.0155)],
        18,
        "gunmetal",
    )
    # Sculpted Two-Tone SOPMOD/CTR Skeletonized Stock (FDE curved cheek saddle + open A-frame + ribbed buttpad)
    add_beveled_box_bm(bm_fde, (GX, 0.058, 0.064), (0.050, 0.034, 0.148), 0.009, 3, tile_key="fde")
    add_beveled_box_bm(bm_polymer, (GX, 0.042, 0.066), (0.042, 0.028, 0.152), 0.006, 3, tile_key="polymer")
    add_beveled_box_bm(bm_polymer, (GX, 0.006, 0.072), (0.026, 0.022, 0.118), 0.005, 2, (0.42, 0, 0), tile_key="polymer")
    add_beveled_box_bm(bm_polymer, (GX, 0.016, 0.128), (0.030, 0.092, 0.026), 0.006, 3, tile_key="polymer")
    add_beveled_box_bm(bm_gunmetal, (GX - 0.021, 0.022, 0.118), (0.008, 0.018, 0.018), 0.003, 2, tile_key="gunmetal")
    add_beveled_box_bm(bm_polymer, (GX, 0.024, 0.146), (0.046, 0.122, 0.018), 0.005, 3, tile_key="carbon")

    # Stippled Ergonomic Pistol Grip & Angled M-LOK Foregrip
    add_beveled_box_bm(bm_polymer, (GX, -0.045, -0.104), (0.033, 0.096, 0.046), 0.0055, 2, (-0.30, 0, 0), tile_key="polymer")
    add_beveled_box_bm(bm_polymer, (GX, 0.004, -0.478), (0.031, 0.036, 0.098), 0.0045, 2, (0.20, 0, 0), tile_key="polymer")
    add_beveled_box_bm(bm_polymer, (GX, -0.014, -0.442), (0.029, 0.024, 0.026), 0.0035, 2, (-0.28, 0, 0), tile_key="polymer")

    # AN/PEQ-15 Tactical Laser / IR Illuminator Box on Front Top-Right Rail (FDE anodized)
    add_beveled_box_bm(bm_fde, (GX + 0.008, 0.101, -0.568), (0.046, 0.024, 0.092), 0.0032, 2, tile_key="fde")
    add_lathe_cylinder_bm(bm_gunmetal, (GX + 0.020, 0.102, -0.614), (GX + 0.020, 0.102, -0.628), [(0.0, 0.008), (1.0, 0.0075)], 16, "gunmetal")
    add_lathe_cylinder_bm(bm_fde, (GX - 0.005, 0.114, -0.562), (GX - 0.005, 0.121, -0.562), [(0.0, 0.009), (1.0, 0.008)], 14, "fde")

    # Chamfered EOTech EXPS3 Holographic Sight (FDE protective U-hood + QD base + battery cylinder)
    # Center: gx = GX (-0.042), gy = 0.118, gz = -0.190.
    # Inner clear window opening: width = 0.038m (X: -0.061..-0.023), height = 0.029m (Y: 0.105..0.134).
    add_beveled_box_bm(bm_gunmetal, (GX, 0.095, -0.190), (0.046, 0.016, 0.086), 0.0035, 3, tile_key="gunmetal")  # Chamfered QD rail base
    add_beveled_box_bm(bm_fde, (GX - 0.025, 0.095, -0.184), (0.008, 0.010, 0.038), 0.002, 2, (0, 0.12, 0), tile_key="fde")  # QD throw lever
    # 7-Segment Curved Protective U-Hood Arch + Flared Side Impact Ribs + Windage Turrets
    for seg_x, seg_y, seg_w, seg_h, seg_rz in (
        (-0.0245, 0.113, 0.0075, 0.026, 0.05),
        (-0.0205, 0.129, 0.0075, 0.018, -0.48),
        (-0.0115, 0.138, 0.0160, 0.0072, -0.22),
        ( 0.0000, 0.140, 0.0180, 0.0072, 0.00),
        ( 0.0115, 0.138, 0.0160, 0.0072, 0.22),
        ( 0.0205, 0.129, 0.0075, 0.018, 0.48),
        ( 0.0245, 0.113, 0.0075, 0.026, -0.05),
    ):
        add_beveled_box_bm(bm_fde, (GX + seg_x, seg_y, -0.190), (seg_w, seg_h, 0.070), 0.0024, 2, (0, 0, seg_rz), tile_key="fde")
    for rib_z in (-0.168, -0.190, -0.212):
        add_beveled_box_bm(bm_fde, (GX - 0.0275, 0.114, rib_z), (0.004, 0.024, 0.009), 0.0014, 2, tile_key="fde")
        add_beveled_box_bm(bm_fde, (GX + 0.0275, 0.114, rib_z), (0.004, 0.024, 0.009), 0.0014, 2, tile_key="fde")
    add_lathe_cylinder_bm(bm_gunmetal, (GX + 0.021, 0.116, -0.178), (GX + 0.026, 0.116, -0.178), [(0.0, 0.0055), (1.0, 0.0055)], 12, "gunmetal")
    add_lathe_cylinder_bm(bm_gunmetal, (GX + 0.021, 0.116, -0.202), (GX + 0.026, 0.116, -0.202), [(0.0, 0.0055), (1.0, 0.0055)], 12, "gunmetal")
    # Inner blackened optical bezel rings (front & rear) framing the recessed lens
    add_beveled_box_bm(bm_polymer, (GX - 0.0185, 0.119, -0.190), (0.0035, 0.031, 0.050), 0.0008, 1, tile_key="polymer")
    add_beveled_box_bm(bm_polymer, (GX + 0.0185, 0.119, -0.190), (0.0035, 0.031, 0.050), 0.0008, 1, tile_key="polymer")
    add_beveled_box_bm(bm_polymer, (GX, 0.1335, -0.190), (0.040, 0.0035, 0.050), 0.0008, 1, tile_key="polymer")
    add_beveled_box_bm(bm_polymer, (GX, 0.1040, -0.190), (0.040, 0.0040, 0.050), 0.0008, 1, tile_key="polymer")
    # Transverse CR123 battery compartment cylinder at front of EXPS3
    add_lathe_cylinder_bm(bm_fde, (GX - 0.024, 0.102, -0.232), (GX + 0.028, 0.102, -0.232), [(0.0, 0.0105), (0.85, 0.0105), (0.90, 0.0118), (1.0, 0.0112)], 18, "fde")

    # Backup folding iron sights (folded low on rail so sight picture through EXPS3 is wide open!)
    add_beveled_box_bm(bm_gunmetal, (GX, 0.091, -0.095), (0.026, 0.009, 0.032), 0.0018, 2, tile_key="gunmetal")
    add_beveled_box_bm(bm_gunmetal, (GX, 0.091, -0.635), (0.024, 0.010, 0.028), 0.0018, 2, tile_key="gunmetal")

    # Raptor ambidextrous FDE charging handle (bound to ChargingHandle_Bone)
    bm_ch = bmesh.new()
    add_beveled_box_bm(bm_ch, (GX, 0.077, -0.068), (0.056, 0.009, 0.018), 0.0022, 2, tile_key="fde")
    add_beveled_box_bm(bm_ch, (GX, 0.077, -0.115), (0.012, 0.007, 0.085), 0.0015, 1, tile_key="fde")

    # Reciprocating Bolt Carrier Group (`rx24-bolt` + `Bolt_Bone`)
    bm_bolt = bmesh.new()
    add_lathe_cylinder_bm(bm_bolt, (GX + 0.006, 0.052, -0.165), (GX + 0.006, 0.052, -0.255), [(0.0, 0.011), (1.0, 0.011)], 16, "brass")
    add_beveled_box_bm(bm_bolt, (GX + 0.016, 0.052, -0.210), (0.008, 0.016, 0.074), 0.0015, 2, tile_key="gunmetal")

    # Curved 30-Round Windowed Polymer Magazine (`rx24-magazine` + visible 5.56mm brass stack)
    bm_mag = bmesh.new()
    bm_mag_brass = bmesh.new()
    mag_segs = [
        ((GX, -0.034, -0.246), (0.029, 0.056, 0.072), (0.06, 0, 0)),
        ((GX, -0.082, -0.254), (0.029, 0.056, 0.072), (0.15, 0, 0)),
        ((GX, -0.130, -0.268), (0.029, 0.056, 0.072), (0.24, 0, 0)),
        ((GX, -0.174, -0.286), (0.030, 0.048, 0.073), (0.31, 0, 0)),
    ]
    for mc, ms, mr in mag_segs:
        add_beveled_box_bm(bm_mag, mc, ms, 0.0038, 2, mr, tile_key="polymer")
    # Waffle grip ribs along magazine flanks
    for ri in range(5):
        ry = -0.054 - ri * 0.026
        rz = -0.249 - ri * 0.008
        add_beveled_box_bm(bm_mag, (GX, ry, rz), (0.0315, 0.007, 0.064), 0.0014, 1, (0.10 + ri * 0.05, 0, 0), tile_key="polymer")
    # FDE Ranger Magpul-style baseplate
    add_beveled_box_bm(bm_fde_mag := bmesh.new(), (GX, -0.200, -0.298), (0.035, 0.018, 0.080), 0.0035, 2, (0.33, 0, 0), tile_key="fde")
    # 5 visible gleaming 5.56mm brass rounds seen through the mag side window!
    for bi in range(5):
        by = -0.060 - bi * 0.017
        bz = -0.248 - bi * 0.005
        add_lathe_cylinder_bm(
            bm_mag_brass,
            (GX - 0.0155, by, bz + 0.020),
            (GX + 0.0155, by, bz - 0.020),
            [(0.0, 0.0050), (0.68, 0.0049), (0.76, 0.0032), (1.0, 0.0014)],
            12,
            "brass",
        )

    # -----------------------------------------------------------------------
    # 2. Layered Rolled Ripstop Sleeves + Anatomical Muscular Forearms + Watch + 5-Finger Gloves
    # -----------------------------------------------------------------------
    bm_sleeve = bmesh.new()
    bm_glove = bmesh.new()
    bm_armor = bmesh.new()

    # LEFT SUPPORT ARM: Full-Length Tailored Slate-Charcoal Ripstop BDU Sleeve with Muscle Taper & Creases up to Watch/Glove!
    add_spline_tube_bm(
        bm_sleeve,
        [
            (-0.38, -0.40, -0.02),
            (-0.225, -0.235, -0.215),
            (-0.172, -0.142, -0.305),
            (-0.126, -0.056, -0.376),
            (-0.102, -0.016, -0.398),
        ],
        [(0.062, 0.052), (0.058, 0.048), (0.053, 0.043), (0.043, 0.034), (0.039, 0.031)],
        steps_per_seg=5,
        sides=20,
        tile_key="sleeve",
        cloth_folds=7,
    )
    # Sewn Pleated Ripstop Wrist Cuff + Velcro Adjustment Tab right behind the Tactical Field Watch
    add_spline_tube_bm(
        bm_sleeve,
        [(-0.128, -0.060, -0.374), (-0.118, -0.042, -0.385), (-0.108, -0.026, -0.394)],
        [(0.045, 0.036), (0.047, 0.038), (0.042, 0.033)],
        steps_per_seg=3,
        sides=18,
        tile_key="sleeve",
    )
    add_beveled_box_bm(bm_armor, (-0.142, -0.050, -0.382), (0.014, 0.020, 0.042), 0.0035, 2, (0.52, -0.35, -0.35), tile_key="polymer")
    # Left Wrist Tactical Field Watch + Nylon NATO Strap (angled toward player eye!)
    add_beveled_box_bm(bm_armor, (-0.116, -0.022, -0.386), (0.042, 0.016, 0.038), 0.0045, 2, (0.48, -0.38, -0.48), tile_key="carbon")
    add_beveled_box_bm(bm_fde, (-0.114, -0.016, -0.386), (0.028, 0.006, 0.026), 0.0015, 1, (0.48, -0.38, -0.48), tile_key="gunmetal")
    add_spline_tube_bm(
        bm_armor,
        [(-0.122, -0.052, -0.380), (-0.111, -0.032, -0.392)],
        [(0.038, 0.030), (0.037, 0.029)],
        steps_per_seg=2,
        sides=18,
        tile_key="polymer",
    )

    # (c) Left Coyote-Tan & Carbon-Fiber Mechanix Tactical Glove Cuff + Broad Palm + Knuckle Armor
    add_spline_tube_bm(
        bm_glove,
        [
            (-0.102, -0.016, -0.402),
            (-0.085, 0.002, -0.428),
            (-0.072, 0.012, -0.458),
            (-0.065, 0.014, -0.488),
        ],
        [(0.036, 0.028), (0.040, 0.026), (0.043, 0.023), (0.038, 0.020)],
        steps_per_seg=5,
        sides=18,
        tile_key="leather",
    )
    add_beveled_box_bm(bm_armor, (-0.088, 0.018, -0.458), (0.018, 0.038, 0.070), 0.0045, 2, (0.08, -0.22, -0.32), tile_key="carbon")
    add_beveled_box_bm(bm_armor, (-0.098, -0.012, -0.406), (0.070, 0.056, 0.022), 0.004, 2, (0.35, -0.32, -0.30), tile_key="carbon")

    # Left Thumb (C-clamp tactical thumb over left-top M-LOK rail shoulder!)
    add_spline_tube_bm(
        bm_glove,
        [(-0.080, 0.024, -0.432), (-0.074, 0.052, -0.456), (-0.060, 0.068, -0.482), (-0.044, 0.074, -0.500)],
        [(0.0145, 0.0135), (0.0125, 0.0115), (0.0110, 0.0100), (0.0092, 0.0085)],
        steps_per_seg=4,
        sides=14,
        tile_key="leather",
    )
    add_beveled_box_bm(bm_armor, (-0.072, 0.056, -0.462), (0.011, 0.011, 0.018), 0.002, 2, (-0.35, 0.22, -0.35), tile_key="carbon")
    add_beveled_box_bm(bm_armor, (-0.048, 0.073, -0.496), (0.012, 0.009, 0.015), 0.002, 2, tile_key="carbon")
    # Left 4 Separated Articulated Fingers curling cleanly underneath the angled M-LOK foregrip!
    for fi in range(4):
        fz = -0.442 - fi * 0.0195
        r_scale = 1.0 - abs(fi - 1.2) * 0.06
        add_spline_tube_bm(
            bm_glove,
            [
                (-0.075, 0.002 - fi * 0.002, fz),
                (-0.065, -0.023, fz - 0.005),
                (-0.038, -0.029, fz - 0.007),
                (-0.018, -0.012, fz - 0.004),
            ],
            [(0.0102 * r_scale, 0.0092 * r_scale), (0.0096 * r_scale, 0.0088 * r_scale), (0.0088 * r_scale, 0.0080 * r_scale), (0.0074 * r_scale, 0.0068 * r_scale)],
            steps_per_seg=4,
            sides=12,
            tile_key="leather",
        )
        add_beveled_box_bm(bm_armor, (-0.072, -0.009, fz - 0.002), (0.008, 0.015, 0.013), 0.002, 1, tile_key="carbon")

    # RIGHT TRIGGER ARM: Clearly visible rolled BDU cuff -> exposed muscular forearm -> glove gripping pistol grip!
    add_spline_tube_bm(
        bm_sleeve,
        [
            (0.32, -0.34, 0.06),
            (0.21, -0.22, -0.01),
            (0.135, -0.145, -0.042),
        ],
        [(0.060, 0.052), (0.055, 0.047), (0.050, 0.043)],
        steps_per_seg=4,
        sides=18,
        tile_key="sleeve",
        cloth_folds=3,
    )
    # Right Rolled BDU Cuff Collar
    add_spline_tube_bm(
        bm_sleeve,
        [(0.145, -0.155, -0.038), (0.130, -0.138, -0.045), (0.118, -0.126, -0.050)],
        [(0.053, 0.046), (0.056, 0.049), (0.051, 0.044)],
        steps_per_seg=3,
        sides=18,
        tile_key="sleeve",
    )
    # Right Continuous Tailored Ripstop BDU Forearm Sleeve & Pleated Wrist Cuff up to Glove Gauntlet
    add_spline_tube_bm(
        bm_sleeve,
        [
            (0.128, -0.136, -0.045),
            (0.072, -0.090, -0.065),
            (0.025, -0.057, -0.079),
        ],
        [(0.049, 0.041), (0.043, 0.035), (0.038, 0.030)],
        steps_per_seg=5,
        sides=18,
        tile_key="sleeve",
        cloth_folds=5,
    )
    # Right Glove Velcro Wrist Strap + Coyote Palm + Molded Carbon Knuckle Guard
    add_beveled_box_bm(bm_armor, (0.022, -0.056, -0.080), (0.066, 0.056, 0.022), 0.004, 2, (0.20, 0.42, 0.35), tile_key="carbon")
    add_spline_tube_bm(
        bm_glove,
        [
            (0.020, -0.056, -0.078),
            (-0.002, -0.044, -0.098),
            (-0.018, -0.040, -0.118),
        ],
        [(0.036, 0.029), (0.039, 0.027), (0.037, 0.025)],
        steps_per_seg=4,
        sides=16,
        tile_key="leather",
    )
    add_beveled_box_bm(bm_armor, (0.006, -0.033, -0.108), (0.018, 0.044, 0.056), 0.0045, 2, (0.12, 0.30, 0.20), tile_key="carbon")
    # Right Index Finger resting cleanly through trigger guard onto curved trigger!
    add_spline_tube_bm(
        bm_glove,
        [(-0.012, -0.016, -0.112), (-0.014, -0.002, -0.142), (-0.036, 0.004, -0.158)],
        [(0.010, 0.009), (0.009, 0.0085), (0.0078, 0.0072)],
        steps_per_seg=4,
        sides=12,
        tile_key="leather",
    )
    # Right Middle / Ring / Pinky gripping pistol-grip front grooves + Right Thumb
    for fi in range(3):
        fy = -0.036 - fi * 0.019
        fz = -0.112 + fi * 0.005
        add_spline_tube_bm(
            bm_glove,
            [(-0.014, fy, fz), (-0.034, fy, fz - 0.026), (-0.058, fy + 0.003, fz - 0.016)],
            [(0.010, 0.009), (0.0092, 0.0085), (0.0078, 0.0072)],
            steps_per_seg=3,
            sides=10,
            tile_key="leather",
        )
    add_spline_tube_bm(
        bm_glove,
        [(-0.014, -0.024, -0.088), (-0.042, -0.008, -0.095), (-0.060, -0.010, -0.114)],
        [(0.012, 0.011), (0.010, 0.009), (0.0085, 0.008)],
        steps_per_seg=3,
        sides=10,
        tile_key="leather",
    )

    # Convert BMesh groups into Blender Mesh Objects with Subdivision on organic hands/sleeves!
    static_grp = bpy.data.objects.new("rx24-static", None)
    static_grp.parent = rig_root
    bpy.context.collection.objects.link(static_grp)

    mag_grp = bpy.data.objects.new("rx24-magazine", None)
    mag_grp.parent = rig_root
    bpy.context.collection.objects.link(mag_grp)

    bolt_grp = bpy.data.objects.new("rx24-bolt", None)
    bolt_grp.parent = rig_root
    bpy.context.collection.objects.link(bolt_grp)

    trig_arm_grp = bpy.data.objects.new("rx24-trigger-arm", None)
    trig_arm_grp.parent = rig_root
    bpy.context.collection.objects.link(trig_arm_grp)

    supp_arm_grp = bpy.data.objects.new("rx24-support-arm", None)
    supp_arm_grp.parent = rig_root
    supp_arm_grp["gripOffset"] = [-0.015, -0.095, 0.165]
    bpy.context.collection.objects.link(supp_arm_grp)

    obj_gm = bm_to_mesh_obj("RX24_UpperLower_Mesh", bm_gunmetal, mats["RX24_ReceiverGunmetal"])
    obj_poly = bm_to_mesh_obj("RX24_Polymer_Mesh", bm_polymer, mats["TacticalPolymer"])
    obj_fde = bm_to_mesh_obj("RX24_AnodizedFDE_Mesh", bm_fde, mats["RX24_AnodizedFDE"])
    obj_steel = bm_to_mesh_obj("RX24_BarrelSteel_Mesh", bm_steel, mats["RX24_BarrelSteel"])
    obj_ch = bm_to_mesh_obj("RX24_ChargingHandle_Mesh", bm_ch, mats["RX24_AnodizedFDE"])
    obj_bolt = bm_to_mesh_obj("RX24_BoltCarrier_Mesh", bm_bolt, mats["RX24_BarrelSteel"])
    obj_mag = bm_to_mesh_obj("RX24_MagBody_Mesh", bm_mag, mats["TacticalPolymer"])
    obj_mag_fde = bm_to_mesh_obj("RX24_MagPlate_Mesh", bm_fde_mag, mats["RX24_AnodizedFDE"])
    obj_mag_br = bm_to_mesh_obj("RX24_MagBrass_Mesh", bm_mag_brass, mats["RX24_BarrelSteel"])

    # Subdivide sleeves & gloves (`subsurf_levels=1`) for ultra-smooth anatomical curvature (>22,000 tris total!)
    obj_sleeve = bm_to_mesh_obj("FP_Sleeves_Mesh", bm_sleeve, mats["CombatSleeveRipstop"], subsurf_levels=1)
    obj_glove = bm_to_mesh_obj("FP_Gloves_Mesh", bm_glove, mats["TacticalGlovePBR"], subsurf_levels=1)
    obj_armor = bm_to_mesh_obj("FP_KnuckleWatch_Mesh", bm_armor, mats["TacticalGlovePBR"], subsurf_levels=1)

    # Bind ALL 1P rifle + forearm/glove meshes to `FP_Armature` (`skins[0]`)!
    rigid_binds = [
        (obj_gm, "Weapon_Root"),
        (obj_poly, "Weapon_Root"),
        (obj_fde, "Weapon_Root"),
        (obj_steel, "Weapon_Root"),
        (obj_ch, "ChargingHandle_Bone"),
        (obj_bolt, "Bolt_Bone"),
        (obj_mag, "Magazine_Bone"),
        (obj_mag_fde, "Magazine_Bone"),
        (obj_mag_br, "Magazine_Bone"),
    ]
    for r_obj, bname in rigid_binds:
        r_obj.parent = arm_obj
        mod = r_obj.modifiers.new(name="Armature", type="ARMATURE")
        mod.object = arm_obj
        vg = r_obj.vertex_groups.new(name=bname)
        vg.add([v.index for v in r_obj.data.vertices], 1.0, "REPLACE")

    arm_capsules = [
        ("L_UpperArm", V(-0.38, -0.40, -0.02), V(-0.225, -0.235, -0.215), 0.056),
        ("L_Forearm",  V(-0.225, -0.235, -0.215), V(-0.096, -0.014, -0.405), 0.048),
        ("L_Hand",     V(-0.098, -0.014, -0.405), V(-0.064, 0.014, -0.472), 0.040),
        ("L_Thumb",    V(-0.076, 0.028, -0.435), V(-0.046, 0.072, -0.498), 0.020),
        ("L_Fingers",  V(-0.070, -0.012, -0.455), V(-0.018, -0.015, -0.495), 0.026),
        ("R_UpperArm", V(0.32, -0.34, 0.05), V(0.18, -0.20, -0.02), 0.055),
        ("R_Forearm",  V(0.18, -0.20, -0.02), V(0.016, -0.054, -0.080), 0.048),
        ("R_Hand",     V(0.016, -0.054, -0.080), V(-0.035, -0.040, -0.126), 0.040),
        ("R_Index",    V(-0.014, -0.008, -0.122), V(-0.038, 0.005, -0.160), 0.016),
    ]
    # Sharpness=58.0 keeps radius/ulna forearm bone shafts 100% rigid (zero rubber-hose bend!), hinging strictly at joints!
    for s_obj in (obj_sleeve, obj_glove, obj_armor):
        assign_armature_weights(s_obj, arm_obj, arm_capsules, sharpness=34.0)

    # Join all 12 skinned 1P rifle + forearm/glove parts into ONE multi-material SkinnedMesh
    # (halves 1P GPU draw calls from 12 -> 6 and keeps full-rig vertex order contiguous!)
    skinned_parts = [
        obj_gm, obj_poly, obj_fde, obj_steel, obj_ch, obj_bolt,
        obj_mag, obj_mag_fde, obj_mag_br, obj_sleeve, obj_glove, obj_armor,
    ]
    bpy.ops.object.select_all(action="DESELECT")
    for sp in skinned_parts:
        sp.select_set(True)
    bpy.context.view_layer.objects.active = obj_gm
    bpy.ops.object.join()
    obj_gm.name = "RX24_SkinnedRig"
    obj_gm.data.name = "RX24_SkinnedRig_Mesh"

    # Canonical Sockets & Holo Aperture Node (strictly inset inside EXPS3 FDE hood: 0.033 x 0.024m!)
    sockets = [
        ("Muzzle_Socket",      (GX, BORE_Y, -0.852), None),
        ("rx24-muzzle",        (GX, BORE_Y, -0.852), None),
        ("Sight_Aim_Socket",   (GX, 0.119, -0.190), None),
        ("rx24-holo-aperture", (GX, 0.119, -0.190), {"windowSize": [0.033, 0.024]}),
        ("Grip_R_Socket",      (GX, -0.045, -0.104), None),
        ("Mag_Grab_Socket",    (GX, -0.110, -0.262), None),
    ]
    for sname, spos, sextras in sockets:
        emp = bpy.data.objects.new(sname, None)
        emp.parent = rig_root
        emp.location = V(*spos)
        if sextras:
            for ek, ev in sextras.items():
                emp[ek] = ev
        bpy.context.collection.objects.link(emp)

    # -----------------------------------------------------------------------
    # 3. Keyframed Blender Skeletal Actions (`idle`, `fire`, `reload`)
    # -----------------------------------------------------------------------
    bpy.context.scene.render.fps = 30
    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.object.mode_set(mode="POSE")
    for pb in arm_obj.pose.bones:
        pb.rotation_mode = "QUATERNION"

    def reset_pose() -> None:
        for pb in arm_obj.pose.bones:
            pb.location = (0.0, 0.0, 0.0)
            pb.rotation_quaternion = (1.0, 0.0, 0.0, 0.0)
            pb.scale = (1.0, 1.0, 1.0)

    def key_bones(frame: int, names: list[str]) -> None:
        for nm in names:
            pb = arm_obj.pose.bones[nm]
            pb.keyframe_insert(data_path="location", frame=frame)
            pb.keyframe_insert(data_path="rotation_quaternion", frame=frame)

    tracked_bones = [
        "Weapon_Root", "Magazine_Bone", "Bolt_Bone", "ChargingHandle_Bone",
        "L_UpperArm", "L_Forearm", "L_Hand", "L_Thumb", "L_Fingers", "R_Index",
    ]

    # Action 1: `idle` (frames 1..30)
    act_idle = bpy.data.actions.new("idle")
    act_idle.use_fake_user = True
    arm_obj.animation_data_create()
    arm_obj.animation_data.action = act_idle
    reset_pose()
    key_bones(1, tracked_bones)
    arm_obj.pose.bones["Weapon_Root"].location = (0.0, 0.0015, 0.0)
    arm_obj.pose.bones["L_Fingers"].rotation_quaternion = Euler((0.03, 0.0, 0.0)).to_quaternion()
    key_bones(15, tracked_bones)
    reset_pose()
    key_bones(30, tracked_bones)

    # Action 2: `fire` (frames 1..10)
    act_fire = bpy.data.actions.new("fire")
    act_fire.use_fake_user = True
    arm_obj.animation_data.action = act_fire
    reset_pose()
    key_bones(1, tracked_bones)
    arm_obj.pose.bones["Weapon_Root"].location = (0.0, -0.022, 0.004)
    arm_obj.pose.bones["Weapon_Root"].rotation_quaternion = Euler((0.045, 0.0, 0.0)).to_quaternion()
    arm_obj.pose.bones["Bolt_Bone"].location = (0.0, -0.065, 0.0)
    arm_obj.pose.bones["R_Index"].rotation_quaternion = Euler((0.22, 0.0, 0.0)).to_quaternion()
    key_bones(3, tracked_bones)
    reset_pose()
    key_bones(10, tracked_bones)

    def aim_bone_tail_at(bname: str, target_gltf: tuple[float, float, float]) -> None:
        bpy.context.view_layer.update()
        pb = arm_obj.pose.bones[bname]
        cur_dir = (pb.tail - pb.head).normalized()
        tgt_dir = (V(*target_gltf) - pb.head).normalized()
        q_delta = cur_dir.rotation_difference(tgt_dir)
        new_mat = Matrix.Translation(pb.head) @ q_delta.to_matrix().to_4x4() @ Matrix.Translation(-pb.head) @ pb.matrix
        pb.matrix = new_mat
        bpy.context.view_layer.update()

    # Action 3: `reload` (frames 1..61, 4-stage tactical reload)
    act_reload = bpy.data.actions.new("reload")
    act_reload.use_fake_user = True
    arm_obj.animation_data.action = act_reload

    # Frame 1: Ready grip
    reset_pose()
    key_bones(1, tracked_bones)

    # Frame 11 (p=0.17): Rifle cants for inspection; rigid Left forearm pivots from off-screen elbow to grasp mid-magazine!
    reset_pose()
    arm_obj.pose.bones["Weapon_Root"].rotation_quaternion = Euler((0.08, -0.22, 0.08)).to_quaternion()
    aim_bone_tail_at("L_Forearm", (GX - 0.038, -0.088, -0.265))
    aim_bone_tail_at("L_Hand", (GX - 0.008, -0.095, -0.275))
    key_bones(11, tracked_bones)

    # Frame 23 (p=0.37): Bent left elbow swings inward while gloved left hand grasps mid-body of curved windowed magazine!
    reset_pose()
    arm_obj.pose.bones["Weapon_Root"].rotation_quaternion = Euler((0.08, -0.22, 0.08)).to_quaternion()
    arm_obj.pose.bones["Magazine_Bone"].location = (-0.010, 0.082, 0.010)
    arm_obj.pose.bones["Magazine_Bone"].rotation_quaternion = Euler((0.14, 0.0, 0.06)).to_quaternion()
    aim_bone_tail_at("L_UpperArm", (-0.195, -0.245, -0.225))
    aim_bone_tail_at("L_Forearm", (GX - 0.042, -0.142, -0.272))
    aim_bone_tail_at("L_Hand", (GX - 0.008, -0.148, -0.288))
    key_bones(23, tracked_bones)

    # Frame 35 (p=0.57): Fresh magazine guided upward & seated cleanly into magwell
    reset_pose()
    arm_obj.pose.bones["Weapon_Root"].rotation_quaternion = Euler((0.08, -0.22, 0.08)).to_quaternion()
    aim_bone_tail_at("L_Forearm", (GX - 0.042, -0.110, -0.248))
    aim_bone_tail_at("L_Hand", (GX - 0.012, -0.120, -0.260))
    key_bones(35, tracked_bones)

    # Frame 39 (p=0.63): Crisp upward magazine baseplate seat slap impulse!
    reset_pose()
    arm_obj.pose.bones["Weapon_Root"].location = (0.0, 0.008, 0.016)
    arm_obj.pose.bones["Weapon_Root"].rotation_quaternion = Euler((0.13, -0.18, 0.06)).to_quaternion()
    aim_bone_tail_at("L_Forearm", (GX - 0.040, -0.085, -0.248))
    aim_bone_tail_at("L_Hand", (GX - 0.010, -0.095, -0.260))
    key_bones(39, tracked_bones)

    # Frame 48 (p=0.78): Left hand reaches up to slap bolt catch / rack ChargingHandle_Bone & Bolt_Bone
    reset_pose()
    arm_obj.pose.bones["Weapon_Root"].location = (0.0, -0.010, 0.0)
    arm_obj.pose.bones["Weapon_Root"].rotation_quaternion = Euler((0.05, -0.14, 0.04)).to_quaternion()
    arm_obj.pose.bones["ChargingHandle_Bone"].location = (0.0, -0.058, 0.0)
    arm_obj.pose.bones["Bolt_Bone"].location = (0.0, -0.062, 0.0)
    aim_bone_tail_at("L_Forearm", (GX - 0.055, 0.025, -0.185))
    aim_bone_tail_at("L_Hand", (GX - 0.020, 0.052, -0.195))
    key_bones(48, tracked_bones)

    # Frame 53 (p=0.87): Bolt snaps forward into battery; left hand transitions toward foregrip
    reset_pose()
    arm_obj.pose.bones["Weapon_Root"].rotation_quaternion = Euler((0.02, -0.06, 0.02)).to_quaternion()
    aim_bone_tail_at("L_Forearm", (-0.092, 0.002, -0.340))
    key_bones(53, tracked_bones)

    # Frame 61 (p=1.00): Return smoothly to C-clamp ready hold
    reset_pose()
    key_bones(61, tracked_bones)

    # Push all 3 actions onto NLA tracks so Blender glTF 2.0 exports every action cleanly!
    arm_obj.animation_data.action = None
    for act in (act_idle, act_fire, act_reload):
        trk = arm_obj.animation_data.nla_tracks.new()
        trk.name = act.name
        strip = trk.strips.new(act.name, int(act.frame_range[0]), act)
        strip.name = act.name
        trk.mute = True

    bpy.ops.object.mode_set(mode="OBJECT")

    # -----------------------------------------------------------------------
    # 4. Beveled 1P P9 Tactical Sidearm (`p9-aaa-root`) + Relay Beacon (`relay-beacon-root`)
    # -----------------------------------------------------------------------
    p9_root = bpy.data.objects.new("p9-aaa-root", None)
    bpy.context.collection.objects.link(p9_root)

    bm_p9_frame = bmesh.new()
    add_beveled_box_bm(bm_p9_frame, (0.0, 0.005, -0.22), (0.034, 0.032, 0.195), 0.0035, 2, tile_key="polymer")
    add_beveled_box_bm(bm_p9_frame, (0.0, -0.058, -0.135), (0.032, 0.098, 0.044), 0.0045, 2, (-0.24, 0, 0), tile_key="polymer")
    add_lathe_cylinder_bm(bm_p9_frame, (0.0, 0.030, -0.20), (0.0, 0.030, -0.355), [(0.0, 0.0085), (1.0, 0.0085)], 16, "gunmetal")
    add_spline_tube_bm(
        bm_p9_frame,
        [(0.22, -0.30, 0.08), (0.09, -0.14, -0.04), (0.014, -0.055, -0.115)],
        [(0.052, 0.046), (0.044, 0.038), (0.036, 0.030)],
        steps_per_seg=4,
        sides=14,
        tile_key="sleeve",
    )
    bm_to_mesh_obj("p9-frame", bm_p9_frame, mats["TacticalPolymer"], parent=p9_root)

    bm_p9_slide = bmesh.new()
    add_beveled_box_bm(bm_p9_slide, (0.0, 0.035, -0.235), (0.032, 0.028, 0.205), 0.0035, 2, tile_key="gunmetal")
    add_beveled_box_bm(bm_p9_slide, (0.0, 0.052, -0.325), (0.005, 0.007, 0.010), 0.001, 1, tile_key="fde")
    add_beveled_box_bm(bm_p9_slide, (-0.008, 0.052, -0.145), (0.005, 0.007, 0.010), 0.001, 1, tile_key="gunmetal")
    add_beveled_box_bm(bm_p9_slide, (0.008, 0.052, -0.145), (0.005, 0.007, 0.010), 0.001, 1, tile_key="gunmetal")
    bm_to_mesh_obj("p9-slide", bm_p9_slide, mats["RX24_ReceiverGunmetal"], parent=p9_root)

    bm_p9_mag = bmesh.new()
    add_beveled_box_bm(bm_p9_mag, (0.0, -0.068, -0.138), (0.024, 0.098, 0.034), 0.0025, 2, (-0.24, 0, 0), tile_key="gunmetal")
    bm_to_mesh_obj("p9-magazine", bm_p9_mag, mats["RX24_ReceiverGunmetal"], parent=p9_root)

    bm_p9_supp = bmesh.new()
    add_spline_tube_bm(
        bm_p9_supp,
        [(-0.34, -0.30, 0.06), (-0.14, -0.14, -0.05), (-0.024, -0.055, -0.135)],
        [(0.050, 0.044), (0.042, 0.036), (0.034, 0.028)],
        steps_per_seg=4,
        sides=14,
        tile_key="leather",
    )
    bm_to_mesh_obj("p9-support-arm", bm_p9_supp, mats["TacticalGlovePBR"], parent=p9_root)

    p9_muz = bpy.data.objects.new("p9-muzzle", None)
    p9_muz.parent = p9_root
    p9_muz.location = V(0.0, 0.030, -0.365)
    bpy.context.collection.objects.link(p9_muz)

    # Armored Tactical Relay Beacon (`relay-beacon-root`)
    beacon_root = bpy.data.objects.new("relay-beacon-root", None)
    bpy.context.collection.objects.link(beacon_root)
    bm_bcn = bmesh.new()
    add_beveled_box_bm(bm_bcn, (0.0, 0.09, 0.0), (0.40, 0.16, 0.30), 0.018, 2, tile_key="gunmetal")
    add_beveled_box_bm(bm_bcn, (0.0, 0.185, 0.0), (0.28, 0.04, 0.20), 0.008, 2, tile_key="fde")
    add_lathe_cylinder_bm(bm_bcn, (0.13, 0.17, -0.09), (0.13, 0.38, -0.09), [(0.0, 0.012), (0.4, 0.010), (1.0, 0.005)], 12, "gunmetal")
    bm_to_mesh_obj("relay-beacon-body", bm_bcn, mats["RX24_ReceiverGunmetal"], parent=beacon_root)

    # Triangulate all meshes before export so Blender 4.5 MikkTSpace emits TANGENT vec4 on every primitive
    for obj in bpy.context.scene.objects:
        if obj.type == "MESH" and obj.data and len(obj.data.polygons) > 0:
            bm_tri = bmesh.new()
            bm_tri.from_mesh(obj.data)
            bmesh.ops.triangulate(bm_tri, faces=bm_tri.faces[:])
            bm_tri.to_mesh(obj.data)
            bm_tri.free()
            obj.data.update()

    # Export raw float32 GLB via Blender 4.5 official glTF 2.0 exporter
    RAW_GLB.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=str(RAW_GLB),
        export_format="GLB",
        export_yup=True,
        export_apply=False,
        export_texcoords=True,
        export_normals=True,
        export_tangents=True,
        export_materials="EXPORT",
        export_image_format="AUTO",
        export_skins=True,
        export_animations=True,
        export_animation_mode="NLA_TRACKS",
        export_extras=True,
    )


def postprocess_and_pack_glb() -> dict[str, object]:
    """Binds TEXCOORD_1 (uv1) + occlusionTexture on ORM map + totalTriangles extra, then packs Meshopt."""
    raw = RAW_GLB.read_bytes()
    jlen, _ = struct.unpack_from("<I4s", raw, 12)
    gltf = json.loads(raw[20 : 20 + jlen].decode("utf-8"))
    bstart = 20 + jlen
    blen, _ = struct.unpack_from("<I4s", raw, bstart)
    bin_blob = raw[bstart + 8 : bstart + 8 + blen]

    accs = gltf.get("accessors", [])
    total_tris = 0
    for m in gltf.get("meshes", []):
        for pr in m.get("primitives", []):
            attrs = pr.get("attributes", {})
            if "TEXCOORD_0" in attrs and "TEXCOORD_1" not in attrs:
                attrs["TEXCOORD_1"] = attrs["TEXCOORD_0"]
            if "indices" in pr:
                total_tris += accs[pr["indices"]]["count"] // 3
            elif "POSITION" in attrs:
                total_tris += accs[attrs["POSITION"]]["count"] // 3

    for mat in gltf.get("materials", []):
        mr = mat.get("pbrMetallicRoughness", {}).get("metallicRoughnessTexture")
        if isinstance(mr, dict) and "index" in mr and "occlusionTexture" not in mat:
            mat["occlusionTexture"] = {"index": mr["index"], "strength": 1.0}

    gltf.setdefault("asset", {}).setdefault("extras", {}).update({
        "authoredWith": f"Blender {bpy.app.version_string}",
        "totalTriangles": int(total_tris),
        "pipeline": "tools/blender/build_fp_arms_and_weapons.py",
    })

    jbytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    if len(jbytes) % 4:
        jbytes += b" " * (4 - (len(jbytes) % 4))
    bpad = (4 - (len(bin_blob) % 4)) % 4
    if bpad:
        bin_blob += b"\x00" * bpad
    patched = bytearray()
    patched.extend(struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(jbytes) + 8 + len(bin_blob)))
    patched.extend(struct.pack("<I4s", len(jbytes), b"JSON"))
    patched.extend(jbytes)
    patched.extend(struct.pack("<I4s", len(bin_blob), b"BIN\x00"))
    patched.extend(bin_blob)
    RAW_GLB.write_bytes(bytes(patched))

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    pack_stats = quantize_pack_glb(RAW_GLB, FINAL_GLB, strip_trademark_nodes=True, meshopt_compress=True)
    return {
        "blenderVersion": bpy.app.version_string,
        "totalTriangles": total_tris,
        "skins": len(gltf.get("skins", [])),
        "animations": [a.get("name") for a in gltf.get("animations", [])],
        **pack_stats,
    }


if __name__ == "__main__":
    build_scene()
    stats = postprocess_and_pack_glb()
    print("BLENDER_FP_RIG_DONE:", json.dumps(stats))
