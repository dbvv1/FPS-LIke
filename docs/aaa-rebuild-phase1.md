# AAA Rebuild Phase 1 — Tactical Courtyard Target Look, Nano Banana PBR & Sculpted GLB Pipeline

## 1. Objective & Anti-Toy Standard

Phase 1 establishes the visual, geometric, and material foundation for Relay Yard (`offline-training-v1` WebGL2 tactical arena) aligned with Counter-Strike 2 / Valorant tactical courtyard benchmarks and the `a1dbv` Wave AAA-1 & Wave AAA-2 (`AT-01..AT-06`) specifications:

- **Zero blurry stretched wall stickers (`AT-03`)**: All 10 courtyard perimeter walls, lane dividers, and cover blocks eliminate the legacy `124x124` (`~30 cm/texel`) stretched canvas bands in 3A PBR mode (`aiPbrScale > 0.001`), evaluating sub-millimetre world-metre concrete dado plinths, chamfer reveals, safety pinstripes, and `2.0 m` expansion seams over `1024x1024` `concrete_albedo.webp`, lossless `512x512` `concrete_normal.webp`, and packed linear `concrete_orm.webp` (`attachPbrWallDetail` in `ai-surface.ts`), while keeping `standardDepthSafe = true` for single-pass depth/SSAO reconstruction.
- **Zero primitive icosahedron foliage (`AT-01`)**: Every `IcosahedronGeometry` bush lump was purged from `courtyard-dressing.ts` and replaced with serrated botanical leaf-cluster cards (`512x512` alpha-cutout cards with midrib veins and depth-pass support).
- **Zero flat sky / LDR IBL (`AT-04`)**: `courtyard-sky.ts` upgrades in browser WebGL2 to a `2048x1024` 32-bit Radiance Adaptive RLE `.hdr` (`sky_equirect.hdr`, `peakLinearRadiance = 8.2569`, `lowerHemisphereP10LinearY = 0.0447 <= 0.05`, solar vector locked to world `DirectionalLight(18, 21, 16)`) loaded via Three.js r186 `HDRLoader` (`three/addons/loaders/HDRLoader.js`) + `PMREMGenerator.fromEquirectangular()`, paired with `THREE.ACESFilmicToneMapping` and `THREE.PCFShadowMap` (`shadow.radius = 2.0`, 20-tap Vogel+IGN soft shadows).
- **Zero voxel-box or primitive-kitbashed operators (`AT-01`)**: WebGL2 5v5 tactical operators load `assets/characters/tactical-operator-v2/tactical_operator.glb` (`20,170` sculpted UV-mapped triangles per operator, `TEXCOORD_0` + `uv1`, compiled deterministically by `tools/pbr-pipeline/build_tactical_assets.py` from license-verified `BAMEN` Military Soldier `CC BY 4.0` evaluated at Quaternius `CC0` `aim_idle` stance + high-contrast dark-charcoal BDU vs Coyote-FDE JPC plate carrier & 3D STANAG chest pouches + contoured hard-shell knee pads & NVG shroud + held `CC0` `nisu` M4A1 carbine & `HoloOptic`).
- **Sculpted 1P RX-24 Carbine, Two-Tone Tactical Gloves & Volumetric Muzzle Burst**: Browser WebGL2 loads `assets/weapons/rx24-aaa-v2/fp_rx24_rig.glb` (`19,095` sculpted UV-mapped PBR triangles: `CC0` `nisu` M4A1 receiver/barrel/magazine/bolt + FDE CNC-brushed anodized open-aperture EXPS3-style `HoloOptic` with see-through cyan coated glass & glowing SDF crimson 68-MOA ring-and-dot reticle + multi-part FDE AN/PEQ-15 rail laser + 2x3 machined M-LOK outer handguard slots + `CC BY 4.0` `DJMaesen` two-tone Coyote-Tan / carbon-knuckle tactical gloves & dark charcoal ripstop combat sleeves), paired with a 3D additive multi-fin starburst & longitudinal plasma-jet muzzle flash shader (`BallisticVfx` in `ballistics.ts`) and dynamic world-space muzzle bounce illumination.

