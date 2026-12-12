#!/usr/bin/env python3
"""
build_tactical_operator_blender.py — Blender 4.5.16 LTS 3P Tactical Operator Authoring Pipeline.

Builds `assets/characters/tactical-operator-v2/tactical_operator.glb` aligned directly to Three.js
character space (`+X` right, `+Y` up, `-Z` forward at `yaw = 0`):
  - 20-joint Mixamo-compatible `OperatorArmature` (`mixamorig:Hips` .. `mixamorig:RightFoot`)
  - `OperatorFriendly` (Slate-Navy CT team + cobalt-steel shoulder/helmet IFF patches)
  - `OperatorEnemy` (Olive-Taupe T team + desert-ochre shoulder/helmet IFF patches)
  - Crisp 3-segment beveled hard-surface Ops-Core FAST ballistic helmet (ARC rails, Wilcox NVG mount,
    Peltor ComTac headsets, glossy wrap-around ballistic goggles), Crye JPC 2.0 plate carrier (beveled
    SAPI plates, 3x 3D STANAG mag pouches, tactical radio + whip antenna, battle belt, drop-leg holster),
    tangent-aligned creased BDU cloth limbs (`Subsurf=1` ONLY on BDU cloth so armor stays razor-sharp!),
    3D hard-shell knee pads, flat-soled lugged combat boots at `y = 0.00m`, and multi-part held 3P carbine!
  - 4 keyframed glTF skeletal animations (`ready_idle`, `walk`, `crouch_idle`, `death`) + isotropic
    16-bit `KHR_mesh_quantization` & `EXT_meshopt_compression`.

Usage:
  blender --background --python tools/blender/build_tactical_operator_blender.py
"""
from __future__ import annotations

import json
import math
from pathlib import Path
import struct
import sys

import bpy
import bmesh
from mathutils import Euler, Matrix, Vector
import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "tools" / "pbr-pipeline"))
from glb_meshopt_packer import quantize_pack_glb  # noqa: E402

OUT_DIR = REPO_ROOT / "assets" / "characters" / "tactical-operator-v2"
TMP_DIR = REPO_ROOT / "tools" / "blender" / "_tmp_op_bake"
RAW_GLB = TMP_DIR / "tactical_operator_raw.glb"
FINAL_GLB = OUT_DIR / "tactical_operator.glb"


def V(gx: float, gy: float, gf: float) -> Vector:
    """
    Convert character authoring coordinates (`+gx` = character RIGHT, `+gy` = UP, `+gf` = character FORWARD)
    to Blender world coordinates (`+X` right, `+Y` forward -> exports to `-Z` in Three.js glTF Y-up, `+Z` up -> `+Y` in glTF!).
    Verify Blender -> glTF (`export_yup=True`):
      glTF_x = bx = +gx
      glTF_y = bz = +gy
      glTF_z = -by = -gf  (so `gf > 0` points strictly along `-Z` in Three.js, matching `camera` & `actor.yaw = 0`!)
    """
    return Vector((float(gx), float(gf), float(gy)))


def S(sx: float, sy: float, sf: float) -> tuple[float, float, float]:
    return (float(sx), float(sf), float(sy))


UV_TILES: dict[str, tuple[float, float, float, float]] = {
    "bdu_friendly": (0.025, 0.535, 0.285, 0.430),  # Slate-Navy ripstop BDU
    "bdu_enemy":    (0.358, 0.535, 0.285, 0.430),  # Olive-Taupe ripstop BDU
    "iff_friendly": (0.690, 0.770, 0.285, 0.195),  # Tactical Cobalt-Steel CT IFF trim
    "iff_enemy":    (0.690, 0.535, 0.285, 0.195),  # Tactical Ochre-Amber T IFF trim
    "carrier":      (0.025, 0.035, 0.285, 0.430),  # Coyote-Ranger Cordura 1000D plate carrier & helmet
    "boots_gear":   (0.358, 0.035, 0.285, 0.430),  # Matte charcoal leather boots / knee-pad shells / belt
    "visor_gun":    (0.690, 0.035, 0.285, 0.430),  # Glossy smoked-cobalt ballistic visor & graphite carbine
}


