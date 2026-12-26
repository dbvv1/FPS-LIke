"""Contract of the PBR authoring CLI; exercise main without rendering any textures."""
from contextlib import ExitStack, redirect_stdout
from io import StringIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import build_pbr_family as pipeline


class ReviewedProvenanceTest(unittest.TestCase):
    def test_rebuild_preserves_reviewed_readme_and_refreshes_manifest(self):
        with TemporaryDirectory() as tmp, ExitStack() as stack:
            out = Path(tmp) / "pbr"
            out.mkdir()
            readme = out / "README.md"
            original = b"Human-reviewed provenance; not a license grant.\r\n"
            readme.write_bytes(original)
            stack.enter_context(patch.object(pipeline, "OUT_PBR", out))
            stack.enter_context(patch.object(pipeline, "OUT_LEGACY_AI", Path(tmp) / "legacy"))
            maps = dict.fromkeys(("albedo", "normal", "orm"))
            for builder in ("build_board_formed_concrete", "build_tactical_ground_pavers",
                            "build_industrial_brick", "build_brushed_gunmetal", "build_weathered_timber_wood"):
                stack.enter_context(patch.object(pipeline, builder, return_value=(maps, 0, {})))
            for name, value in (("quantize_normal_or_orm_512", None), ("audit_family", {}),
                                ("save_webp", {}), ("build_equirect_hdri", (None, None, {})),
                                ("write_radiance_rle_hdr", {"file": "fixture.hdr"})):
                stack.enter_context(patch.object(pipeline, name, return_value=value))
            with redirect_stdout(StringIO()):
                pipeline.main()
            self.assertEqual(readme.read_bytes(), original)
            manifest = json.loads((out / "manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(manifest["skyEnvironment"]["hdr"]["file"], "fixture.hdr")

    def test_missing_readme_fails_before_changing_outputs(self):
        with TemporaryDirectory() as tmp:
            out = Path(tmp) / "no-reviewed-package"
            with patch.object(pipeline, "OUT_PBR", out), patch.object(pipeline, "OUT_LEGACY_AI", out / "legacy"):
                with self.assertRaisesRegex(FileNotFoundError, "README.md"):
                    pipeline.main()
            self.assertFalse(out.exists())


if __name__ == "__main__":
    unittest.main()
