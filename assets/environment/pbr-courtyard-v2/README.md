# Tactical Courtyard Nano Banana 3A PBR Material Family & Radiance HDRI (v2)

- **Upstream Masters (`sources/*_nb_master.webp`)**: Original CC0-compatible generative material & sky masters produced via Gemini 3 Nano Banana (`1:1` 90° orthographic top-down delighted PBR basecolor + `2:1` spherical sky panorama), with homologous period-matched corner healing prior to toroidal closure.
- **Deterministic Processing (`python tools/pbr-pipeline/build_pbr_family.py`)**: Aligned with `a1dbv` Wave AAA-1 (`domains/game-dev/assets/nano-banana-3a-pipeline.md`):
  1. Bidirectional antisymmetric cosine toroidal $C^1$ seam closure across all 4 edges.
  2. Linear Rec.709 chromaticity-preserving Delighting (`Y_lin in [0.018, 0.65]`).
  3. Co-registered multi-scale periodic Scharr height -> OpenGL `+Y` Tangent-Space Normal (`*_normal.webp`, `THREE.NoColorSpace`).
  4. Packed Linear `ORM` (`*_orm.webp`, `R = Horizon AO`, `G = Roughness`, `B = Metallic`, `THREE.NoColorSpace`).
  5. True 32-bit Radiance Adaptive RLE `.hdr` (`sky_equirect.hdr`, `1024x512`, `zenithPoleStd = 0`, `peakLinearRadiance > 7.0`) consumed via `three/addons/loaders/HDRLoader.js` + `PMREMGenerator.fromEquirectangular()`.