def generate_operator_pbr_atlas(size: int = 1024) -> tuple[Path, Path, Path]:
    TMP_DIR.mkdir(parents=True, exist_ok=True)
    albedo = np.zeros((size, size, 3), dtype=np.float32)
    height = np.zeros((size, size), dtype=np.float32)
    rough = np.full((size, size), 0.78, dtype=np.float32)
    metal = np.zeros((size, size), dtype=np.float32)
    ao = np.full((size, size), 0.92, dtype=np.float32)

    rng = np.random.default_rng(20261212)
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    noise = rng.standard_normal((size, size)).astype(np.float32)

    def tile_px(u0: float, v0: float, du: float, dv: float) -> tuple[slice, slice]:
        x0 = max(0, int(round((u0 - 0.016) * size)))
        x1 = min(size, int(round((u0 + du + 0.016) * size)))
        y0 = max(0, int(round((1.0 - (v0 + dv + 0.016)) * size)))
        y1 = min(size, int(round((1.0 - (v0 - 0.016)) * size)))
        return slice(y0, y1), slice(x0, x1)

    for key, base_rgb in (
        ("bdu_friendly", (68.0, 82.0, 96.0)),   # Grounded slate-navy tactical BDU (sRGB ~82, never dead black)
        ("bdu_enemy",    (92.0, 86.0, 72.0)),   # Grounded olive-taupe tactical BDU (sRGB ~85)
    ):
        sy, sx = tile_px(*UV_TILES[key])
        ly, lx = yy[sy, sx], xx[sy, sx]
        rip = np.maximum(
            np.exp(-(((lx % 6.0) - 3.0) ** 2) / 1.0),
            np.exp(-(((ly % 6.0) - 3.0) ** 2) / 1.0),
        )
        folds = np.sin(ly * 0.09 + 0.5 * np.sin(lx * 0.07)) * 0.5
        seam = np.exp(-(((lx % 64.0) - 32.0) ** 2) / 2.0)
        albedo[sy, sx] = np.array(base_rgb, dtype=np.float32)[None, None, :] + rip[..., None] * 6.5 + folds[..., None] * 8.0 - seam[..., None] * 13.0
        height[sy, sx] = rip * 0.28 + folds * 0.48 - seam * 0.36
        rough[sy, sx] = 0.85
        metal[sy, sx] = 0.0
        ao[sy, sx] = np.clip(0.91 + folds * 0.06 - seam * 0.14, 0.72, 0.98)

    for key, rgb in (("iff_friendly", (62.0, 134.0, 162.0)), ("iff_enemy", (178.0, 120.0, 58.0))):
        sy, sx = tile_px(*UV_TILES[key])
        ly, lx = yy[sy, sx], xx[sy, sx]
        wv = np.sin(lx * 1.4) * np.sin(ly * 1.4) * 0.25
        albedo[sy, sx] = np.array(rgb, dtype=np.float32)[None, None, :] + wv[..., None] * 8.0
        height[sy, sx] = wv * 0.22
        rough[sy, sx] = 0.70
        metal[sy, sx] = 0.05

    # Cordura 1000D Coyote-Ranger Plate Carrier & Ops-Core Helmet
    sy, sx = tile_px(*UV_TILES["carrier"])
    ly, lx = yy[sy, sx], xx[sy, sx]
    cordura = np.sin(lx * 1.7) * np.cos(ly * 1.7) * 0.3 + noise[sy, sx] * 0.22
    molle = np.exp(-(((ly % 26.0) - 13.0) ** 2) / 2.2)
    albedo[sy, sx] = np.array([128.0, 112.0, 86.0], dtype=np.float32)[None, None, :] + cordura[..., None] * 7.5 - molle[..., None] * 22.0
    height[sy, sx] = cordura * 0.30 - molle * 0.46
    rough[sy, sx] = 0.73
    metal[sy, sx] = 0.04
    ao[sy, sx] = np.clip(0.92 - molle * 0.20, 0.68, 0.98)

    # Matte Charcoal Boots, Hard-Shell Knee Pads, Battle Belt & Gloves
    sy, sx = tile_px(*UV_TILES["boots_gear"])
    ly, lx = yy[sy, sx], xx[sy, sx]
    grit = noise[sy, sx] * 0.25 + np.sin((lx + ly) * 0.8) * 0.18
    albedo[sy, sx] = np.array([48.0, 51.0, 55.0], dtype=np.float32)[None, None, :] + grit[..., None] * 5.0
    height[sy, sx] = grit * 0.25
    rough[sy, sx] = 0.58
    metal[sy, sx] = 0.15
    ao[sy, sx] = 0.90

    # Glossy Smoked-Cobalt Ballistic Visor & Graphite Carbine Steel
    sy, sx = tile_px(*UV_TILES["visor_gun"])
    ly, lx = yy[sy, sx], xx[sy, sx]
    br = np.sin(ly * 1.2) * 0.2 + noise[sy, sx] * 0.1
    albedo[sy, sx] = np.array([54.0, 64.0, 72.0], dtype=np.float32)[None, None, :] + br[..., None] * 6.0
    height[sy, sx] = br * 0.12
    rough[sy, sx] = 0.22
    metal[sy, sx] = 0.88
    ao[sy, sx] = 0.96

    gx_h = np.roll(height, -1, axis=1) - np.roll(height, 1, axis=1)
    gy_h = np.roll(height, 1, axis=0) - np.roll(height, -1, axis=0)
    nx, ny, nz = -gx_h * 2.1, -gy_h * 2.1, np.ones_like(height)
    nl = np.maximum(np.sqrt(nx * nx + ny * ny + nz * nz), 1e-6)
    norm_u8 = np.clip(np.round((np.stack([nx / nl, ny / nl, nz / nl], axis=-1) * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)
    albedo_u8 = np.clip(np.round(albedo), 0, 255).astype(np.uint8)
    orm_u8 = np.clip(np.round(np.stack([ao, rough, metal], axis=-1) * 255.0), 0, 255).astype(np.uint8)

    def save_png(arr: np.ndarray, p: Path, is_data: bool) -> Path:
        hi, wi, _ = arr.shape
        img = bpy.data.images.new(p.stem, width=wi, height=hi, alpha=False, is_data=is_data)
        fl = arr[::-1, :, :].astype(np.float32) / 255.0
        rgba = np.concatenate([fl, np.ones((hi, wi, 1), dtype=np.float32)], axis=-1)
        img.pixels.foreach_set(rgba.ravel())
        img.filepath_raw = str(p)
        img.file_format = "PNG"
        img.save()
        bpy.data.images.remove(img)
        return p

    return (
        save_png(albedo_u8, TMP_DIR / "op_albedo.png", False),
        save_png(norm_u8, TMP_DIR / "op_normal.png", True),
        save_png(orm_u8, TMP_DIR / "op_orm.png", True),
    )


def build_operator_materials(p_alb: Path, p_nrm: Path, p_orm: Path) -> dict[str, bpy.types.Material]:
    img_a = bpy.data.images.load(str(p_alb)); img_a.colorspace_settings.name = "sRGB"
    img_n = bpy.data.images.load(str(p_nrm)); img_n.colorspace_settings.name = "Non-Color"
    img_o = bpy.data.images.load(str(p_orm)); img_o.colorspace_settings.name = "Non-Color"

    mats: dict[str, bpy.types.Material] = {}
    for name in ("OperatorMatteBDU", "OperatorCarrierAndHelmet", "OperatorVisorAndWeapon"):
        m = bpy.data.materials.new(name=name)
        m.use_nodes = True
        nt = m.node_tree
        nt.nodes.clear()
        out_nd = nt.nodes.new("ShaderNodeOutputMaterial")
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        nt.links.new(bsdf.outputs["BSDF"], out_nd.inputs["Surface"])

        ta = nt.nodes.new("ShaderNodeTexImage"); ta.image = img_a
        nt.links.new(ta.outputs["Color"], bsdf.inputs["Base Color"])

        to = nt.nodes.new("ShaderNodeTexImage"); to.image = img_o
        sep = nt.nodes.new("ShaderNodeSeparateColor")
        nt.links.new(to.outputs["Color"], sep.inputs["Color"])
        nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
        nt.links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])

        tn = nt.nodes.new("ShaderNodeTexImage"); tn.image = img_n
        nm = nt.nodes.new("ShaderNodeNormalMap")
        nm.inputs["Strength"].default_value = 0.85
        nt.links.new(tn.outputs["Color"], nm.inputs["Color"])
        nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
        mats[name] = m
    return mats


