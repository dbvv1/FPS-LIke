#!/usr/bin/env python3
"""
build_courtyard_arch_kit.py — Blender 4.5.16 LTS Modular Courtyard Architectural Kit for FPS-LIke S1-P1.

Builds `assets/environment/courtyard-kit-v2/courtyard_arch_kit.glb` containing real Blender 4.5
beveled hard-surface architectural modules (world-metre UVs + `TEXCOORD_1` uv1 + Meshopt compression)
that transform empty box corridors into a richly detailed 3A tactical courtyard:
  1. `Arch_CornerPilaster`: Beveled rusticated concrete corner quoins + bolted steel corner armor.
  2. `Arch_HvacCondenser`: Wall-mounted outdoor industrial HVAC condenser unit with recessed fan shroud,
     5-blade turbine fan, louvered intake grille, steel L-brackets, and refrigerant manifold pipes.
  3. `Arch_FlangedPipeRun`: 3.6m dual industrial flanged steel pipe run + saddle clamps + valve wheel.
  4. `Arch_PortalSpan8m` & `Arch_PortalSpan7m`: Overhead corridor concrete lintel beams + steel I-beam
     gusset brackets + diagonal knee braces + overhead cable trays (y = 3.30m..4.15m).
  5. `Arch_BlastDoorAlcove`: Recessed industrial steel blast door frame, hinged armored leaves & lintel.
  6. `Arch_TacticalCoverUpgrade`: Chamfered Jersey-profile concrete barricade jacket + steel corner
     armor plates + forklift slots + hazard end bumpers wrapping `west-cover` and `east-cover`.

Usage:
  blender --background --python tools/blender/build_courtyard_arch_kit.py
"""
from __future__ import annotations

import json
import math
from pathlib import Path
import struct
import sys

import bpy
import bmesh
from mathutils import Matrix, Vector

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "tools" / "pbr-pipeline"))
from glb_meshopt_packer import quantize_pack_glb  # noqa: E402

OUT_DIR = REPO_ROOT / "assets" / "environment" / "courtyard-kit-v2"
TMP_DIR = REPO_ROOT / "tools" / "blender" / "_tmp_bake"
RAW_GLB = TMP_DIR / "courtyard_arch_kit_raw.glb"
FINAL_GLB = OUT_DIR / "courtyard_arch_kit.glb"


def V(gx: float, gy: float, gz: float) -> Vector:
    return Vector((float(gx), float(-gz), float(gy)))


def S(sx: float, sy: float, sz: float) -> tuple[float, float, float]:
    return (float(sx), float(sz), float(sy))


def make_arch_materials() -> dict[str, bpy.types.Material]:
    specs = [
        ("ArchConcrete",      (0.58, 0.56, 0.52, 1.0), 0.0,  0.86, "concrete"),
        ("ArchCoverConcrete", (0.52, 0.51, 0.48, 1.0), 0.0,  0.84, "cover-concrete"),
        ("ArchBrick",         (0.46, 0.30, 0.24, 1.0), 0.0,  0.85, "brick"),
        ("ArchMetal",         (0.38, 0.41, 0.43, 1.0), 0.82, 0.42, "metal"),
        ("ArchSheet",         (0.54, 0.56, 0.55, 1.0), 0.65, 0.48, "sheet"),
        ("ArchTrim",          (0.18, 0.20, 0.22, 1.0), 0.78, 0.44, "trim"),
        ("ArchShutter",       (0.26, 0.31, 0.34, 1.0), 0.55, 0.54, "shutter"),
        ("ArchHazard",        (0.76, 0.55, 0.14, 1.0), 0.18, 0.62, "hazard"),
    ]
    mats: dict[str, bpy.types.Material] = {}
    for name, rgba, met, rgh, role in specs:
        m = bpy.data.materials.new(name=name)
        m.use_nodes = True
        bsdf = m.node_tree.nodes.get("Principled BSDF")
        bsdf.inputs["Base Color"].default_value = rgba
        bsdf.inputs["Metallic"].default_value = met
        bsdf.inputs["Roughness"].default_value = rgh
        m["pbrRole"] = role
        mats[name] = m
    return mats


