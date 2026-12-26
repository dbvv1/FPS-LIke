# Local-only visible sky precision trial

Keep the shipped HDR/PMREM, lights and frozen 7b7065b capture unchanged. This trial uses the same source master and HDR preparation with one change: no extra legacy four-bit mantissa truncation. It does not claim source redistribution rights.

1. Put the separately supplied private HDR at `.local-only/sky_equirect_rgbe8.hdr` (size 2,920,623 bytes, SHA-256 `0878748598538c0dbb13299ad3099961a681dc90b052ed6ebbfa7838d3add653`). The path is gitignored, outside Vite's public area. Alternatively, in the existing checkout generate privately via `python tools/pbr-pipeline/generate_local_sky_rgbe8.py` (NumPy/Pillow). If platform rounding generates a different digest, use canonical private bytes.
2. Build as usual with `npm run build:sites`. The private HDR must not exist in `web-dist` or `dist`.
3. Run `node tools/serve-local-sky.mjs` on an authorized machine. It prints the same fixed relay A query and B URL with only the local fragment appended. Use this separate preview, not the frozen relay pair receiver. No browser is started by this command. A is unchanged. B switches only the visible dome if the private HDR loads. The original PMREM remains bound, and its source texture is released after successful swap. Missing/mismatched file falls back. Stop the preview after use. Use a full new page navigation for B (fragment-only navigation does not reload).
4. A GPU comparison requires actual renderer evidence and full ready state. B requires `renderInfo.pbrPipeline.sky.localDome.state === 'ready'`; `fallback` is not valid B evidence. No public distribution of the private HDR is authorized.

This trial does not change the pair query validator, existing capture code or ordinary preview server.
