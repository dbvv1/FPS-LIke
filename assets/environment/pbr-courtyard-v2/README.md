# Tactical Courtyard Nano Banana 3A PBR Material Family & Radiance HDRI (v2)

- **Upstream Masters (`sources/*_nb_master.webp`)**: Repository-recorded generative material & sky masters produced via Gemini 3 Nano Banana (no independent license or generation-record verification) (`1:1` 90° orthographic top-down delighted PBR basecolor + `2:1` spherical sky panorama), with homologous period-matched corner healing prior to toroidal closure.
- **Deterministic Processing (`python tools/pbr-pipeline/build_pbr_family.py`)**: Aligned with `a1dbv` Wave AAA-1 (`domains/game-dev/assets/nano-banana-3a-pipeline.md`):
  1. Bidirectional antisymmetric cosine toroidal $C^1$ seam closure across all 4 edges.
  2. Linear Rec.709 chromaticity-preserving Delighting (`Y_lin in [0.018, 0.65]`).
  3. Co-registered multi-scale periodic Scharr height -> OpenGL `+Y` Tangent-Space Normal (`*_normal.webp`, `THREE.NoColorSpace`).
  4. Packed Linear `ORM` (`*_orm.webp`, `R = Horizon AO`, `G = Roughness`, `B = Metallic`, `THREE.NoColorSpace`).
  5. True 32-bit Radiance Adaptive RLE `.hdr` (`sky_equirect.hdr`, `2048x1024`, 711,024 bytes; SHA-256 `d31bca6ec13d31d262cc7a9a43e102d862ad93c9353cd78771df7afb25ead553`; header and manifest agree) consumed via `three/addons/loaders/HDRLoader.js` + `PMREMGenerator.fromEquirectangular()`.

**Checked outputs (source candidate `0afea4ac`):** all five master resolutions are recorded as 2048×2048 in the manifest; runtime albedo is 2048×2048 for concrete/ground/brick or 1024×1024 for metal/wood, and normal/ORM are 1024×1024 for all five. All 17 runtime map/sky files listed by the manifest matched their recorded bytes and SHA-256. This is artifact-integrity evidence, not a rebuild or provenance proof; the older phase-1 design record does not establish the current runtime sizes.
