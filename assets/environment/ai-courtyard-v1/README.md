# Courtyard material sample

The two runtime albedos are now written by the [courtyard PBR builder](../../../tools/pbr-pipeline/build_pbr_family.py). The [current build manifest](../pbr-courtyard-v2/manifest.json) records them under `legacyAiCourtyardSync`: `ground.webp` (357,322 bytes) and `wall.webp` (492,532 bytes), both 2048 × 2048. Together that is 849,854 encoded bytes, not measured network traffic. Two uncompressed RGBA8 full mip chains would occupy about 42.7 MiB; actual GPU allocation is unmeasured. Both the limited and full courtyard options use this pair.

## Historical limited sample

`generation.json` and the two source PNGs document the original 1254 × 1254 sample, not the current WebPs. The original limited pair totaled 263,916 encoded bytes. The following checks concern those historical revisions, not the current PBR-produced albedos.

Initial 2 × 2 and 320 px inspections found no conspicuous hard seam, but both textures have periodic broad patches. Opposite-edge differences exceed internal adjacent-pixel differences: they are not mathematically periodic. The initial risk was repeating wall blotches distracting from characters; subsequent real-camera review below addresses this limited sample, without declaring the whole environment complete.

The explicit sample scope is the existing floor and left divider wall only, through an explicit default-off material option. No geometry, collision, navigation, movement, lighting or actor materials are included.

The three fixed game cameras passed duplicate pixel/state checks. Two independent reviewers preferred the sample in all three views, with only a small gain at courtyard-gap. This is a limited surface improvement, not a complete environment art pass. Other walls/cover retain the previous material treatment. Software rendering cost increased: the interleaved sample median was 20.8 to 21.8 ms and mean 23.18 to 26.94 ms; these are fixed-state Game+View measurements, not normal frame-rate or hardware benchmarks.

The integration base is the validated foreground-scheduling candidate `1183340`. On runtime commit `481ebc4`, all 384 CPU tests and the production build passed; three six-round simulation seeds replayed identically. Normal UI start, forward/strafe movement, Escape pause, resume and reset were exercised twice for material/default movement, material/ground-v1, and material-off, at 960 × 540 without smoke mode. All had no page errors and owned browser/preview exits were observed. Cross-lane on/off duplicate RGBA hashes exactly match the earlier `997109e` sample. The unchanged renderer, capture code and texture bytes permit reuse of its other two fixed-camera comparisons; its four-route fixed-step smoke is historical evidence, not a substitute for this normal-UI run.

Original-size moving video frames were independently inspected: no conspicuous material pop, moiré or unreadable boundaries were observed in the recorded software slow frames. This does not establish continuous high-frame-rate stability; small shimmer between recorded frames remains unexcluded. The explicit material option stays off by default. No rejected guard-material changes are included.