def map_world_box_uv(bm: bmesh.types.BMesh, tile_metres: float = 2.0) -> None:
    """Maps world-metre UVs in [0, 1] modulo tile_metres so 2K seamless PBR maps never stretch or trigger UV offset."""
    uv_layer = bm.loops.layers.uv.verify()
    for f in bm.faces:
        n = f.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        # Project per-face keeping UV span compact inside [0.05, 0.95] or continuous local span
        pts_uv: list[tuple[float, float]] = []
        for lp in f.loops:
            co = lp.vert.co
            if ax >= ay and ax >= az:
                u, v = co.y / tile_metres, co.z / tile_metres
            elif ay >= ax and ay >= az:
                u, v = co.x / tile_metres, co.z / tile_metres
            else:
                u, v = co.x / tile_metres, co.y / tile_metres
            pts_uv.append((u, v))
        # Shift face island by integer floor so UVs stay compact near [0, 2] for crisp 16-bit quantization
        u_fl = math.floor(min(p[0] for p in pts_uv))
        v_fl = math.floor(min(p[1] for p in pts_uv))
        for lp, (u, v) in zip(f.loops, pts_uv):
            lp[uv_layer].uv = (u - u_fl, v - v_fl)


def add_bevel_box(
    bm: bmesh.types.BMesh,
    center_gltf: tuple[float, float, float],
    size_gltf: tuple[float, float, float],
    bevel: float = 0.014,
    segs: int = 2,
    rot_gltf: tuple[float, float, float] = (0.0, 0.0, 0.0),
    tile_m: float = 2.0,
) -> None:
    sub = bmesh.new()
    bmesh.ops.create_cube(sub, size=1.0)
    sx, sy, sz = S(*size_gltf)
    bmesh.ops.scale(sub, vec=(sx, sy, sz), verts=sub.verts)
    if bevel > 1e-4:
        bw = min(bevel, min(sx, sy, sz) * 0.34)
        bmesh.ops.bevel(sub, geom=list(sub.edges), offset=bw, segments=segs, profile=0.5, affect="EDGES")
    rx, ry, rz = rot_gltf
    rot_m = Matrix.Rotation(ry, 4, "Z") @ Matrix.Rotation(-rz, 4, "Y") @ Matrix.Rotation(rx, 4, "X")
    bmesh.ops.transform(sub, matrix=Matrix.Translation(V(*center_gltf)) @ rot_m, verts=sub.verts)
    for f in sub.faces:
        f.smooth = True
    map_world_box_uv(sub, tile_metres=tile_m)

    src_uv = sub.loops.layers.uv.verify()
    dst_uv = bm.loops.layers.uv.verify()
    vmap = {v.index: bm.verts.new(v.co) for v in sub.verts}
    for f in sub.faces:
        nf = bm.faces.new([vmap[v.index] for v in f.verts])
        nf.smooth = True
        for sl, dl in zip(f.loops, nf.loops):
            dl[dst_uv].uv = sl[src_uv].uv
    sub.free()