def map_uv(bm: bmesh.types.BMesh, tile_key: str, scale: float = 3.2) -> None:
    u0, v0, du, dv = UV_TILES[tile_key]
    uv_l = bm.loops.layers.uv.verify()
    for f in bm.faces:
        n = f.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for lp in f.loops:
            co = lp.vert.co
            if ax >= ay and ax >= az:
                ru, rv = co.y * scale, co.z * scale
            elif ay >= ax and ay >= az:
                ru, rv = co.x * scale, co.z * scale
            else:
                ru, rv = co.x * scale, co.y * scale
            wu = 0.08 + 0.84 * (ru - math.floor(ru))
            wv = 0.08 + 0.84 * (rv - math.floor(rv))
            lp[uv_l].uv = (u0 + wu * du, v0 + wv * dv)


def add_tangent_garment_limb(
    bm: bmesh.types.BMesh,
    sections: list[tuple[tuple[float, float, float], float, float, float]],
    tile_key: str,
    sides: int = 14,
    crease_amp: float = 0.005,
) -> None:
    """
    Builds structured angular-creased tactical BDU garment geometry perpendicular to the true 3D limb
    tangent (eliminating horizontal-slice ribbon distortion on bent arms & knees!).
    """
    u0, v0, du, dv = UV_TILES[tile_key]
    dst_uv = bm.loops.layers.uv.verify()
    pts = [V(*c_g) for c_g, _, _, _ in sections]
    n_sec = len(sections)
    rings: list[list[bmesh.types.BMVert]] = []
    prev_nrm: Vector | None = None

    for idx, (_, rx, rf, twist) in enumerate(sections):
        pos = pts[idx]
        if idx == 0:
            tang = (pts[1] - pts[0]).normalized()
        elif idx == n_sec - 1:
            tang = (pts[-1] - pts[-2]).normalized()
        else:
            tang = (pts[idx + 1] - pts[idx - 1]).normalized()

        # Prefer character +X as binormal for vertical limbs, falling back smoothly on lateral shoulders
        ref = Vector((1.0, 0.0, 0.0)) if abs(tang.x) < 0.85 else Vector((0.0, 0.0, 1.0))
        if prev_nrm is None:
            binrm = (ref - tang * ref.dot(tang)).normalized()
            nrm = tang.cross(binrm).normalized()
        else:
            nrm = prev_nrm - tang * prev_nrm.dot(tang)
            if nrm.length < 1e-4:
                binrm = (ref - tang * ref.dot(tang)).normalized()
                nrm = tang.cross(binrm).normalized()
            else:
                nrm.normalize()
                binrm = nrm.cross(tang).normalized()
        prev_nrm = nrm

        t = idx / max(1, n_sec - 1)
        ring: list[bmesh.types.BMVert] = []
        for s in range(sides):
            ang = (2.0 * math.pi * s) / sides + twist
            ca, sa = math.cos(ang), math.sin(ang)
            # Tailored squarish super-ellipse + garment seam creases (never round pill tubes!)
            sx = math.copysign(abs(ca) ** 0.76, ca) * rx
            sf = math.copysign(abs(sa) ** 0.76, sa) * rf
            fold = crease_amp * math.sin(t * math.pi * 6.0 + s * 1.5) * math.sin(t * math.pi)
            pt = pos + binrm * (sx * (1.0 + fold)) + nrm * (sf * (1.0 + fold))
            ring.append(bm.verts.new(pt))
        rings.append(ring)

    for ri in range(len(rings) - 1):
        r0, r1 = rings[ri], rings[ri + 1]
        tv0 = 0.08 + 0.84 * (ri / max(1, len(rings) - 1))
        tv1 = 0.08 + 0.84 * ((ri + 1) / max(1, len(rings) - 1))
        for s in range(sides):
            sn = (s + 1) % sides
            tu0 = 0.08 + 0.84 * (s / sides)
            tu1 = 0.08 + 0.84 * ((s + 1) / sides)
            f = bm.faces.new([r0[s], r0[sn], r1[sn], r1[s]])
            f.smooth = True
            for lp, (lu, lv) in zip(f.loops, [(tu0, tv0), (tu1, tv0), (tu1, tv1), (tu0, tv1)]):
                lp[dst_uv].uv = (u0 + lu * du, v0 + lv * dv)

    for cap_i, rev in ((0, True), (-1, False)):
        cv = bm.verts.new(pts[cap_i])
        ring = rings[cap_i]
        for s in range(sides):
            sn = (s + 1) % sides
            verts = [cv, ring[sn], ring[s]] if rev else [cv, ring[s], ring[sn]]
            f = bm.faces.new(verts)
            f.smooth = True
            for lp in f.loops:
                lp[dst_uv].uv = (u0 + 0.5 * du, v0 + 0.5 * dv)


def add_bevel_box(
    bm: bmesh.types.BMesh,
    center_char: tuple[float, float, float],
    size_char: tuple[float, float, float],
    bevel: float,
    tile_key: str,
    rot_char: tuple[float, float, float] = (0.0, 0.0, 0.0),
    segs: int = 3,
) -> None:
    sub = bmesh.new()
    bmesh.ops.create_cube(sub, size=1.0)
    sx, sy, sz = S(*size_char)
    bmesh.ops.scale(sub, vec=(sx, sy, sz), verts=sub.verts)
    bw = min(bevel, min(sx, sy, sz) * 0.34)
    if bw > 1e-4:
        bmesh.ops.bevel(sub, geom=list(sub.edges), offset=bw, segments=segs, profile=0.5, affect="EDGES")
    rx, ry, rz = rot_char
    # Character (+X right, +Z_bl up, +Y_bl forward): rx pitches around +X, ry yaws around +Z_bl, rz rolls around +Y_bl
    rot_m = Matrix.Rotation(ry, 4, "Z") @ Matrix.Rotation(rz, 4, "Y") @ Matrix.Rotation(rx, 4, "X")
    bmesh.ops.transform(sub, matrix=Matrix.Translation(V(*center_char)) @ rot_m, verts=sub.verts)
    for f in sub.faces:
        f.smooth = True
    map_uv(sub, tile_key, scale=4.0)

    src_uv = sub.loops.layers.uv.verify()
    dst_uv = bm.loops.layers.uv.verify()
    vmap = {v.index: bm.verts.new(v.co) for v in sub.verts}
    for f in sub.faces:
        nf = bm.faces.new([vmap[v.index] for v in f.verts])
        nf.smooth = True
        for sl, dl in zip(f.loops, nf.loops):
            dl[dst_uv].uv = sl[src_uv].uv
    sub.free()


