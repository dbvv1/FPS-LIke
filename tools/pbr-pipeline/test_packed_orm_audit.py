"""Keep the runtime material gate attached to the lossless, quantized WebPs."""
import json
import unittest

import numpy as np
from PIL import Image

import build_pbr_family as pipeline


ORM_FIELDS = ("meanAoU8", "meanRoughnessU8", "meanMetallicU8")


class PackedOrmAuditTest(unittest.TestCase):
    def test_quantization_changes_the_values_reported_by_the_builder(self):
        shape = (16, 16, 3)
        orm = np.full(shape, (128, 93, 210), dtype=np.uint8)
        packed = pipeline.quantize_normal_or_orm_512(orm, is_normal=False)
        normal = np.full(shape, (128, 128, 255), dtype=np.uint8)
        maps = {"albedo": np.full(shape, 64, dtype=np.uint8), "orm": orm}
        audit = pipeline.audit_family("fixture", maps, 0.0, {}, normal, packed)
        self.assertEqual([audit[key] for key in ORM_FIELDS], [136, 85, 221])

    def test_shipped_manifest_means_match_decoded_orm_channels(self):
        pack = pipeline.OUT_PBR
        manifest = json.loads((pack / "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(set(manifest["materials"]), {"concrete", "ground", "brick", "metal", "wood"})
        for name, material in manifest["materials"].items():
            with self.subTest(material=name):
                with Image.open(pack / material["files"]["orm"]["file"]) as texture:
                    self.assertEqual(texture.mode, "RGB")
                    means = np.asarray(texture).mean(axis=(0, 1))
                for key, mean in zip(ORM_FIELDS, means):
                    # The manifest records two decimals. Do not require an exact float match.
                    self.assertAlmostEqual(material["audit"][key], float(mean), delta=0.00500001)