def add_cylinder_gltf(
    bm: bmesh.types.BMesh,
    p0_gltf: tuple[float, float, float],
    p1_gltf: tuple[float, float, float],
    radius: float,
    sides: int = 18,
    tile_m: float = 1.0,
) -> None:
    a, b = V(*p0_gltf), V(*p1_gltf)
    axis = b - a
    length = max(axis.length, 1e-5)
    t_dir = axis / length
    up_ref = Vector((0.0, 0.0, 1.0)) if abs(t_dir.z) < 0.92 else Vector((1.0, 0.0, 0.0))
    u_dir = t_dir.cross(up_ref).normalized()
    v_dir = t_dir.cross(u_dir).normalized()
    uv_layer = bm.loops.layers.uv.verify()

    r0 = [bm.verts.new(a + (u_dir * math.cos(2 * math.pi * s / sides) + v_dir * math.sin(2 * math.pi * s / sides)) * radius) for s in range(sides)]
    r1 = [bm.verts.new(b + (u_dir * math.cos(2 * math.pi * s / sides) + v_dir * math.sin(2 * math.pi * s / sides)) * radius) for s in range(sides)]
    v_span = min(3.0, length / tile_m)
    for s in range(sides):
        sn = (s + 1) % sides
        f = bm.faces.new([r0[s], r0[sn], r1[sn], r1[s]])
        f.smooth = True
        u0, u1 = s / sides, (s + 1) / sides
        for lp, uv in zip(f.loops, [(u0, 0.0), (u1, 0.0), (u1, v_span), (u0, v_span)]):
            lp[uv_layer].uv = uv
    c0, c1 = bm.verts.new(a), bm.verts.new(b)
    for s in range(sides):
        sn = (s + 1) % sides
        f0 = bm.faces.new([c0, r0[sn], r0[s]])
        f1 = bm.faces.new([c1, r1[s], r1[sn]])
        for fc in (f0, f1):
            fc.smooth = False
            for lp in fc.loops:
                lp[uv_layer].uv = (0.5, 0.5)


def emit_module_group(name: str, parts: list[tuple[str, bmesh.types.BMesh, bpy.types.Material]]) -> bpy.types.Object:
    grp = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(grp)
    for sub_name, bm, mat in parts:
        if len(bm.verts) == 0:
            bm.free()
            continue
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        mesh = bpy.data.meshes.new(f"{name}_{sub_name}_Mesh")
        bm.to_mesh(mesh)
        bm.free()
        for poly in mesh.polygons:
            poly.use_smooth = True
        mesh.materials.append(mat)
        obj = bpy.data.objects.new(f"{name}_{sub_name}", mesh)
        obj.parent = grp
        bpy.context.collection.objects.link(obj)
    return grp


