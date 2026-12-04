"""Unit & geometric property-based tests for scripts/annotate-evidence.py."""

import importlib.util
import random
import tempfile
import unittest
from pathlib import Path

SCRIPT_PATH = Path(__file__).resolve().parent.parent / "scripts" / "annotate-evidence.py"
SPEC = importlib.util.spec_from_file_location("annotate_evidence", SCRIPT_PATH)
assert SPEC and SPEC.loader
ae = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(ae)


class TestAnnotateEvidenceUnit(unittest.TestCase):
    def test_parse_pixel_and_percentage_boxes(self):
        label, coords, note = ae.parse_box("AC-1:10,20,300,200:Badge aligned", 1000, 800)
        self.assertEqual(label, "AC-1")
        self.assertEqual(coords, (10, 20, 300, 200))
        self.assertEqual(note, "Badge aligned")

        label2, coords2, note2 = ae.parse_box("AC-2:10%,25%,60%,75%", 1000, 800)
        self.assertEqual(label2, "AC-2")
        self.assertEqual(coords2, (100, 200, 600, 600))
        self.assertEqual(note2, "")

    def test_reject_invalid_and_degenerate_boxes(self):
        bad_specs = [
            "AC-1:300,20,100,200",     # x1 > x2
            "AC-1:10,200,100,200",     # y1 == y2
            "AC-1:-5,10,100,100",      # negative pixel
            "AC-1:10,10,1200,100",     # x2 > img_width
            "AC-1:10%,10%,105%,50%",   # > 100%
            ":10,10,50,50",            # empty label
            "AC-1:10,10,50",           # only 3 coords
        ]
        for spec in bad_specs:
            with self.assertRaises(ValueError, msg=f"Should reject {spec}"):
                ae.parse_box(spec, 1000, 800)

    def test_end_to_end_image_annotation_preserves_dimensions(self):
        try:
            from PIL import Image
        except ImportError:
            self.skipTest("Pillow not installed")

        with tempfile.TemporaryDirectory() as tmp:
            raw = Path(tmp) / "raw.png"
            out = Path(tmp) / "annotated.png"
            Image.new("RGB", (1440, 900), "#0f172a").save(raw)
            w, h = ae.annotate_image(
                raw,
                out,
                ["AC-1:5%,10%,45%,40%:Header KPI", "AC-2:800,100,1420,880:Right Drawer"],
            )
            self.assertEqual((w, h), (1440, 900))
            self.assertTrue(out.exists())
            with Image.open(out) as result:
                self.assertEqual(result.size, (1440, 900))


class TestAnnotateEvidenceGeometricInvariants(unittest.TestCase):
    def test_invariant_label_pill_always_within_canvas_bounds(self):
        """Property test (300 trials): label pill must NEVER clip outside [0, W] x [0, H]."""
        rng = random.Random(777)
        for _ in range(300):
            img_w = rng.randint(100, 3000)
            img_h = rng.randint(100, 2000)
            x1 = rng.randint(0, img_w - 2)
            x2 = rng.randint(x1 + 1, img_w)
            y1 = rng.randint(0, img_h - 2)
            y2 = rng.randint(y1 + 1, img_h)
            tw = rng.randint(10, min(800, img_w))
            th = rng.randint(10, min(200, img_h))
            pad = rng.randint(2, 20)

            tx1, ty1, tx2, ty2 = ae.compute_label_rect((x1, y1, x2, y2), tw, th, pad, img_w, img_h)
            self.assertGreaterEqual(tx1, 0)
            self.assertGreaterEqual(ty1, 0)
            self.assertLessEqual(tx2, img_w)
            self.assertLessEqual(ty2, img_h)
            self.assertLessEqual(tx1, tx2)
            self.assertLessEqual(ty1, ty2)


if __name__ == "__main__":
    unittest.main()
