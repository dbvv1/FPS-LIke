# Tactical Courtyard Blender 4.5 Modular Architecture Kit (`courtyard_arch_kit.glb`)

- **Authoring Toolchain**: Blender 4.5 LTS headless pipeline (`blender --background --python tools/blender/build_courtyard_arch_kit.py`) + isotropic conformal 16-bit `KHR_mesh_quantization` & `EXT_meshopt_compression`.
- **Checked runtime GLB**: 272,988 bytes; SHA-256 `3c03b43ba034165af69e4dd5783f49c13ba0fd5a816004d060843c739026b308`; Khronos glTF Blender I/O v4.5.51; `asset.extras.totalTriangles` declares 8,884 (exporter metadata, not an independent triangle count).
- **Modules**: `Arch_CornerPilaster`, `Arch_HvacCondenser`, `Arch_FlangedPipeRun`, `Arch_PortalSpan8m`, `Arch_PortalSpan7m`, `Arch_BlastDoorAlcove`, and `Arch_TacticalCoverUpgrade`.
- **Runtime Binding**: Instanced and merged by `pbrRole` in `src/candidates/offline-training-v1/render/courtyard-arch-kit.ts`, receiving albedo at `2048x2048` (concrete/ground/brick) or `1024x1024` (metal/wood), and `1024x1024` lossless VP8L Normal/ORM maps from `CourtyardPbrPack`.

**Provenance boundary:** The GLB metadata identifies the Blender builder, not a source-license grant. A byte-identical rebuild, exact authoring inputs and their license have not been independently verified.
