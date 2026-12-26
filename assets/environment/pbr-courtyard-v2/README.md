# Tactical Courtyard Nano Banana 3A PBR Material Family & Radiance HDRI (v2)

- **Upstream Masters (`sources/*_nb_master.webp`)**: Repository-recorded generative material & sky masters produced via Gemini 3 Nano Banana (no independent license or generation-record verification) (`1:1` 90° orthographic top-down delighted PBR basecolor + `2:1` spherical sky panorama), with homologous period-matched corner healing prior to toroidal closure.
- **Deterministic Processing (`python tools/pbr-pipeline/build_pbr_family.py`)**: Aligned with `a1dbv` Wave AAA-1 (`domains/game-dev/assets/nano-banana-3a-pipeline.md`):
  1. Bidirectional antisymmetric cosine toroidal $C^1$ seam closure across all 4 edges.
  2. Linear Rec.709 chromaticity-preserving Delighting (`Y_lin in [0.018, 0.65]`).
  3. Co-registered multi-scale periodic Scharr height -> OpenGL `+Y` Tangent-Space Normal (`*_normal.webp`, `THREE.NoColorSpace`).
  4. Packed Linear `ORM` (`*_orm.webp`, `R = Horizon AO`, `G = Roughness`, `B = Metallic`, `THREE.NoColorSpace`).
  5. True 32-bit Radiance Adaptive RLE `.hdr` (`sky_equirect.hdr`, `2048x1024`, 711,024 bytes; SHA-256 `d31bca6ec13d31d262cc7a9a43e102d862ad93c9353cd78771df7afb25ead553`; header and manifest agree) consumed via `three/addons/loaders/HDRLoader.js` + `PMREMGenerator.fromEquirectangular()`.

**Checked outputs (source candidate `0afea4ac`):** all five master resolutions are recorded as 2048×2048 in the manifest; runtime albedo is 2048×2048 for concrete/ground/brick or 1024×1024 for metal/wood, and normal/ORM are 1024×1024 for all five. All 17 runtime map/sky files listed by the manifest matched their recorded bytes and SHA-256. This is artifact-integrity evidence, not a rebuild or provenance proof; the older phase-1 design record does not establish the current runtime sizes.

### Ground normal and ORM: two source images, not a CC0 pack

The [ground builder](../../../tools/pbr-pipeline/build_pbr_family.py) combines pore detail from [Rob Tuytel's CC0 concrete JPG](../../materials/courtyard-concrete/README.md) with relief derived from `sources/ground_nb_master.webp`, procedural joints and seeded noise. The current 2K master is the 675,644-byte revision from [c3db1ae](https://github.com/dbvv1/FPS-Like/commit/c3db1ae9472998af90a3b68005a8ab6fdc464726) (SHA-256 `8bf137ad538ce556f3c5ba75e3736c8fe53e553c1fd03df101ba221dfa341584`). The historical 1254px `ai-courtyard-v1/ground-source.png` generation record does not establish this master's origin.

A ground-only rebuild with both checked-in images reproduced `ground_orm.webp` byte for byte; the decoded normal matched at 1,048,574 of 1,048,576 pixels (two red-channel differences, maximum 9/255). This establishes close recipe correspondence, not permission to redistribute the mixed result as CC0. Until the 2K master's generation/input rights are verified, a separate rebuild can use only the pinned CC0 JPG for both color and pore inputs, retaining the procedural joints. That path produced a complete 2K runtime albedo and 1K normal/ORM set without reading the master. It is a different material, not a drop-in visual match: check all three together at the in-game 4 m repeat and during movement before adoption.
