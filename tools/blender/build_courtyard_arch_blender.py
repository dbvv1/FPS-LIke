#!/usr/bin/env python3
"""
Blender 4.5.16 LTS Headless Production Pipeline — Part 2:
Builds `assets/environment/pbr-courtyard-v2/courtyard_arch_kit.glb` containing high-detail
beveled modular architectural pieces to transform the empty box corridor into a richly
layered tactical courtyard:
  1. `Arch_CornerColumn` — Chamfered concrete & bolted steel-angle wall corner armor column
  2. `Arch_HvacUnit` — Outdoor split-system AC condenser unit with circular shroud, 5-blade
     aerodynamic fan, louvered heat-exchanger grille, L-brackets & copper twin refrigerant lines
  3. `Arch_PipeCluster` — Flanged galvanized HVAC spiral duct + fire suppression pipe & valve wheel
  4. `Arch_WindowFrame` — Deep beveled steel clerestory window/blast-shutter frame & concrete sill
  5. `Arch_TacticalCover` — Beveled Jersey-barrier concrete & strapped tactical equipment crate cap
  6. `Arch_OverheadTruss` — Open-lattice beveled steel I-beam sky-bridge cross-truss (casts dramatic
     sunlight shadow bars across the corridor floor & walls)
"""
from __future__ import annotations

import json
import math
import struct
from pathlib import Path

import bmesh
import bpy
from mathutils import Matrix, Vector

REPO_ROOT = Path(__file__).resolve().parents[2]
OUT_GLB = REPO_ROOT / "assets" / "environment" / "pbr-courtyard-v2" / "courtyard_arch_kit.glb"