def add_lathe_part(
    bm: bmesh.types.BMesh,
    p0_char: tuple[float, float, float],
    p1_char: tuple[float, float, float],
    profile: list[tuple[float, float]],
    sides: int,
    tile_key: str,
) -> None:
    u0, v0, du, dv = UV_TILES[tile_key]
    dst_uv = bm.loops.layers.uv.verify()
    p0, p1 = V(*p0_char), V(*p1_char)
    axis = p1 - p0
    tang = axis.normalized()
    ref = Vector((0.0, 0.0, 1.0)) if abs(tang.z) < 0.9 else Vector((1.0, 0.0, 0.0))
    n1 = tang.cross(ref).normalized()
    n2 = tang.cross(n1).normalized()
    rings: list[list[bmesh.types.BMVert]] = []
    for t, r in profile:
        c = p0 + axis * t
        ring = [bm.verts.new(c + (n1 * math.cos(2 * math.pi * s / sides) + n2 * math.sin(2 * math.pi * s / sides)) * r) for s in range(sides)]
        rings.append(ring)
    for ri in range(len(rings) - 1):
        r0, r1 = rings[ri], rings[ri + 1]
        for s in range(sides):
            sn = (s + 1) % sides
            f = bm.faces.new([r0[s], r0[sn], r1[sn], r1[s]])
            f.smooth = True
            for lp in f.loops:
                lp[dst_uv].uv = (u0 + 0.5 * du, v0 + 0.5 * dv)