## 2. Target Look Photometric Benchmark

The Phase 1 Gemini 3 Nano Banana CS2/Valorant Tactical Courtyard Target Look reference establishes the photometric contrast contract:

| Metric | Target Look Value | Courtyard Runtime Budget |
| --- | --- | --- |
| `P5` Luminance (sRGB 0..255) | `18.57` | `12 .. 30` (crisp grounding shadows, zero gray fog wash) |
| `P50` Luminance (sRGB 0..255) | `83.70` | `74 .. 115` (warm sunlit Mediterranean limestone paver midtones) |
| `P95` Luminance (sRGB 0..255) | `221.37` | `185 .. 244` (clean sky/sun specular highlights under ACES Filmic) |
| `RMS` Contrast | `60.70` | `>= 48` |

## 3. Deterministic Nano Banana -> Lossless Normal/ORM & 2K Radiance HDRI Pipeline (`tools/pbr-pipeline/build_pbr_family.py`)

Raw orthographic surface masters and spherical sky masters generated via Gemini 3 Nano Banana under `assets/environment/pbr-courtyard-v2/sources/*_nb_master.webp` are deterministically compiled into 11 runtime WebP textures + `2048x1024` 32-bit Radiance `.hdr`:

1. **Homologous Corner Watermark Healing + Toroidal Antisymmetric Cosine $C^1$ Seam Closure**: Eliminates generative corner tiling and wrap-boundary discontinuities across all 4 edges (`concrete` `14.278 -> 0.000 u8`, `ground` `6.204 -> 0.000 u8`, `brick` `31.848 -> 0.088 u8`, `metal` `1.726 -> 0.068 u8`).
2. **Linear Rec.709 Chromaticity-Preserving Delighting**: Legalizes dielectric/metallic reflectance bounds (`Y_lin in [0.018, 0.60]`) with warm sunlit Mediterranean limestone paver calibration (`ground` median `144.34` sRGB, `floor.aoMapIntensity = 0.42`).
3. **Unit-Renormalized Lossless `VP8L` `512x512` OpenGL (`+Y` Up) Tangent Normal & Packed Linear `ORM` (`R=AO, G=Roughness, B=Metallic`)**: Prevents lossy VP8 normal compression artifacts (`bad_unit_normal_ratio = 0.0000`) while packing Horizon AO, Roughness, and Metallic into a single `THREE.NoColorSpace` texture.
4. **`2048x1024` 32-Bit Radiance Adaptive RLE `.hdr` Synthesis**: Cosine-closes `+-180` longitude (`0.000 u8` seam RMSE), attenuates lower-hemisphere bounce (`lowerHemisphereP10LinearY = 0.0447`), converges exact pole rows (`std = 0`), and aligns super-white solar radiance (`peakLinearRadiance = 8.2569`) with the courtyard `DirectionalLight(18, 21, 16)`.

| Material Family | Albedo Size | Normal / ORM Encoding | Median sRGB Lum (`P5..P95`) | `normalMeanZ` | Seam RMSE (`raw -> post u8`) |
| --- | --- | --- | --- | --- | --- |
| `concrete` | `1024x1024` | `512x512` `vp8l-lossless` | `147.92` (`132.49 .. 159.63`) | `245.55` | `14.278 -> 0.000` |
| `ground` | `1024x1024` | `512x512` `vp8l-lossless` | `144.34` (`118.06 .. 151.41`) | `246.54` | `6.204 -> 0.000` |
| `brick` | `1024x1024` | `512x512` `vp8l-lossless` | `104.26` (`77.43 .. 152.95`) | `248.57` | `31.848 -> 0.088` |
| `metal` | `512x512` | `512x512` `vp8l-lossless` | `66.23` (`63.23 .. 68.37`) | `251.74` | `1.726 -> 0.068` |