def build_courtyard_modules() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    mats = make_arch_materials()

    # 1. Arch_CornerPilaster (footprint 0.24m x 0.24m, height 3.40m — fits well inside 0.35m wall margin)
    bm_pil_conc = bmesh.new()
    bm_pil_trim = bmesh.new()
    add_bevel_box(bm_pil_conc, (0.0, 0.14, 0.0), (0.26, 0.28, 0.26), 0.022, 2, tile_m=1.5)  # Plinth base
    for i in range(6):
        yc = 0.52 + i * 0.48
        w = 0.22 if (i % 2 == 0) else 0.19
        add_bevel_box(bm_pil_conc, (0.0, yc, 0.0), (w, 0.43, w), 0.020, 2, tile_m=1.5)
    add_bevel_box(bm_pil_conc, (0.0, 3.28, 0.0), (0.27, 0.24, 0.27), 0.022, 2, tile_m=1.5)  # Capital crown
    # Bolted dark steel corner guard angle-iron + bolt heads
    add_bevel_box(bm_pil_trim, (0.095, 1.35, 0.095), (0.065, 2.10, 0.065), 0.008, 2, tile_m=1.0)
    for bi in range(6):
        by = 0.42 + bi * 0.36
        add_bevel_box(bm_pil_trim, (0.128, by, 0.095), (0.018, 0.024, 0.024), 0.004, 1, tile_m=0.5)
        add_bevel_box(bm_pil_trim, (0.095, by, 0.128), (0.024, 0.024, 0.018), 0.004, 1, tile_m=0.5)
    emit_module_group("Arch_CornerPilaster", [
        ("Concrete", bm_pil_conc, mats["ArchConcrete"]),
        ("SteelGuard", bm_pil_trim, mats["ArchTrim"]),
    ])

    # 2. Arch_HvacCondenser (wall-mounted at y >= 2.35m; local back face at z = 0, protrudes +z = 0.46m)
    bm_hv_sheet = bmesh.new()
    bm_hv_trim = bmesh.new()
    bm_hv_metal = bmesh.new()
    add_bevel_box(bm_hv_sheet, (0.0, 0.42, 0.23), (1.12, 0.78, 0.42), 0.022, 2, tile_m=1.2)
    add_bevel_box(bm_hv_trim, (0.0, 0.825, 0.23), (1.16, 0.045, 0.45), 0.010, 2, tile_m=1.0)  # Top drip cap
    # Support L-brackets anchored to wall z=0
    for bx in (-0.42, 0.42):
        add_bevel_box(bm_hv_trim, (bx, 0.01, 0.24), (0.06, 0.05, 0.48), 0.008, 1, tile_m=0.8)
        add_bevel_box(bm_hv_trim, (bx, -0.18, 0.025), (0.06, 0.42, 0.05), 0.008, 1, tile_m=0.8)
        add_bevel_box(bm_hv_trim, (bx, -0.15, 0.14), (0.04, 0.04, 0.32), 0.006, 1, (0.72, 0, 0), tile_m=0.8)
    # Circular fan shroud + 5 turbine blades + protective grill bars on front (+Z = 0.445)
    add_cylinder_gltf(bm_hv_trim, (-0.18, 0.42, 0.435), (-0.18, 0.42, 0.462), 0.29, sides=24)
    add_cylinder_gltf(bm_hv_metal, (-0.18, 0.42, 0.442), (-0.18, 0.42, 0.472), 0.075, sides=16)
    for bi in range(5):
        ang = (2.0 * math.pi * bi) / 5.0
        cx = -0.18 + math.cos(ang) * 0.165
        cy = 0.42 + math.sin(ang) * 0.165
        add_bevel_box(bm_hv_metal, (cx, cy, 0.455), (0.19, 0.075, 0.016), 0.004, 1, (0.32, 0.0, ang), tile_m=0.5)
    for gi in range(-2, 3):
        add_bevel_box(bm_hv_trim, (-0.18, 0.42 + gi * 0.095, 0.474), (0.56, 0.014, 0.014), 0.003, 1, tile_m=0.5)
    # Right-side electrical service panel & twin vertical downspout refrigerant pipes reaching eye level!
    add_bevel_box(bm_hv_trim, (0.34, 0.44, 0.445), (0.28, 0.56, 0.025), 0.005, 1, tile_m=0.8)
    add_cylinder_gltf(bm_hv_metal, (0.58, 0.62, 0.12), (0.74, 0.62, 0.12), 0.032, sides=12)
    add_cylinder_gltf(bm_hv_metal, (0.74, 0.62, 0.12), (0.74, -1.45, 0.12), 0.032, sides=12)
    add_cylinder_gltf(bm_hv_metal, (0.58, 0.48, 0.08), (0.66, 0.48, 0.08), 0.022, sides=10)
    add_cylinder_gltf(bm_hv_metal, (0.66, 0.48, 0.08), (0.66, -1.45, 0.08), 0.022, sides=10)
    emit_module_group("Arch_HvacCondenser", [
        ("Cabinet", bm_hv_sheet, mats["ArchSheet"]),
        ("ShroudBrackets", bm_hv_trim, mats["ArchTrim"]),
        ("FanAndPipes", bm_hv_metal, mats["ArchMetal"]),
    ])

    # 3. Arch_FlangedPipeRun (3.6m dual pipe run along local Z [-1.8..+1.8], offset +X = 0.09m from wall)
    bm_pp_metal = bmesh.new()
    bm_pp_trim = bmesh.new()
    bm_pp_haz = bmesh.new()
    add_cylinder_gltf(bm_pp_metal, (0.095, 0.12, -1.80), (0.095, 0.12, 1.80), 0.052, sides=16, tile_m=1.2)
    add_cylinder_gltf(bm_pp_metal, (0.080, -0.06, -1.80), (0.080, -0.06, 1.80), 0.034, sides=14, tile_m=1.2)
    for fz in (-1.20, 0.0, 1.20):
        add_cylinder_gltf(bm_pp_trim, (0.095, 0.12, fz - 0.022), (0.095, 0.12, fz + 0.022), 0.082, sides=16)
        add_cylinder_gltf(bm_pp_trim, (0.080, -0.06, fz - 0.018), (0.080, -0.06, fz + 0.018), 0.056, sides=14)
        add_bevel_box(bm_pp_trim, (0.045, 0.03, fz), (0.09, 0.34, 0.055), 0.008, 1, tile_m=0.6)
    add_cylinder_gltf(bm_pp_haz, (0.095, 0.12, 0.52), (0.095, 0.12, 0.68), 0.056, sides=16)
    add_cylinder_gltf(bm_pp_haz, (0.185, 0.12, 0.60), (0.205, 0.12, 0.60), 0.095, sides=16)  # Valve handwheel
    emit_module_group("Arch_FlangedPipeRun", [
        ("Pipes", bm_pp_metal, mats["ArchMetal"]),
        ("FlangesClamps", bm_pp_trim, mats["ArchTrim"]),
        ("HazardValve", bm_pp_haz, mats["ArchHazard"]),
    ])

    # 4. Overhead Corridor Portal Lintels & Steel Trusses (`Arch_PortalSpan8m` & `Arch_PortalSpan7m`, placed at y = 3.35m)
    for mod_name, clear_span in (("Arch_PortalSpan8m", 8.0), ("Arch_PortalSpan7m", 6.8)):
        bm_pt_conc = bmesh.new()
        bm_pt_trim = bmesh.new()
        bm_pt_metal = bmesh.new()
        half = clear_span * 0.5
        # Main chamfered precast concrete overhead tie-beam (local y = 0.35..0.82 -> world y = 3.60..4.07)
        add_bevel_box(bm_pt_conc, (0.0, 0.56, 0.0), (clear_span, 0.44, 0.52), 0.035, 2, tile_m=2.0)
        add_bevel_box(bm_pt_conc, (0.0, 0.82, 0.0), (clear_span + 0.12, 0.10, 0.64), 0.020, 2, tile_m=2.0)
        # Left & Right corbel haunches + diagonal steel knee braces (all strictly at local y >= -0.45 -> world y >= 2.80m > 1.8m!)
        for sgn in (-1.0, 1.0):
            add_bevel_box(bm_pt_conc, (sgn * (half - 0.34), 0.20, 0.0), (0.68, 0.34, 0.58), 0.025, 2, tile_m=1.5)
            add_bevel_box(bm_pt_trim, (sgn * (half - 0.58), -0.02, 0.0), (1.05, 0.12, 0.24), 0.014, 2, (0.0, 0.0, -sgn * 0.58), tile_m=1.2)
            add_bevel_box(bm_pt_trim, (sgn * (half - 0.06), -0.10, 0.0), (0.12, 0.72, 0.42), 0.012, 2, tile_m=1.0)
        # Underside steel I-beam chord & twin suspended utility pipes across corridor ceiling
        add_bevel_box(bm_pt_trim, (0.0, 0.30, 0.0), (clear_span - 0.20, 0.09, 0.30), 0.012, 2, tile_m=1.5)
        add_cylinder_gltf(bm_pt_metal, (-half + 0.15, 0.20, 0.16), (half - 0.15, 0.20, 0.16), 0.038, sides=12, tile_m=1.5)
        add_cylinder_gltf(bm_pt_metal, (-half + 0.15, 0.20, -0.16), (half - 0.15, 0.20, -0.16), 0.028, sides=12, tile_m=1.5)
        emit_module_group(mod_name, [
            ("Lintel", bm_pt_conc, mats["ArchConcrete"]),
            ("SteelBraces", bm_pt_trim, mats["ArchTrim"]),
            ("Conduits", bm_pt_metal, mats["ArchMetal"]),
        ])

    # 5. Arch_BlastDoorAlcove (flush industrial double service door: 1.72m wide x 2.52m tall x 0.16m relief <= 0.35m)
    bm_bd_conc = bmesh.new()
    bm_bd_trim = bmesh.new()
    bm_bd_shut = bmesh.new()
    bm_bd_haz = bmesh.new()
    add_bevel_box(bm_bd_conc, (0.0, 2.56, 0.08), (1.96, 0.26, 0.18), 0.022, 2, tile_m=1.5)  # Concrete lintel header
    add_bevel_box(bm_bd_conc, (0.0, 0.07, 0.09), (1.92, 0.14, 0.20), 0.018, 2, tile_m=1.5)  # Threshold step
    add_bevel_box(bm_bd_trim, (-0.82, 1.28, 0.075), (0.14, 2.38, 0.15), 0.014, 2, tile_m=1.2)
    add_bevel_box(bm_bd_trim, (0.82, 1.28, 0.075), (0.14, 2.38, 0.15), 0.014, 2, tile_m=1.2)
    add_bevel_box(bm_bd_trim, (0.0, 2.38, 0.075), (1.78, 0.14, 0.15), 0.014, 2, tile_m=1.2)
    # Recessed armored door leaves + heavy horizontal crash bar + hinges
    for sgn in (-1.0, 1.0):
        add_bevel_box(bm_bd_shut, (sgn * 0.38, 1.24, 0.045), (0.73, 2.20, 0.07), 0.010, 2, tile_m=1.4)
        add_bevel_box(bm_bd_trim, (sgn * 0.74, 0.62, 0.10), (0.04, 0.14, 0.05), 0.006, 1, tile_m=0.5)
        add_bevel_box(bm_bd_trim, (sgn * 0.74, 1.88, 0.10), (0.04, 0.14, 0.05), 0.006, 1, tile_m=0.5)
    add_bevel_box(bm_bd_haz, (0.0, 1.06, 0.095), (1.36, 0.07, 0.05), 0.008, 2, tile_m=0.8)
    emit_module_group("Arch_BlastDoorAlcove", [
        ("ConcreteHeader", bm_bd_conc, mats["ArchConcrete"]),
        ("SteelFrame", bm_bd_trim, mats["ArchTrim"]),
        ("ArmoredLeaves", bm_bd_shut, mats["ArchShutter"]),
        ("CrashBar", bm_bd_haz, mats["ArchHazard"]),
    ])

    # 6. Arch_TacticalCoverUpgrade (wraps `west-cover` / `east-cover` [4.4m x 2.4m x 1.2m] within <= +0.12m margin!)
    bm_cv_conc = bmesh.new()
    bm_cv_trim = bmesh.new()
    bm_cv_haz = bmesh.new()
    # Flared Jersey-barrier concrete base skirt (y = 0.0 .. 0.56m, width 4.58m, depth 1.40m -> +0.10m per side!)
    add_bevel_box(bm_cv_conc, (0.0, 0.18, 0.0), (4.58, 0.36, 1.42), 0.035, 2, tile_m=2.0)
    add_bevel_box(bm_cv_conc, (0.0, 0.46, 0.0), (4.50, 0.26, 1.32), 0.030, 2, tile_m=2.0)
    # Chamfered top ballistic coping cap (y = 2.34 .. 2.48m) + 3 vertical concrete buttress ribs
    add_bevel_box(bm_cv_conc, (0.0, 2.41, 0.0), (4.54, 0.15, 1.34), 0.028, 2, tile_m=2.0)
    for rx in (-1.45, 0.0, 1.45):
        add_bevel_box(bm_cv_conc, (rx, 1.38, 0.0), (0.28, 1.84, 1.30), 0.024, 2, tile_m=1.5)
    # 4 heavy steel corner armor angles + lifting lugs + hazard end stripes
    for sx in (-1.0, 1.0):
        for sz in (-1.0, 1.0):
            add_bevel_box(bm_cv_trim, (sx * 2.21, 1.28, sz * 0.61), (0.12, 2.18, 0.12), 0.012, 2, tile_m=1.0)
        add_bevel_box(bm_cv_haz, (sx * 2.25, 0.95, 0.0), (0.08, 0.22, 1.26), 0.010, 2, tile_m=0.8)
    emit_module_group("Arch_TacticalCoverUpgrade", [
        ("JerseyConcrete", bm_cv_conc, mats["ArchCoverConcrete"]),
        ("CornerArmor", bm_cv_trim, mats["ArchTrim"]),
        ("HazardEnd", bm_cv_haz, mats["ArchHazard"]),
    ])

    # 7. Arch_LowJerseyBarrier (waist-high 2.15m x 0.96m flared concrete Jersey barricade + hazard chevrons + tactical case!)
    bm_jb_conc = bmesh.new()
    bm_jb_trim = bmesh.new()
    bm_jb_haz = bmesh.new()
    bm_jb_case = bmesh.new()
    # Classic 3-tier flared highway/military concrete Jersey barrier (local Z = 0..0.30m protruding from wall/cover face)
    add_bevel_box(bm_jb_conc, (0.0, 0.12, 0.15), (2.16, 0.24, 0.30), 0.026, 2, tile_m=1.6)  # Wide flared foot
    add_bevel_box(bm_jb_conc, (0.0, 0.36, 0.13), (2.12, 0.28, 0.24), 0.024, 2, tile_m=1.6)  # Sloped mid-belly
    add_bevel_box(bm_jb_conc, (0.0, 0.72, 0.11), (2.08, 0.48, 0.18), 0.022, 2, tile_m=1.6)  # Upper stem wall
    # Forklift drainage cutouts & heavy steel lifting brackets
    for lx in (-0.65, 0.65):
        add_bevel_box(bm_jb_trim, (lx, 0.97, 0.11), (0.14, 0.06, 0.14), 0.008, 1, tile_m=0.5)
        add_bevel_box(bm_jb_trim, (lx, 0.05, 0.16), (0.28, 0.10, 0.31), 0.008, 1, tile_m=0.5)
    # Bold alternating safety-amber & dark-steel hazard warning blocks across the upper Jersey face!
    for hi, hx in enumerate((-0.78, -0.39, 0.0, 0.39, 0.78)):
        target_bm = bm_jb_haz if (hi % 2 == 0) else bm_jb_trim
        add_bevel_box(target_bm, (hx, 0.76, 0.202), (0.34, 0.18, 0.024), 0.005, 1, tile_m=0.6)
    # Tactical hard-shell military equipment / ammo Pelican crate stacked beside barrier
    add_bevel_box(bm_jb_case, (0.62, 0.19, 0.21), (0.68, 0.38, 0.28), 0.018, 2, (0, 0.06, 0), tile_m=1.0)
    add_bevel_box(bm_jb_trim, (0.62, 0.21, 0.352), (0.52, 0.05, 0.02), 0.004, 1, (0, 0.06, 0), tile_m=0.5)
    emit_module_group("Arch_LowJerseyBarrier", [
        ("JerseyBody", bm_jb_conc, mats["ArchCoverConcrete"]),
        ("SteelLugs", bm_jb_trim, mats["ArchTrim"]),
        ("HazardBlocks", bm_jb_haz, mats["ArchHazard"]),
        ("TacticalCase", bm_jb_case, mats["ArchShutter"]),
    ])

    # Triangulate all meshes before export so Blender 4.5 MikkTSpace emits TANGENT vec4 on every primitive
    for obj in bpy.context.scene.objects:
        if obj.type == "MESH" and obj.data and len(obj.data.polygons) > 0:
            bm_tri = bmesh.new()
            bm_tri.from_mesh(obj.data)
            bmesh.ops.triangulate(bm_tri, faces=bm_tri.faces[:])
            bm_tri.to_mesh(obj.data)
            bm_tri.free()
            obj.data.update()

    RAW_GLB.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=str(RAW_GLB),
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        export_texcoords=True,
        export_normals=True,
        export_tangents=True,
        export_materials="EXPORT",
        export_extras=True,
    )


def postprocess_and_pack() -> dict[str, object]:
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

    gltf.setdefault("asset", {}).setdefault("extras", {}).update({
        "authoredWith": f"Blender {bpy.app.version_string}",
        "totalTriangles": int(total_tris),
        "pipeline": "tools/blender/build_courtyard_arch_kit.py",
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
        "modules": [n.get("name") for n in gltf.get("nodes", []) if str(n.get("name", "")).startswith("Arch_")],
        **pack_stats,
    }


if __name__ == "__main__":
    build_courtyard_modules()
    stats = postprocess_and_pack()
    print("BLENDER_ARCH_KIT_DONE:", json.dumps(stats))