def build_operator_mesh(
    name: str,
    friendly: bool,
    mats: dict[str, bpy.types.Material],
    arm_obj: bpy.types.Object,
    bone_caps: list[tuple[str, Vector, Vector, float]],
) -> bpy.types.Object:
    bdu_key = "bdu_friendly" if friendly else "bdu_enemy"
    iff_key = "iff_friendly" if friendly else "iff_enemy"

    bm_bdu = bmesh.new()
    bm_gear = bmesh.new()
    bm_vis = bmesh.new()

    # 1 & 2. Single Continuous Combat Jacket Torso + Pelvis Skirt (y = 0.82 .. 1.48m, zero waist split/pinch!)
    add_tangent_garment_limb(bm_bdu, [
        ((0.0, 0.82, 0.00), 0.168, 0.122, 0.0),
        ((0.0, 0.90, 0.00), 0.166, 0.120, 0.0),
        ((0.0, 0.98, 0.00), 0.160, 0.117, 0.0),
        ((0.0, 1.08, 0.01), 0.168, 0.122, 0.0),
        ((0.0, 1.22, 0.01), 0.186, 0.132, 0.0),
        ((0.0, 1.38, 0.00), 0.208, 0.136, 0.0),
        ((0.0, 1.48, -0.01), 0.156, 0.104, 0.0),
    ], bdu_key, sides=16, crease_amp=0.0038)
    add_bevel_box(bm_gear, (0.0, 0.97, 0.00), (0.355, 0.066, 0.258), 0.010, "boots_gear")        # Battle belt
    add_bevel_box(bm_gear, (0.0, 0.97, 0.132), (0.068, 0.056, 0.022), 0.004, "visor_gun")        # Cobra belt buckle
    add_bevel_box(bm_gear, (-0.176, 0.95, -0.04), (0.056, 0.115, 0.098), 0.008, "carrier")       # Rear dump pouch
    add_bevel_box(bm_gear, (0.186, 0.77, 0.02), (0.054, 0.155, 0.106), 0.008, "boots_gear")      # Drop-leg Kydex holster
    add_bevel_box(bm_vis,  (0.192, 0.85, 0.00), (0.032, 0.055, 0.078), 0.005, "visor_gun")       # Holstered P9 grip
    add_bevel_box(bm_gear, (0.114, 0.77, 0.02), (0.148, 0.038, 0.196), 0.005, "boots_gear")      # Thigh retention strap

    add_tangent_garment_limb(bm_bdu, [
        ((0.0, 1.44, -0.01), 0.074, 0.072, 0.0),
        ((0.0, 1.55, 0.00), 0.064, 0.064, 0.0),
    ], "boots_gear", sides=12, crease_amp=0.0)  # Balaclava neck gaiter

    # Crisp Beveled Front & Rear SAPI Ballistic Armor Plates + Cummerbund + 3x 3D STANAG Magazine Pouches!
    add_bevel_box(bm_gear, (0.0, 1.255, 0.124), (0.280, 0.322, 0.048), 0.012, "carrier", (0.06, 0, 0))
    add_bevel_box(bm_gear, (0.0, 1.265, -0.124), (0.280, 0.332, 0.052), 0.012, "carrier", (-0.05, 0, 0))
    add_bevel_box(bm_gear, (0.0, 1.240, -0.168), (0.215, 0.265, 0.068), 0.012, "carrier")        # Rear hydration assault pack
    add_bevel_box(bm_gear, (-0.175, 1.185, 0.0), (0.044, 0.145, 0.238), 0.008, "carrier")
    add_bevel_box(bm_gear, (0.175, 1.185, 0.0), (0.044, 0.145, 0.238), 0.008, "carrier")
    for sgn in (-1.0, 1.0):
        add_bevel_box(bm_gear, (sgn * 0.110, 1.458, 0.01), (0.064, 0.040, 0.224), 0.008, "carrier")
    for mx in (-0.084, 0.0, 0.084):
        add_bevel_box(bm_gear, (mx, 1.168, 0.160), (0.072, 0.140, 0.042), 0.007, "carrier", (0.05, 0, 0))
        add_bevel_box(bm_vis,  (mx, 1.246, 0.158), (0.058, 0.036, 0.026), 0.004, "visor_gun", (0.05, 0, 0))
    # Tactical PRC-152 Radio & Whip Antenna on Left Chest + Team IFF Admin Patch
    add_bevel_box(bm_gear, (-0.120, 1.335, 0.145), (0.054, 0.108, 0.038), 0.006, "boots_gear")
    add_lathe_part(bm_vis, (-0.134, 1.385, 0.145), (-0.142, 1.635, 0.125), [(0.0, 0.0045), (1.0, 0.0022)], 8, "visor_gun")
    add_bevel_box(bm_bdu, (0.0, 1.345, 0.152), (0.130, 0.054, 0.012), 0.003, iff_key, (0.06, 0, 0))

    # 3. Balaclava Head + Crisp Hard-Surface Ops-Core FAST Ballistic Helmet + Peltor ComTac + Ballistic Goggles
    add_tangent_garment_limb(bm_bdu, [
        ((0.0, 1.54, 0.00), 0.068, 0.074, 0.0),
        ((0.0, 1.62, 0.01), 0.086, 0.096, 0.0),
        ((0.0, 1.70, 0.00), 0.082, 0.092, 0.0),
        ((0.0, 1.74, -0.01), 0.048, 0.056, 0.0),
    ], "boots_gear", sides=16, crease_amp=0.0)
    # Multi-tier beveled FAST High-Cut Ballistic Helmet Shell (kept crisp hard-surface, zero Subsurf melting!)
    add_tangent_garment_limb(bm_gear, [
        ((0.0, 1.640, -0.010), 0.108, 0.118, 0.0),
        ((0.0, 1.688, -0.005), 0.110, 0.122, 0.0),
        ((0.0, 1.732, -0.006), 0.092, 0.104, 0.0),
        ((0.0, 1.762, -0.008), 0.054, 0.064, 0.0),
        ((0.0, 1.774, -0.010), 0.018, 0.022, 0.0),
    ], "carrier", sides=22, crease_amp=0.0)
    add_bevel_box(bm_gear, (0.0, 1.702, 0.112), (0.050, 0.048, 0.024), 0.004, "boots_gear", (0.18, 0, 0))  # Wilcox NVG shroud
    add_bevel_box(bm_gear, (0.0, 1.690, -0.122), (0.072, 0.048, 0.028), 0.005, "boots_gear")               # Rear battery counterweight
    for sgn in (-1.0, 1.0):
        add_bevel_box(bm_gear, (sgn * 0.108, 1.672, 0.006), (0.018, 0.028, 0.132), 0.004, "boots_gear")    # ARC side rail
        add_bevel_box(bm_bdu,  (sgn * 0.106, 1.702, -0.024), (0.012, 0.034, 0.068), 0.002, iff_key)        # Helmet IFF velcro
        add_bevel_box(bm_gear, (sgn * 0.102, 1.612, -0.006), (0.036, 0.078, 0.070), 0.010, "boots_gear")   # Peltor ComTac ear-pro
    # Glossy Wrap-Around Panoramic Tactical Goggles (`OperatorVisorAndWeapon`)
    add_bevel_box(bm_vis,  (0.0, 1.634, 0.092), (0.162, 0.054, 0.056), 0.012, "visor_gun")
    add_bevel_box(bm_gear, (0.0, 1.663, 0.092), (0.170, 0.013, 0.062), 0.003, "boots_gear")
    add_bevel_box(bm_gear, (0.0, 1.605, 0.092), (0.168, 0.013, 0.060), 0.003, "boots_gear")

    # 4. Continuous Cargo BDU Legs tucked into Pelvis Skirt & Boot Cuffs + Hard-Shell Knee Pads (y = 0.00 .. 0.96m)
    for sgn in (-1.0, 1.0):
        lx = sgn * 0.102
        add_tangent_garment_limb(bm_bdu, [
            ((lx * 0.85, 0.96, 0.00), 0.094, 0.096, 0.0),
            ((lx, 0.84, 0.00), 0.088, 0.090, 0.0),
            ((lx, 0.68, 0.01), 0.082, 0.084, 0.03 * sgn),
            ((lx, 0.56, 0.01), 0.072, 0.076, 0.0),
            ((lx, 0.48, 0.01), 0.069, 0.073, 0.0),
            ((lx, 0.32, -0.01), 0.065, 0.069, 0.0),
            ((lx, 0.10, -0.01), 0.056, 0.060, 0.0),
        ], bdu_key, sides=14, crease_amp=0.0040)
        add_bevel_box(bm_bdu,  (lx + sgn * 0.076, 0.69, 0.01), (0.034, 0.168, 0.128), 0.006, bdu_key)      # Thigh cargo pocket
        add_bevel_box(bm_gear, (lx, 0.505, 0.076), (0.106, 0.126, 0.042), 0.011, "boots_gear", (-0.06, 0, 0))
        add_bevel_box(bm_gear, (lx, 0.505, 0.090), (0.082, 0.084, 0.026), 0.007, "carrier", (-0.06, 0, 0))
        # Crisp Laced Combat Boot planted strictly at y = 0.00m (sole bottom = 0.016 - 0.016 = 0.000m!)
        add_bevel_box(bm_gear, (lx, 0.102, -0.010), (0.098, 0.138, 0.116), 0.014, "boots_gear")
        add_bevel_box(bm_gear, (lx, 0.048, 0.038), (0.104, 0.068, 0.228), 0.015, "boots_gear")
        add_bevel_box(bm_gear, (lx, 0.016, 0.038), (0.110, 0.032, 0.242), 0.006, "boots_gear")

    # 5. Continuous Single-Tube Combat Ready Arms (Deltoid -> Elbow -> Wrist, zero elbow split!) + IFF Brassards + Gloves
    # Right Arm (`+X`): Deltoid (0.165, 1.40, -0.01) -> Shoulder (0.21, 1.38, 0.02) -> Elbow (0.25, 1.17, 0.13) -> Wrist (0.062, 1.19, 0.258)
    add_tangent_garment_limb(bm_bdu, [
        ((0.165, 1.40, -0.01), 0.068, 0.068, 0.0),
        ((0.210, 1.36, 0.02), 0.062, 0.062, 0.05),
        ((0.238, 1.26, 0.08), 0.055, 0.055, 0.12),
        ((0.250, 1.17, 0.13), 0.051, 0.051, 0.16),
        ((0.160, 1.18, 0.20), 0.045, 0.045, 0.08),
        ((0.062, 1.19, 0.258), 0.039, 0.039, 0.0),
    ], bdu_key, sides=14, crease_amp=0.0032)
    add_bevel_box(bm_bdu, (0.248, 1.34, 0.02), (0.032, 0.118, 0.094), 0.007, iff_key, (0, 0, -0.18))
    add_bevel_box(bm_gear, (0.052, 1.19, 0.268), (0.064, 0.068, 0.078), 0.011, "carrier")

    # Left Arm (`-X`): Deltoid (-0.165, 1.40, -0.01) -> Shoulder (-0.21, 1.37, 0.03) -> Elbow (-0.23, 1.16, 0.16) -> Wrist (-0.015, 1.22, 0.435)
    add_tangent_garment_limb(bm_bdu, [
        ((-0.165, 1.40, -0.01), 0.068, 0.068, 0.0),
        ((-0.208, 1.36, 0.03), 0.062, 0.062, -0.05),
        ((-0.224, 1.26, 0.10), 0.055, 0.055, -0.12),
        ((-0.230, 1.16, 0.16), 0.051, 0.051, -0.16),
        ((-0.120, 1.19, 0.31), 0.045, 0.045, -0.08),
        ((-0.015, 1.22, 0.435), 0.039, 0.039, 0.0),
    ], bdu_key, sides=14, crease_amp=0.0032)
    add_bevel_box(bm_bdu, (-0.244, 1.34, 0.03), (0.032, 0.118, 0.094), 0.007, iff_key, (0, 0, 0.18))
    add_bevel_box(bm_gear, (-0.004, 1.22, 0.450), (0.066, 0.064, 0.082), 0.011, "carrier")

    # 6. Crisp Multi-Part Held 3P RX-24 Tactical Carbine (pointing strictly along `+gf` -> `-Z` in Three.js!)
    add_bevel_box(bm_vis,  (0.036, 1.245, 0.175), (0.042, 0.092, 0.165), 0.007, "boots_gear", (0, 0.08, 0))   # Stock
    add_bevel_box(bm_vis,  (0.020, 1.250, 0.330), (0.044, 0.066, 0.225), 0.007, "visor_gun",  (0, 0.08, 0))   # Receiver
    add_bevel_box(bm_vis,  (0.036, 1.185, 0.268), (0.030, 0.085, 0.042), 0.006, "boots_gear", (-0.28, 0.08, 0))  # Pistol grip
    add_bevel_box(bm_vis,  (0.002, 1.252, 0.525), (0.038, 0.048, 0.225), 0.006, "visor_gun",  (0, 0.08, 0))   # M-LOK Handguard
    add_lathe_part(bm_vis, (-0.006, 1.255, 0.630), (-0.020, 1.255, 0.800), [(0.0, 0.012), (0.82, 0.011), (0.86, 0.015), (1.0, 0.014)], 14, "visor_gun")
    add_bevel_box(bm_vis,  (0.018, 1.135, 0.352), (0.028, 0.152, 0.064), 0.006, "boots_gear", (-0.20, 0.08, 0))  # Curved 30rd Mag
    add_bevel_box(bm_gear, (0.020, 1.302, 0.330), (0.048, 0.044, 0.070), 0.007, "carrier",    (0, 0.08, 0))   # FDE EXPS3 Sight

    # Subdivide ONLY BDU cloth (`subsurf=1`) while keeping Hard-Surface Armor/Helmet/Boots/Carbine razor-sharp (`subsurf=0`)!
    objs: list[bpy.types.Object] = []
    for sub_nm, bm, mat_nm, sub_lv in (
        (f"{name}_BDU", bm_bdu, "OperatorMatteBDU", 1),
        (f"{name}_Gear", bm_gear, "OperatorCarrierAndHelmet", 0),
        (f"{name}_VisorGun", bm_vis, "OperatorVisorAndWeapon", 0),
    ):
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        mesh = bpy.data.meshes.new(sub_nm + "_Mesh")
        bm.to_mesh(mesh)
        bm.free()
        for poly in mesh.polygons:
            poly.use_smooth = True
        mesh.materials.append(mats[mat_nm])
        o = bpy.data.objects.new(sub_nm, mesh)
        bpy.context.collection.objects.link(o)
        if sub_lv > 0:
            mod = o.modifiers.new(name="Subsurf", type="SUBSURF")
            mod.levels = sub_lv
            mod.render_levels = sub_lv
            bpy.context.view_layer.objects.active = o
            bpy.ops.object.modifier_apply(modifier=mod.name)
        objs.append(o)

    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    joined = objs[0]
    joined.name = name
    joined.data.name = f"{name}_Mesh"

    # Bind to 20-joint Mixamo `OperatorArmature` with crisp joint-localized weights!
    joined.parent = arm_obj
    amod = joined.modifiers.new(name="Armature", type="ARMATURE")
    amod.object = arm_obj
    vgroups = {bn: joined.vertex_groups.new(name=bn) for bn, _, _, _ in bone_caps}
    for v in joined.data.vertices:
        p = v.co
        ws: list[tuple[str, float]] = []
        for bn, b0, b1, rad in bone_caps:
            seg = b1 - b0
            sl2 = max(seg.length_squared, 1e-8)
            t = max(0.0, min(1.0, (p - b0).dot(seg) / sl2))
            d = max(0.0, (p - (b0 + seg * t)).length - rad * 0.45)
            ws.append((bn, math.exp(-14.0 * d)))
        ws.sort(key=lambda it: it[1], reverse=True)
        top = ws[:4]
        sw = sum(w for _, w in top) or 1.0
        for bn, w in top:
            if w / sw > 0.01:
                vgroups[bn].add([v.index], w / sw, "REPLACE")
    return joined


