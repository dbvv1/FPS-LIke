# Relay 07 V3 maintenance panels (original)

One self-contained glTF 2.0 asset, three independent wall-facing roots and no collision/animation/scene props. This is the original three-piece industrial trim pack for the optional offline-training courtyard relay B comparison. Geometry, material data and atlas composition are newly authored with the parameterized Blender script. No commercial game assets, image libraries, audio, photographs or downloaded models; the only non-original typography is raster lettering of the system-installed DejaVu Sans Mono Bold (upstream https://dejavu-fonts.github.io/; `FONT-LICENSE.txt`). Font binary is not shipped. The original source/geometry and authored atlas layout follow this repository's asset conventions; font license remains separate.

The previous V2 industrial placard is retained byte-for-byte in its source atlas. V3's improvement is construction/material: actual cavity, rear light-blocking liner and folded/slanted metal louvers; recessed smoke-tinted opaque window backplate and independent matte paint/satin metal/enamel/printed material. No fake permanent active or standby marker in the exported GLB. Runtime reuses original relay state glyphs and ground markers. A studio-only backing wall, lighting and illustrative standalone status glyphs are created *after* export; they are excluded from the asset.

## Reproduce

Use Blender 4.3.2 (Blender Python Pillow 11.1.0 and NumPy 2.2.4) and open DejaVu Sans Mono Bold at the standard system font location. Use a new working directory for generated files; the script has no network dependency. The verifier reads the actual exported GLB chunk/PNG/accessor data using ordinary Python + Pillow/NumPy.

```sh
blender -b -t 7 --python assets/environment/relay-panels-v3/build_panels.py -- ./relay-panels-review
python assets/environment/relay-panels-v3/verify_glb.py ./relay-panels-review
```

This reproduces both V3 geometry variants (old CHECK / revised PORT label), atlases, editable `.blend` source, product-studio previews and the manifest. Only the revised 638,008-byte runtime GLB is checked in; the previous-label comparison, source atlas PNGs, intermediate Blender scene and preview rasters are regenerable, not duplicated here. `verified-glb.json` reports both actual exports and SHA-256, with no non-target RGB differences (621,520 non-target pixels preserved; 6,662 edited pixels); geometry/material/UV bindings and mounts remain identical between the two label versions. The primary asset SHA-256 is `34e317b81b6dec77ad2d7a28db370c3ab0a39ecbbea8bf8dbbca4db3d14413f8`. Cross-version Blender/Pillow builds may change encoding bytes; use the structured/decoded pixel gates. `manifest.json` gives local axis and mounting contract; AABB is X ±.965, Y ±.295, Z 0–.047 m, 17 meshes / 7 PBR materials / 8,634 triangles per face. Front/back instances share geometry, materials and the single 1024² embedded texture.

Independent product-studio visual comparison accepted V3 over V2. This is **not a game-rendered image review or a performance result**. Actual GPU WebGL view, state readout in player context, frame rate and visual A/B must still be checked on the same shipped candidate. Source method adapted from the a1dbv UV-island guard experiment (`efc18ac`, `experiments/uv-island-revision.py`); exact label-only guard applies to generated GLB data, not arbitrary geometry changes.
