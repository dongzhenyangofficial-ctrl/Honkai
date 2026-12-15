"""Synthetic translation and rejection checks; no game/session needed."""
import importlib.util
from pathlib import Path
import json
import subprocess
import sys
import tempfile
import unittest

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("minimap_motion", ROOT / "scripts/exploration-minimap-motion.py")
MOTION = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MOTION)


def terrain():
    image = Image.new("RGB", (160, 160), (27, 32, 40))
    draw = ImageDraw.Draw(image)
    draw.line([(29, 55), (53, 55), (53, 28), (91, 28), (91, 42), (119, 42), (119, 70)], fill=(170, 174, 179), width=2)
    draw.line([(28, 88), (40, 88), (40, 122), (94, 122), (94, 107), (121, 107), (121, 86)], fill=(170, 174, 179), width=2)
    draw.line([(65, 29), (65, 44), (74, 44)], fill=(185, 188, 190), width=2)
    return image


def shifted(image, dx, dy):
    result = Image.new("RGB", image.size, (27, 32, 40))
    result.paste(image, (dx, dy))
    return result


class MotionTests(unittest.TestCase):
    def test_translation_signs_and_north_up_gate(self):
        for dx, dy in ((6, -4), (-7, 5), (0, 6)):
            with self.subTest(shift=(dx, dy)):
                result = MOTION.estimate(terrain(), shifted(terrain(), dx, dy))
                self.assertEqual(result["status"], "accepted", result)
                self.assertEqual(result["terrain_shift_pixels"], {"dx": dx, "dy": dy})
                self.assertIsNone(result["player_shift_pixels"])
                north = MOTION.estimate(terrain(), shifted(terrain(), dx, dy), north_up_confirmed=True)
                self.assertEqual(north["player_shift_pixels"], {"dx": -dx, "dy": -dy})

    def test_blank_and_identical_rejected(self):
        self.assertEqual(MOTION.estimate(Image.new("RGB", (160, 160)), terrain())["reason"], "insufficient_pale_wall_edges")
        self.assertEqual(MOTION.estimate(terrain(), terrain())["reason"], "no_resolved_translation")

    def test_player_marker_and_hud_cannot_create_translation(self):
        first, second = terrain(), terrain()
        for image, points in ((first, [(80, 66), (75, 86), (91, 84)]), (second, [(69, 79), (85, 72), (85, 88)])):
            draw = ImageDraw.Draw(image)
            draw.polygon(points, fill="white")
            draw.rectangle((0, 0, 159, 159), outline="white", width=5)
        self.assertEqual(MOTION.estimate(first, second)["reason"], "no_resolved_translation")

    def test_rotation_scale_and_unrelated_rejected(self):
        rotated = terrain().rotate(14, resample=Image.Resampling.BILINEAR, fillcolor=(27, 32, 40))
        scaled = terrain().resize((184, 184), Image.Resampling.BILINEAR).crop((12, 12, 172, 172))
        unrelated = terrain().transpose(Image.Transpose.FLIP_LEFT_RIGHT)
        for current in (rotated, scaled, unrelated):
            self.assertEqual(MOTION.estimate(terrain(), current)["status"], "rejected")

    def test_boundary_and_out_of_range_rejected(self):
        self.assertEqual(MOTION.estimate(terrain(), shifted(terrain(), 16, 0))["reason"], "search_boundary_match")
        self.assertEqual(MOTION.estimate(terrain(), shifted(terrain(), 25, -21))["status"], "rejected")

    def test_repeated_geometry_ambiguous(self):
        image = Image.new("RGB", (160, 160), (27, 32, 40))
        draw = ImageDraw.Draw(image)
        for x in range(20, 142, 8):
            draw.line((x, 20, x, 140), fill=(180, 180, 180), width=2)
        result = MOTION.estimate(image, shifted(image, 4, 0))
        self.assertEqual(result["status"], "rejected")

    def test_invalid_input(self):
        with self.assertRaises(ValueError):
            MOTION.estimate(terrain(), Image.new("RGB", (150, 160)))
        for bound in (0, 65, True):
            with self.assertRaises(ValueError):
                MOTION.estimate(terrain(), terrain(), bound)

    def test_cli_persists_reviewable_result_and_protects_input(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            previous, current, output = [directory / name for name in ("previous.png", "current.png", "result.json")]
            terrain().save(previous)
            shifted(terrain(), -5, 4).save(current)
            command = [sys.executable, str(ROOT / "scripts/exploration-minimap-motion.py"),
                       "--previous", str(previous), "--current", str(current), "--output"]
            completed = subprocess.run(command + [str(output)], text=True, capture_output=True)
            self.assertEqual(completed.returncode, 0, completed.stderr)
            saved = json.loads(output.read_text(encoding="utf-8"))
            self.assertEqual(saved["terrain_shift_pixels"], {"dx": -5, "dy": 4})
            self.assertEqual(len(saved["input_sha256"]["previous"]), 64)
            original_bytes = previous.read_bytes()
            rejected = subprocess.run(command + [str(previous)], text=True, capture_output=True)
            self.assertNotEqual(rejected.returncode, 0)
            self.assertEqual(previous.read_bytes(), original_bytes)


if __name__ == "__main__":
    unittest.main()