def build_scene() -> int:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    p_alb, p_nrm, p_orm = generate_operator_pbr_atlas(1024)
    mats = build_operator_materials(p_alb, p_nrm, p_orm)

    arm_data = bpy.data.armatures.new("OperatorArmature_Data")
    arm_obj = bpy.data.objects.new("OperatorArmature", arm_data)
    bpy.context.collection.objects.link(arm_obj)
    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.object.mode_set(mode="EDIT")

    # Standard 20-joint Mixamo hierarchy (`mixamorig:Hips` at y=0.94m, character facing `+gf` -> `-Z` in Three.js)
    bones_spec: list[tuple[str, tuple[float, float, float], tuple[float, float, float], str | None, float]] = [
        ("mixamorig:Hips",          (0.0, 0.94, 0.00),    (0.0, 1.04, 0.00),    None, 0.14),
        ("mixamorig:Spine",         (0.0, 1.04, 0.00),    (0.0, 1.18, 0.00),    "mixamorig:Hips", 0.15),
        ("mixamorig:Spine1",        (0.0, 1.18, 0.00),    (0.0, 1.32, 0.00),    "mixamorig:Spine", 0.16),
        ("mixamorig:Spine2",        (0.0, 1.32, 0.00),    (0.0, 1.46, 0.00),    "mixamorig:Spine1", 0.17),
        ("mixamorig:Neck",          (0.0, 1.46, 0.00),    (0.0, 1.55, 0.00),    "mixamorig:Spine2", 0.07),
        ("mixamorig:Head",          (0.0, 1.55, 0.00),    (0.0, 1.77, 0.00),    "mixamorig:Neck", 0.13),
        ("mixamorig:LeftShoulder",  (-0.08, 1.42, 0.00),  (-0.20, 1.41, 0.00),  "mixamorig:Spine2", 0.07),
        ("mixamorig:LeftArm",       (-0.20, 1.41, 0.00),  (-0.23, 1.16, 0.16),  "mixamorig:LeftShoulder", 0.06),
        ("mixamorig:LeftForeArm",   (-0.23, 1.16, 0.16),  (-0.025, 1.22, 0.42), "mixamorig:LeftArm", 0.06),
        ("mixamorig:LeftHand",      (-0.025, 1.22, 0.42), (-0.004, 1.22, 0.50), "mixamorig:LeftForeArm", 0.07),
        ("mixamorig:RightShoulder", (0.08, 1.42, 0.00),   (0.20, 1.41, 0.00),   "mixamorig:Spine2", 0.07),
        ("mixamorig:RightArm",      (0.20, 1.41, 0.00),   (0.25, 1.17, 0.13),   "mixamorig:RightShoulder", 0.06),
        ("mixamorig:RightForeArm",  (0.25, 1.17, 0.13),   (0.06, 1.19, 0.26),   "mixamorig:RightArm", 0.12),
        ("mixamorig:RightHand",     (0.06, 1.19, 0.26),   (0.00, 1.25, 0.72),   "mixamorig:RightForeArm", 0.15),
        ("mixamorig:LeftUpLeg",     (-0.104, 0.90, 0.00), (-0.104, 0.50, 0.01), "mixamorig:Hips", 0.09),
        ("mixamorig:LeftLeg",       (-0.104, 0.50, 0.01), (-0.104, 0.10, -0.01),"mixamorig:LeftUpLeg", 0.08),
        ("mixamorig:LeftFoot",      (-0.104, 0.10, -0.01),(-0.104, 0.02, 0.15), "mixamorig:LeftLeg", 0.10),
        ("mixamorig:RightUpLeg",    (0.104, 0.90, 0.00),  (0.104, 0.50, 0.01),  "mixamorig:Hips", 0.09),
        ("mixamorig:RightLeg",      (0.104, 0.50, 0.01),  (0.104, 0.10, -0.01), "mixamorig:RightUpLeg", 0.08),
        ("mixamorig:RightFoot",     (0.104, 0.10, -0.01), (0.104, 0.02, 0.15),  "mixamorig:RightLeg", 0.10),
    ]

    ebones: dict[str, bpy.types.EditBone] = {}
    bone_caps: list[tuple[str, Vector, Vector, float]] = []
    for bn, h_g, t_g, pn, rad in bones_spec:
        eb = arm_data.edit_bones.new(bn)
        eb.head = V(*h_g)
        eb.tail = V(*t_g)
        eb.roll = 0.0
        ebones[bn] = eb
        bone_caps.append((bn, V(*h_g), V(*t_g), rad))
    for bn, _, _, pn, _ in bones_spec:
        if pn:
            ebones[bn].parent = ebones[pn]

    bpy.ops.object.mode_set(mode="OBJECT")

    op_fr = build_operator_mesh("OperatorFriendly", True, mats, arm_obj, bone_caps)
    op_en = build_operator_mesh("OperatorEnemy", False, mats, arm_obj, bone_caps)
    tris_per_op = sum(len(p.vertices) - 2 for p in op_fr.data.polygons)

    # Keyframe the 4 contract skeletal clips (`ready_idle`, `walk`, `crouch_idle`, `death`)
    bpy.context.scene.render.fps = 30
    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.object.mode_set(mode="POSE")
    for pb in arm_obj.pose.bones:
        pb.rotation_mode = "QUATERNION"

    def reset_p() -> None:
        for pb in arm_obj.pose.bones:
            pb.location = (0.0, 0.0, 0.0)
            pb.rotation_quaternion = (1.0, 0.0, 0.0, 0.0)

    def rot_world_x(bname: str, angle_rad: float) -> None:
        bpy.context.view_layer.update()
        pb = arm_obj.pose.bones[bname]
        q_w = Matrix.Rotation(angle_rad, 4, "X")
        pb.matrix = Matrix.Translation(pb.head) @ q_w @ Matrix.Translation(-pb.head) @ pb.matrix
        bpy.context.view_layer.update()

    def key_all(fr: int) -> None:
        for bn in ("mixamorig:Hips", "mixamorig:Spine1", "mixamorig:LeftUpLeg", "mixamorig:LeftLeg", "mixamorig:RightUpLeg", "mixamorig:RightLeg"):
            pb = arm_obj.pose.bones[bn]
            pb.keyframe_insert("location", frame=fr)
            pb.keyframe_insert("rotation_quaternion", frame=fr)

    arm_obj.animation_data_create()
    actions = []

    act_idle = bpy.data.actions.new("ready_idle"); act_idle.use_fake_user = True
    arm_obj.animation_data.action = act_idle
    reset_p(); key_all(1)
    rot_world_x("mixamorig:Spine1", -0.025); key_all(15)
    reset_p(); key_all(30)
    actions.append(act_idle)

    act_walk = bpy.data.actions.new("walk"); act_walk.use_fake_user = True
    arm_obj.animation_data.action = act_walk
    reset_p(); rot_world_x("mixamorig:LeftUpLeg", 0.35); rot_world_x("mixamorig:RightUpLeg", -0.35); key_all(1)
    reset_p(); rot_world_x("mixamorig:LeftUpLeg", -0.35); rot_world_x("mixamorig:RightUpLeg", 0.35); key_all(15)
    reset_p(); rot_world_x("mixamorig:LeftUpLeg", 0.35); rot_world_x("mixamorig:RightUpLeg", -0.35); key_all(30)
    actions.append(act_walk)

    act_crouch = bpy.data.actions.new("crouch_idle"); act_crouch.use_fake_user = True
    arm_obj.animation_data.action = act_crouch
    reset_p(); arm_obj.pose.bones["mixamorig:Hips"].location = (0, -0.28, 0)
    rot_world_x("mixamorig:LeftUpLeg", 0.78); rot_world_x("mixamorig:LeftLeg", -1.30)
    rot_world_x("mixamorig:RightUpLeg", 0.78); rot_world_x("mixamorig:RightLeg", -1.30)
    key_all(1); key_all(20)
    actions.append(act_crouch)

    act_death = bpy.data.actions.new("death"); act_death.use_fake_user = True
    arm_obj.animation_data.action = act_death
    reset_p(); key_all(1)
    arm_obj.pose.bones["mixamorig:Hips"].location = (0, -0.68, 0)
    rot_world_x("mixamorig:LeftUpLeg", 0.95); rot_world_x("mixamorig:LeftLeg", -1.50)
    rot_world_x("mixamorig:RightUpLeg", 0.85); rot_world_x("mixamorig:RightLeg", -1.40)
    rot_world_x("mixamorig:Spine1", -0.65)
    key_all(22); key_all(30)
    actions.append(act_death)

    arm_obj.animation_data.action = None
    for act in actions:
        trk = arm_obj.animation_data.nla_tracks.new()
        trk.name = act.name
        st = trk.strips.new(act.name, int(act.frame_range[0]), act)
        st.name = act.name
        trk.mute = True

    bpy.ops.object.mode_set(mode="OBJECT")
    return tris_per_op


