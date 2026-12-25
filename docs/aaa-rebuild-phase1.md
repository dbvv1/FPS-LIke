# AAA Rebuild Phase 1 (Round #5 Leapfrog 4–6 Closure) — True 2K Nano Banana PBR, 20-Joint 3P Combat Kinematics & Zero-Native HUD

> Historical phase-design record, not current runtime specifications. Candidate `0afea4ac` was checked against actual binaries and manifest on 2026-12-25. The existing measurements and old sizes below are retained as history, not fresh evidence. See current [operator](../assets/characters/tactical-operator-v2/README.md), [first-person asset](../assets/weapons/rx24-aaa-v2/README.md), [architecture](../assets/environment/courtyard-kit-v2/README.md), and [PBR/HDR](../assets/environment/pbr-courtyard-v2/README.md) records: their GLBs are 3,505,812 / 4,969,484 / 272,988 bytes respectively; GLB extras declare 19,444 per operator / 38,088 total / 8,884 total, not independently counted geometry. The HDR file is 2048×1024, 711,024 bytes. Only concrete/ground/brick albedo is 2K; metal/wood is 1K, all normal/ORM maps are 1K. The legacy bundle size and attribution descriptions below are not current release clearance.

## 1. Objective & Anti-Toy Standard

Phase 1 (closed through Round #5 Leapfrog 4–6) establishes the visual, geometric, material, kinematic, and acoustic foundation for Relay Yard (`offline-training-v1` WebGL2 tactical arena) aligned with Counter-Strike 2 / Valorant tactical courtyard benchmarks and the `a1dbv` Wave AAA-1..8 (`AT-01..AT-06`) specifications:

- **True `2048x2048` Gemini 3 Nano Banana Masters & 5 PBR Families (`AT-02`, `AT-03`)**: All 5 architectural & prop material families (`concrete`, `ground`, `brick`, `metal`, `wood`) compile deterministically from genuine `2048x2048` native Gemini 3 Nano Banana orthographic masters (`laplacianSharpnessStd` `45.12 .. 137.91`, `badUnitNormalRatio = 0.0` across lossless `VP8L` OpenGL `+Y` normals and packed linear `ORM`). All 10 courtyard walls evaluate sub-millimetre world-metre concrete plinths, chamfer reveals, and expansion seams (`attachPbrWallDetail`), while wood pallets/plywood and hazard chevrons bind tiled `wood` / `hazard` PBR normal+ORM + `uv1`.
- **Complete `AT-01` Primitive Purge**: Every `IcosahedronGeometry` bush lump, `BoxGeometry` courtyard lamp pole/head (all 6 lamps upgraded in AAA dressing mode to tapered octagonal + arched gooseneck die-cast luminaires in 2 merged draws), `OctahedronGeometry` recon puck / reveal reticle / beacon energy core, and `SphereGeometry(0.032)` impact ball has been replaced with sculpted beveled architectural & tactical meshes (`courtyard-sculpted-fixtures.ts`).
- **Compact `2048x1024` 32-Bit Radiance Adaptive RLE HDRI (`1.09 MiB`, `AT-04`)**: `sky_equirect.hdr` (`1,139,392` bytes, down 77% from `4.65 MiB`, `peakLinearRadiance = 8.286`, `lowerHemisphereP10LinearY = 0.0444 <= 0.045`, solar vector locked to `DirectionalLight(18, 21, 16)`) drives Three.js r186 `HDRLoader` + `PMREMGenerator` IBL, `ACESFilmicToneMapping`, `PCFShadowMap` (`2048x2048` Vogel+IGN soft shadows), half-res deterministic SSAO, and one-time `renderer.compileAsync` cold-start shader warmup.
- **20-Joint Mixamo 3P Combat Kinematics & World-Space Muzzle Starbursts (`tactical_operator.glb`, `1.33 MiB`)**: 5v5 operators (`51,396` tris, 20-joint Mixamo `SkinnedMesh` with conservative `boundingSphere` frustum culling) replace rigid ankle-hinged `model.rotation.x = fall - flinch` with articulated upper-body `actor.pitch` aiming (hands locked to carbine), 3P firing recoil impulse + crossed 6-fin HDR world-space muzzle starbursts (`BallisticVfx.worldFlashes`), directional upper-chest skeletal hit-flinch, and grounded anatomical knee-buckle death collapse (`y >= 0.0 m`).
- **Compact Sculpted 1P RX-24 / P9 / Relay Beacon Rig (`fp_rx24_rig.glb`, `1.83 MiB`)**: Meshopt-packed `38,676`-triangle 1P rig (down 51% from `3.78 MiB`, bringing total `web-dist` bundle size under `13.5 MiB`) featuring `CC0` `nisu` M4A1 + FDE EXPS3-style open-aperture `HoloOptic` + multi-part AN/PEQ-15 + `CC BY 4.0` `DJMaesen` two-tone Coyote-Tan/carbon-knuckle tactical gloves, 4 canonical sockets (`Muzzle_Socket`, `Sight_Aim_Socket`, `Grip_R_Socket`, `Mag_Grab_Socket`), 4-stage physical reload, and 1P volumetric starburst + longitudinal plasma-jet muzzle flash.
- **Zero-Native-Control Active Tactical HUD (`AT-05`) & Surface-Differentiated HRTF Audio**: Active `#hud` eliminates all native `<progress>` browser widgets in favor of custom segmented obsidian-amber/teal `.tac-progress` bars (`hud.ts`, `style.css`), while `Soundscape` + `synthesize` route 3D HRTF footsteps across `'stone-paver'`, `'iron-grate'` (cast-iron perimeter drainage clatter), and `'metal-plinth'` (armored beacon platform resonance).

## 2. Target Look Photometric Benchmark

| Metric | Target Look Value | Courtyard Runtime Budget |
| --- | --- | --- |
| `P5` Luminance (sRGB 0..255) | `16.63` | `12 .. 30` (crisp grounding shadows, zero gray fog wash) |
| `P50` Luminance (sRGB 0..255) | `83.14` | `74 .. 115` (warm sunlit Mediterranean limestone paver midtones) |
| `P95` Luminance (sRGB 0..255) | `221.59` | `185 .. 244` (clean sky/sun specular highlights under ACES Filmic) |
| `RMS` Contrast | `62.20` | `>= 48` |

## 3. True 2K Nano Banana -> Lossless Normal/ORM & RLE 2K HDRI (`tools/pbr-pipeline/build_pbr_family.py`)

| Material Family | Native NB Master | Albedo Size | Normal / ORM Encoding | Median sRGB Lum (`P5..P95`) | `laplacianStd` | `normalMeanZ` | Seam RMSE (`raw -> post u8`) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `concrete` | `2048x2048` | `1024x1024` | `512x512` `vp8l-lossless` | `147.70` (`120.20 .. 169.84`) | `110.36` | `247.97` | `9.231 -> 0.000` |
| `ground` | `2048x2048` | `1024x1024` | `512x512` `vp8l-lossless` | `143.60` (`108.74 .. 159.95`) | `88.09` | `249.48` | `13.192 -> 0.000` |
| `brick` | `2048x2048` | `1024x1024` | `512x512` `vp8l-lossless` | `103.68` (`68.75 .. 125.46`) | `85.99` | `249.45` | `11.571 -> 0.184` |
| `metal` | `2048x2048` | `512x512` | `512x512` `vp8l-lossless` | `66.22` (`52.36 .. 82.79`) | `45.12` | `252.33` | `5.642 -> 0.242` |
| `wood` | `2048x2048` | `512x512` | `512x512` `vp8l-lossless` | `109.04` (`69.05 .. 129.11`) | `137.91` | `245.45` | `14.541 -> 0.000` |
