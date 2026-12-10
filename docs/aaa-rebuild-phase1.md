# AAA Rebuild Phase 1 — Tactical Courtyard Target Look & Nano Banana PBR Pipeline

## 1. Objective & Anti-Toy Standard

Phase 1 establishes the visual and material foundation for Relay Yard (`offline-training-v1` WebGL2 tactical arena) aligned with Counter-Strike 2 / Valorant tactical courtyard benchmarks and the `a1dbv` Wave AAA-1 5-Step Anti-Plastic LookDev specification:

- **Zero blurry stretched wall stickers**: All 10 courtyard perimeter walls, lane dividers, and cover blocks eliminate the legacy `124x124` (`~30 cm/texel`) stretched canvas bands in 3A PBR mode (`aiPbrScale > 0.001`), evaluating sub-millimetre world-metre concrete dado plinths, chamfer reveals, safety pinstripes, and `2.0 m` expansion seams over `1024x1024` `concrete_albedo.webp`, `concrete_normal.webp`, and packed `concrete_orm.webp` (`attachPbrWallDetail` in `ai-surface.ts`), while keeping `standardDepthSafe = true` for single-pass depth/SSAO reconstruction.
- **Zero primitive icosahedron foliage**: Every `IcosahedronGeometry` bush lump was purged from `courtyard-dressing.ts` and replaced with serrated botanical leaf-cluster cards (`512x512` alpha-cutout cards with midrib veins and depth-pass support).
- **Zero flat sky / plastic IBL**: `courtyard-sky.ts` upgrades in browser WebGL2 to a 32-bit Radiance Adaptive RLE `.hdr` (`sky_equirect.hdr`, `1024x512`, `peakLinearRadiance = 6.8336`) loaded via Three.js `HDRLoader` (`three/addons/loaders/HDRLoader.js`) + `PMREMGenerator.fromEquirectangular()`, driving physically grounded specular reflections on weapons, visors, conduits, and concrete wear.
- **Zero glowing mannequin or voxel-box operators**: WebGL2 5v5 tactical operators replace the legacy 120-triangle voxel box silhouette with a ~2,600-triangle smooth-shaded anatomical Special-Forces Tactical Operator rig (`buildTacticalOperatorGeometry` in `target.ts`: Ops-Core FAST high-cut ballistic helmet, ARC rails, NVG mount, Peltor ComTac ear-pro, curved cobalt polycarbonate ballistic goggles `0.07 / 0.74`, Crye JPC Cordura 1000D plate carrier + 3x STANAG mag pouches + team IFF brassard, molded knee pads, and held carbine `0.27 / 0.84`).

## 2. Target Look Photometric Benchmark

The Phase 1 Gemini 3 Nano Banana CS2/Valorant Tactical Courtyard Target Look reference establishes the photometric contrast contract:

| Metric | Target Look Value | Courtyard Runtime Budget |
| --- | --- | --- |
| `P5` Luminance (sRGB 0..255) | `16.63` | `12 .. 32` (crisp grounding shadows, zero gray fog wash) |
| `P50` Luminance (sRGB 0..255) | `83.14` | `72 .. 125` (balanced midtone albedo headroom) |
| `P95` Luminance (sRGB 0..255) | `221.59` | `180 .. 244` (clean sky/sun specular highlights under ACES Filmic) |
| `RMS` Contrast | `62.20` | `>= 46` |

## 3. Deterministic Nano Banana -> Packed ORM / Radiance HDRI Pipeline (`tools/pbr-pipeline/build_pbr_family.py`)

Raw 2K orthographic surface masters and 360 equirectangular sky masters generated via Gemini 3 Nano Banana are stored under `assets/environment/pbr-courtyard-v2/sources/*_nb_master.webp` (after period-matched homologous corner healing to eliminate bottom-right generative watermark tiling) and deterministically compiled into 11 runtime WebP textures + 32-bit Radiance `.hdr`:

