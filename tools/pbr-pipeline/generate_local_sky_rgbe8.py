#!/usr/bin/env python3
# Local-only generator; never writes production assets or the public build.
import json
from build_pbr_family import REPO_ROOT, build_equirect_hdri, write_radiance_rle_hdr

def main():
    output = REPO_ROOT / ".local-only" / "sky_equirect_rgbe8.hdr"
    linear, _, _ = build_equirect_hdri()
    print(json.dumps(write_radiance_rle_hdr(linear, output, legacy_quantization=False), indent=2))

if __name__ == "__main__":
    main()