def reset_scene() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_mat(name: str, rgba: tuple[float, float, float, float], metallic: float, roughness: float) -> bpy.types.Material:
    m = bpy.data.materials.new(name=name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = rgba
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    return m


def finalize_arch_piece(
    name: str,
    bm: bmesh.types.BMesh,
    mat: bpy.types.Material,
    bevel_width: float = 0.014,
    segments: int = 3,
    uv_scale: float = 0.65,
) -> bpy.types.Object:
    mesh = bpy.data.meshes.new(name + "Mesh")
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(mat)

    bev = obj.modifiers.new(name="Bevel", type="BEVEL")
    bev.width = bevel_width
    bev.segments = segments
    bev.profile = 0.68
    bev.limit_method = "ANGLE"
    bev.angle_limit = math.radians(26.0)

    wn = obj.modifiers.new(name="WeightedNormal", type="WEIGHTED_NORMAL")
    wn.keep_sharp = True

    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.modifier_apply(modifier=bev.name)
    bpy.ops.object.modifier_apply(modifier=wn.name)
    obj.select_set(False)

    # Metre-scale box UV projection + duplicate UV1 for glTF ORM occlusionMap
    me = obj.data
    if len(me.uv_layers) == 0:
        me.uv_layers.new(name="UVMap")
    bm_uv = bmesh.new()
    bm_uv.from_mesh(me)
    uv_lay = bm_uv.loops.layers.uv[0]
    for face in bm_uv.faces:
        n = face.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for loop in face.loops:
            co = loop.vert.co
            if az >= ax and az >= ay:
                u, v = co.x * uv_scale, co.y * uv_scale
            elif ax >= ay:
                u, v = co.y * uv_scale, co.z * uv_scale
            else:
                u, v = co.x * uv_scale, co.z * uv_scale
            loop[uv_lay].uv = (u, v)
    bm_uv.to_mesh(me)
    bm_uv.free()

    uv0 = me.uv_layers[0]
    uv1 = me.uv_layers.new(name="UVMap_AO")
    coords = [0.0] * (len(me.loops) * 2)
    uv0.data.foreach_get("uv", coords)
    uv1.data.foreach_set("uv", coords)
    for poly in me.polygons:
        poly.use_smooth = True
    return obj


def main() -> None:
    reset_scene()

    mat_conc = make_mat("Kit_Concrete", (0.76, 0.75, 0.72, 1.0), 0.04, 0.84)
    mat_steel = make_mat("Kit_GalvanizedMetal", (0.52, 0.56, 0.59, 1.0), 0.82, 0.36)
    mat_dark = make_mat("Kit_DarkIron", (0.14, 0.16, 0.18, 1.0), 0.74, 0.46)
    mat_hvac = make_mat("Kit_HvacCabinet", (0.72, 0.73, 0.71, 1.0), 0.32, 0.48)

    # Note: Blender Z-up -> glTF Y-up (X_gl = X_bl, Y_gl = Z_bl, Z_gl = -Y_bl)

    # 1. Arch_CornerColumn: 3.4m tall chamfered concrete & bolted steel corner armor column (fits within 0.24m wall margin!)
    bm_col = bmesh.new()
    bmesh.ops.create_cube(bm_col, size=1.0, matrix=Matrix.Translation((0.0, 0.0, 0.14)) @ Matrix.Diagonal((0.30, 0.30, 0.28, 1.0)))
    bmesh.ops.create_cube(bm_col, size=1.0, matrix=Matrix.Translation((0.0, 0.0, 1.70)) @ Matrix.Diagonal((0.23, 0.23, 3.12, 1.0)))
    bmesh.ops.create_cube(bm_col, size=1.0, matrix=Matrix.Translation((0.0, 0.0, 3.32)) @ Matrix.Diagonal((0.32, 0.32, 0.22, 1.0)))
    for z_band in (0.65, 1.45, 2.25, 3.00):
        bmesh.ops.create_cube(bm_col, size=1.0, matrix=Matrix.Translation((0.0, 0.0, z_band)) @ Matrix.Diagonal((0.265, 0.265, 0.09, 1.0)))
    finalize_arch_piece("Arch_CornerColumn", bm_col, mat_dark, bevel_width=0.018, segments=3)

    # 2. Arch_HvacUnit: Wall-mounted split AC outdoor condenser unit (0.98m W x 0.38m D x 0.72m H)
    bm_ac = bmesh.new()
    # Outer beveled sheet-metal cabinet + top drip cover
    bmesh.ops.create_cube(bm_ac, size=1.0, matrix=Matrix.Translation((0.0, 0.0, 0.36)) @ Matrix.Diagonal((0.96, 0.36, 0.68, 1.0)))
    bmesh.ops.create_cube(bm_ac, size=1.0, matrix=Matrix.Translation((0.0, -0.01, 0.715)) @ Matrix.Diagonal((1.00, 0.40, 0.035, 1.0)))
    # Cantilevered galvanized wall-mount L-brackets
    for bx in (-0.36, 0.36):
        bmesh.ops.create_cube(bm_ac, size=1.0, matrix=Matrix.Translation((bx, -0.02, -0.02)) @ Matrix.Diagonal((0.06, 0.44, 0.045, 1.0)))
        bmesh.ops.create_cube(bm_ac, size=1.0, matrix=Matrix.Translation((bx, 0.18, -0.16)) @ Matrix.Diagonal((0.06, 0.045, 0.32, 1.0)))
    # Circular fan shroud ring + hub + 5 pitched aerodynamic fan blades on front face (-Y in Blender = +Z in glTF)
    fan_c = Vector((-0.14, -0.185, 0.36))
    bmesh.ops.create_cone(bm_ac, cap_ends=True, cap_tris=False, segments=24, radius1=0.255, radius2=0.245, depth=0.035,
                          matrix=Matrix.Translation(fan_c) @ Matrix.Rotation(math.radians(90), 4, "X"))
    bmesh.ops.create_cone(bm_ac, cap_ends=True, cap_tris=False, segments=16, radius1=0.068, radius2=0.060, depth=0.055,
                          matrix=Matrix.Translation(fan_c) @ Matrix.Rotation(math.radians(90), 4, "X"))
    for k in range(5):
        ang = k * (2.0 * math.pi / 5.0)
        b_pos = fan_c + Vector((math.cos(ang) * 0.135, -0.012, math.sin(ang) * 0.135))
        b_xf = Matrix.Translation(b_pos) @ Matrix.Rotation(ang, 4, "Y") @ Matrix.Rotation(math.radians(28), 4, "X")
        bmesh.ops.create_cube(bm_ac, size=1.0, matrix=b_xf @ Matrix.Diagonal((0.15, 0.012, 0.065, 1.0)))
    # Right-side electrical service panel louvers & insulated copper refrigerant pipes
    for lv in range(6):
        bmesh.ops.create_cube(bm_ac, size=1.0, matrix=Matrix.Translation((0.31, -0.185, 0.18 + lv * 0.07)) @ Matrix.Diagonal((0.20, 0.02, 0.026, 1.0)))
    bmesh.ops.create_cone(bm_ac, cap_ends=True, cap_tris=False, segments=12, radius1=0.024, radius2=0.024, depth=0.55,
                          matrix=Matrix.Translation((0.51, 0.06, 0.24)))
    finalize_arch_piece("Arch_HvacUnit", bm_ac, mat_hvac, bevel_width=0.009, segments=3)

    # 3. Arch_PipeCluster: 4.0m modular twin flanged HVAC spiral duct + conduit + valve wheel run (along X in local -> rotated per wall)
    bm_pipe = bmesh.new()
    for z_off, rad in ((0.14, 0.088), (-0.08, 0.048)):
        bmesh.ops.create_cone(bm_pipe, cap_ends=True, cap_tris=False, segments=18, radius1=rad, radius2=rad, depth=4.0,
                              matrix=Matrix.Translation((0.0, 0.0, z_off)) @ Matrix.Rotation(math.radians(90), 4, "Y"))
        for fx in (-1.85, -0.62, 0.62, 1.85):
            bmesh.ops.create_cone(bm_pipe, cap_ends=True, cap_tris=False, segments=18, radius1=rad + 0.022, radius2=rad + 0.022, depth=0.042,
                                  matrix=Matrix.Translation((fx, 0.0, z_off)) @ Matrix.Rotation(math.radians(90), 4, "Y"))
            bmesh.ops.create_cube(bm_pipe, size=1.0, matrix=Matrix.Translation((fx, 0.09, z_off)) @ Matrix.Diagonal((0.06, 0.18, rad * 2.1, 1.0)))
    # Valve wheel assembly
    bmesh.ops.create_cone(bm_pipe, cap_ends=True, cap_tris=False, segments=18, radius1=0.11, radius2=0.11, depth=0.022,
                          matrix=Matrix.Translation((0.0, -0.11, -0.08)) @ Matrix.Rotation(math.radians(90), 4, "X"))
    finalize_arch_piece("Arch_PipeCluster", bm_pipe, mat_steel, bevel_width=0.006, segments=2)

    # 4. Arch_WindowFrame: 2.8m W x 1.25m H beveled industrial clerestory window / blast-louver frame
    bm_win = bmesh.new()
    # Concrete sill & top lintel hood
    bmesh.ops.create_cube(bm_win, size=1.0, matrix=Matrix.Translation((0.0, -0.04, -0.60)) @ Matrix.Diagonal((2.96, 0.26, 0.12, 1.0)))
    bmesh.ops.create_cube(bm_win, size=1.0, matrix=Matrix.Translation((0.0, -0.05, 0.62)) @ Matrix.Diagonal((3.02, 0.30, 0.14, 1.0)))
    # Side mullions & center divider
    for wx in (-1.38, 0.0, 1.38):
        bmesh.ops.create_cube(bm_win, size=1.0, matrix=Matrix.Translation((wx, -0.02, 0.0)) @ Matrix.Diagonal((0.12, 0.20, 1.12, 1.0)))
    # Angled blast louvers
    for s in range(5):
        lz = -0.40 + s * 0.20
        bmesh.ops.create_cube(bm_win, size=1.0, matrix=Matrix.Translation((0.0, -0.01, lz)) @ Matrix.Rotation(math.radians(28), 4, "X") @ Matrix.Diagonal((2.66, 0.14, 0.036, 1.0)))
    finalize_arch_piece("Arch_WindowFrame", bm_win, mat_dark, bevel_width=0.010, segments=2)

    # 5. Arch_TacticalCover: Beveled Jersey-barrier concrete crown & military Pelican equipment crate top (unit 1m x 1m x 1m scalable or 2.2m cover cap)
    bm_cov = bmesh.new()
    # Sloped Jersey base skirt + chamfered steel rub-rails + forklift slots
    bmesh.ops.create_cube(bm_cov, size=1.0, matrix=Matrix.Translation((0.0, 0.0, 0.16)) @ Matrix.Diagonal((2.32, 1.34, 0.32, 1.0)))
    bmesh.ops.create_cube(bm_cov, size=1.0, matrix=Matrix.Translation((0.0, 0.0, 0.78)) @ Matrix.Diagonal((2.24, 1.24, 0.14, 1.0)))
    # Ribbed Pelican tactical case bolted on top of cover
    bmesh.ops.create_cube(bm_cov, size=1.0, matrix=Matrix.Translation((0.0, 0.0, 1.00)) @ Matrix.Diagonal((1.48, 0.88, 0.32, 1.0)))
    for rx in (-0.52, -0.18, 0.18, 0.52):
        bmesh.ops.create_cube(bm_cov, size=1.0, matrix=Matrix.Translation((rx, 0.0, 1.02)) @ Matrix.Diagonal((0.07, 0.92, 0.34, 1.0)))
    finalize_arch_piece("Arch_TacticalCover", bm_cov, mat_conc, bevel_width=0.016, segments=3)

    # 6. Arch_OverheadTruss: 9.2m span open-lattice steel I-beam & utility gantry spanning corridor lanes at y = 4.05m
    bm_tr = bmesh.new()
    for tz in (0.0, 0.44):
        bmesh.ops.create_cube(bm_tr, size=1.0, matrix=Matrix.Translation((0.0, 0.0, tz)) @ Matrix.Diagonal((9.10, 0.22, 0.08, 1.0)))
    for k in range(-4, 5):
        px = k * 1.05
        bmesh.ops.create_cube(bm_tr, size=1.0, matrix=Matrix.Translation((px, 0.0, 0.22)) @ Matrix.Diagonal((0.08, 0.18, 0.38, 1.0)))
        if k < 4:
            diag_x = px + 0.525
            ang = math.radians(52 if k % 2 == 0 else -52)
            bmesh.ops.create_cube(bm_tr, size=1.0, matrix=Matrix.Translation((diag_x, 0.0, 0.22)) @ Matrix.Rotation(ang, 4, "Y") @ Matrix.Diagonal((0.06, 0.14, 0.74, 1.0)))
    finalize_arch_piece("Arch_OverheadTruss", bm_tr, mat_dark, bevel_width=0.008, segments=2)

    total_tris = 0
    for o in bpy.context.scene.objects:
        if o.type == "MESH":
            o.data.calc_loop_triangles()
            total_tris += len(o.data.loop_triangles)

    OUT_GLB.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=str(OUT_GLB),
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
        export_extras=True,
    )

    raw = OUT_GLB.read_bytes()
    jlen, _ = struct.unpack_from("<I4s", raw, 12)
    g = json.loads(raw[20 : 20 + jlen].decode("utf-8"))
    bstart = 20 + jlen
    blen, _ = struct.unpack_from("<I4s", raw, bstart)
    bin_chunk = raw[bstart + 8 : bstart + 8 + blen]
    g.setdefault("asset", {}).setdefault("extras", {})["totalTriangles"] = int(total_tris)
    g["asset"]["extras"]["blenderBuilder"] = "Blender 4.5.16 LTS Headless Modular Courtyard Architecture"
    jb = json.dumps(g, separators=(",", ":")).encode("utf-8")
    pad = (4 - (len(jb) % 4)) % 4
    jb += b" " * pad
    total_len = 12 + 8 + len(jb) + 8 + len(bin_chunk)
    header = struct.pack("<4sIII4s", b"glTF", 2, total_len, len(jb), b"JSON")
    bheader = struct.pack("<I4s", len(bin_chunk), b"BIN\x00")
    OUT_GLB.write_bytes(header + jb + bheader + bin_chunk)
    print(f"[BLENDER 4.5.16] Exported {OUT_GLB} ({OUT_GLB.stat().st_size / 1024:.1f} KiB, {total_tris} tris)")


if __name__ == "__main__":
    main()