def duplicate_uv0_to_uv1_and_pack(raw_glb: Path, out_glb: Path, tris_per_op: int) -> dict:
    data = raw_glb.read_bytes()
    jlen = struct.unpack_from("<I", data, 12)[0]
    gltf = json.loads(data[20 : 20 + jlen].decode("utf-8"))
    b_off = 20 + jlen
    b_len = struct.unpack_from("<I", data, b_off)[0]
    bin_chunk = data[b_off + 8 : b_off + 8 + b_len]

    for m in gltf.get("meshes", []):
        for pr in m.get("primitives", []):
            attrs = pr.get("attributes", {})
            if "TEXCOORD_0" in attrs and "TEXCOORD_1" not in attrs:
                attrs["TEXCOORD_1"] = attrs["TEXCOORD_0"]

    gltf.setdefault("asset", {})["extras"] = {
        "authoringTool": f"Blender {bpy.app.version_string} Headless Hard-Surface + Creased BDU Operator Pipeline",
        "trianglesPerOperator": int(tris_per_op),
        "FacingAxisThreeJs": "-Z",
    }

    jb = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    while len(jb) % 4 != 0:
        jb += b" "
    bb = bytearray(bin_chunk)
    while len(bb) % 4 != 0:
        bb += b"\x00"
    total = 12 + 8 + len(jb) + 8 + len(bb)
    patched = (
        struct.pack("<4sII", b"glTF", 2, total)
        + struct.pack("<I4s", len(jb), b"JSON")
        + jb
        + struct.pack("<I4s", len(bb), b"BIN\x00")
        + bytes(bb)
    )
    patched_path = TMP_DIR / "tactical_operator_uv1.glb"
    patched_path.write_bytes(patched)
    out_glb.parent.mkdir(parents=True, exist_ok=True)
    return quantize_pack_glb(patched_path, out_glb)


def main() -> None:
    TMP_DIR.mkdir(parents=True, exist_ok=True)
    tris = build_scene()
    # Triangulate all meshes before export so Blender 4.5 MikkTSpace emits TANGENT vec4 on every primitive
    for obj in bpy.context.scene.objects:
        if obj.type == "MESH" and obj.data and len(obj.data.polygons) > 0:
            bm_tri = bmesh.new()
            bm_tri.from_mesh(obj.data)
            bmesh.ops.triangulate(bm_tri, faces=bm_tri.faces[:])
            bm_tri.to_mesh(obj.data)
            bm_tri.free()
            obj.data.update()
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
        export_all_influences=False,
        export_animations=True,
        export_animation_mode="NLA_TRACKS",
        export_force_sampling=True,
        export_nla_strips_merged_animation_name="idle",
        export_extras=True,
    )
    stats = duplicate_uv0_to_uv1_and_pack(RAW_GLB, FINAL_GLB, tris)
    print("BLENDER_OPERATOR_DONE:", json.dumps({
        "blenderVersion": bpy.app.version_string,
        "trianglesPerOperator": tris,
        "bytes": FINAL_GLB.stat().st_size,
        **stats,
    }))


if __name__ == "__main__":
    main()
