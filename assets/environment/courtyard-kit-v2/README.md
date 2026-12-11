# Tactical Courtyard Blender 4.5 Modular Architecture Kit (`courtyard_arch_kit.glb`)

- **Authoring Toolchain**: Blender 4.5 LTS headless pipeline (`blender --background --python tools/blender/build_courtyard_arch_kit.py`) + isotropic conformal 16-bit `KHR_mesh_quantization` & `EXT_meshopt_compression`.
- **Modules (`7,972` beveled prefab triangles)**: `Arch_CornerPilaster`, `Arch_HvacCondenser`, `Arch_FlangedPipeRun`, `Arch_PortalSpan8m`, `Arch_PortalSpan7m`, `Arch_BlastDoorAlcove`, and `Arch_TacticalCoverUpgrade`.
- **Runtime Binding**: Instanced and merged by `pbrRole` in `src/candidates/offline-training-v1/render/courtyard-arch-kit.ts`, receiving `2048x2048` Albedo and `1024x1024` lossless VP8L Normal/ORM maps from `CourtyardPbrPack`.