1. **Bidirectional Toroidal Antisymmetric Cosine $C^1$ Seam Closure**: Eliminates wrap-boundary discontinuities across all 4 edges (`concrete` seam RMSE `14.278 -> 0.071 u8`, `ground` `6.204 -> 0.000 u8`, `brick` `31.848 -> 0.088 u8`, `metal` `1.726 -> 0.068 u8`).
2. **Linear Rec.709 Chromaticity-Preserving Delighting**: Divides out low-frequency illumination drift in linear light and legalizes dielectric/metallic reflectance bounds (`Y_lin in [0.018, 0.65]`) so directional sunlight and half-resolution SSAO never double-multiply baked shadows.
3. **Co-Registered Multi-Scale Scharr OpenGL (`+Y` Up) Tangent Normal + Packed Linear `ORM` (`R=AO, G=Roughness, B=Metallic`)**: Ensures `normalMeanZ >= 248` (`THREE.NoColorSpace`) and packs Horizon AO, Cavity/Edge Roughness, and Metallic into a single linear `*_orm.webp` texture, cutting 4 full RGBA8 mipmapped GPU texture allocations compared to unpacked 15-map layouts.
4. **32-Bit Radiance Adaptive RLE `.hdr` Synthesis**: Enforces exact `2:1` equirectangular aspect (`1024x512`), cosine-closes `+-180` longitude (`50.362 -> 0.000 u8`), converges zenith/nadir poles to uniform RGB rows (`zenithUniqueColors = 1`, `nadirUniqueColors = 1`), and reconstructs smooth linear solar highlight stops (`peakLinearRadiance = 6.8336`).

| Material Family | Resolution | Median sRGB Lum (`P5..P95`) | `normalMeanZ` | Packed `ORM` Mean (`AO / Rough / Metal u8`) | Seam RMSE (`raw -> post u8`) |
| --- | --- | --- | --- | --- | --- |
| `concrete` | `1024x1024` | `147.92` (`132.49 .. 159.63`) | `245.55` | `232.93 / 196.72 / 0.00` | `14.278 -> 0.000` |
| `ground` | `1024x1024` | `128.78` (`104.13 .. 135.27`) | `244.73` | `234.93 / 188.92 / 0.00` | `6.204 -> 0.000` |
| `brick` | `1024x1024` | `104.26` (`77.43 .. 152.95`) | `248.57` | `233.86 / 204.57 / 0.00` | `31.848 -> 0.088` |
| `metal` | `512x512` | `66.23` (`63.23 .. 68.37`) | `251.74` | `239.86 / 77.27 / 216.53` | `1.726 -> 0.068` |

## 4. Architectural Depth & First-Person Tactical Weapon Overhaul

- **Courtyard Architectural Kit (`perimeterArchitecture` in `courtyard-dressing.ts`)**: Adds structural concrete pilasters, recessed industrial brick clerestory louver bays, dual galvanized conduits, west/south cornice overhangs, a blast-shutter bay, lane-divider coping caps, corner steel angle guards, and Jersey-barrier cover rails — all merged by `pbrRole` to stay strictly within `<= 20` dressing draw calls and `DRESSING_WALL_MARGIN = 0.35 m` walk-space clearance.
- **First-Person RX-24 Rifle & Sidearm (`rifle.ts`, `weapon.ts`, `scene.ts`, `ballistics.ts`)**:
  - Charcoal Nomex/Cordura tactical gloves (`0x262b30`) with carbon-fiber knuckle armor (`0x171a1e`) and ripstop cuffs (`0x2f373c`).
  - EXPS3 Holographic Reflex Sight (`rx24-holo-*` protective hood, anti-reflective lens, emissive crimson-amber reticle ring + center dot), AN/PEQ-15 FDE laser module, M-LOK rail panels, reciprocating satin bolt carrier (`role: 'bolt'`), and dynamic directional `THREE.SpotLight` muzzle blast illumination (preserving the single converged courtyard `PointLight` budget).
  - Tri-axial planar UV projection binds `metal_normal.webp` and `metal_orm.webp` across CNC gunmetal receiver/barrel/slide parts; `BallisticVfx` adds pooled zero-allocation spinning brass shell casing ejection (`MAX_SHELLS = 24`) alongside star muzzle flash, tracers, directional sparks, and world bullet-chip decals.
