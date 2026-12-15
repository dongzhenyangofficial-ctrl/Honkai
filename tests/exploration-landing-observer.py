"""Offline geometry/provenance regression tests; no browser or game connection."""
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("landing", ROOT / "scripts/exploration-landing-observer.py")
landing = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(landing)


class LandingTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)

    def tearDown(self):
        self.temp.cleanup()

    def frames(self):
        frames = []
        for i in range(3):
            path = self.root / f"{i}.png"
            image = Image.new("RGB", (320, 200), (i, 10, 20))
            image.save(path)
            frames.append({"image": path.name, "image_size": [320, 200],
                           "capture_time": f"2026-10-11T00:00:0{i}+00:00",
                           "capture_time_basis": "caller_screenshot_completion",
                           "session_id": "synthetic", "view_id": "fixed-view",
                           "foot": {"point": [150, 100], "width_px": 20},
                           "platform": {"id": "bridge-head", "top": [[80, 100], [220, 100]], "bottom": [[80, 140], [220, 140]]},
                           "obstacles": [], "jump_remaining": 3})
        return frames

    def run_frames(self, frames, settings=None):
        path = self.root / "annotations.json"
        path.write_text(json.dumps({"schema_version": 1, "frames": frames, "settings": settings or {}}), encoding="utf-8")
        return landing.analyze(path, self.root / "output")

    def test_camera_translation_preserves_relative_support(self):
        frames = self.frames()
        for i, frame in enumerate(frames):
            dx, dy = i * 15, i * 8
            frame["foot"]["point"] = [150 + dx, 100 + dy]
            for key in ("top", "bottom"):
                frame["platform"][key] = [[x + dx, y + dy] for x, y in frame["platform"][key]]
        result = self.run_frames(frames)
        self.assertEqual(result["evidence"]["status"], "landed_candidate")
        last = result["evidence"]["relative_motion"][-1]
        self.assertEqual(last["camera_translation_approx_px"], [30, 16])
        self.assertEqual(last["foot_relative_delta_px"], [0, 0])
        self.assertTrue((self.root / "output/frame-003.png").exists())

    def test_screen_stationary_foot_with_moving_platform_is_not_landed(self):
        frames = self.frames()
        for i, frame in enumerate(frames):
            frame["platform"]["top"] = [[80 + i * 10, 100], [220 + i * 10, 100]]
        result = self.run_frames(frames)
        self.assertEqual(result["evidence"]["status"], "unknown")
        self.assertIn("foot_motion_relative_to_platform", result["evidence"]["reasons"])

    def test_foot_center_inside_but_width_outside(self):
        frames = self.frames()
        for frame in frames:
            frame["foot"]["point"][0] = 85
        result = self.run_frames(frames)
        self.assertEqual(result["evidence"]["status"], "unknown")
        g = result["frames"][0]["geometry"]
        self.assertLess(g["left_safe_margin_px"], 0)
        self.assertFalse(g["foot_fully_inside_safe_zone"])

    def test_reencoded_identical_pixels_are_rejected(self):
        frames = self.frames()
        Image.open(self.root / "0.png").save(self.root / "2.png", compress_level=0)
        result = self.run_frames(frames)
        self.assertEqual(result["evidence"]["status"], "unknown")
        self.assertIn("repeated_pixel_frame", result["evidence"]["reasons"])

    def test_unknown_time_missing_foot_and_semantic_change(self):
        for field in ("capture_time", "capture_time_basis", "foot", "obstacles", "session_id", "view_id"):
            with self.subTest(field=field):
                frames = self.frames()
                frames[-1].pop(field)
                self.assertEqual(self.run_frames(frames)["evidence"]["status"], "unknown")
        frames = self.frames()
        frames[-1]["platform"]["id"] = "another-platform"
        self.assertIn("missing_or_changed_platform_id", self.run_frames(frames)["evidence"]["reasons"])
        frames = self.frames()
        frames[-1]["capture_time_basis"] = "unknown"
        self.assertIn("unknown_capture_time_or_basis", self.run_frames(frames)["evidence"]["reasons"])

    def test_annotations_bound_to_old_pixels_are_invalidated(self):
        frames = self.frames()
        frames[0]["expected_pixel_sha256"] = "old image hash"
        result = self.run_frames(frames)
        self.assertIsNone(result["frames"][0]["geometry"])
        self.assertIn("annotated_image_hash_mismatch", result["frames"][0]["reasons"])

    def test_size_mismatch_invalidates_old_annotation(self):
        frames = self.frames()
        Image.new("RGB", (640, 400), (3, 4, 5)).save(self.root / "2.png")
        result = self.run_frames(frames)
        self.assertEqual(result["evidence"]["status"], "unknown")
        self.assertIsNone(result["frames"][-1]["geometry"])
        self.assertIn("image_size_changed_reannotate", result["frames"][-1]["reasons"])
        frames[-1]["image_size"] = [640, 400]
        result = self.run_frames(frames)
        self.assertIn("image_dimensions_changed", result["evidence"]["reasons"])

    def test_same_size_camera_zoom_requires_recalibration(self):
        frames = self.frames()
        frames[-1]["platform"]["top"] = [[70, 100], [230, 100]]
        result = self.run_frames(frames)
        self.assertEqual(result["evidence"]["status"], "unknown")
        self.assertIn("platform_scale_or_projection_changed", result["evidence"]["reasons"])

    def test_out_of_bounds_and_nonfinite_rejected(self):
        for value in ([320, 100], [-1, 20], [float("nan"), 100]):
            with self.subTest(value=value):
                frames = self.frames()
                frames[0]["foot"]["point"] = value
                with self.assertRaises(ValueError):
                    self.run_frames(frames)
        frames = self.frames()
        frames[0]["platform"]["top"] = [[20, 200], [200, 200]]
        with self.assertRaises(ValueError):
            self.run_frames(frames)

    def test_near_bottom_risk_blocks_landing(self):
        frames = self.frames()
        for frame in frames:
            frame["obstacles"] = [{"id": "overhead-bottom", "kind": "platform_bottom", "boundary": [[120, 98], [180, 98]]}]
        result = self.run_frames(frames)
        self.assertIn("near_annotated_boundary", result["evidence"]["reasons"])
        risk = result["frames"][0]["geometry"]["boundaries"][0]
        self.assertEqual(risk["foot_clearance_px"], 2)
        self.assertEqual(result["evidence"]["status"], "unknown")

    def test_airborne_and_jump_reading_are_bounded(self):
        frames = self.frames()
        for i, frame in enumerate(frames):
            frame["foot"]["point"][1] = 70
            frame["jump_remaining"] = i
        result = self.run_frames(frames)
        self.assertEqual(result["evidence"]["status"], "airborne")
        self.assertEqual(result["evidence"]["jump_remaining_observation"], "increase_observed")
        frames[1]["capture_time"] = None
        result = self.run_frames(frames)
        self.assertEqual(result["evidence"]["status"], "unknown")
        self.assertEqual(result["evidence"]["jump_remaining_observation"], "unknown")

    def test_sloped_top_checks_entire_foot_width(self):
        frames = self.frames()
        for frame in frames:
            frame["foot"]["point"] = [150, 110]
            frame["foot"]["width_px"] = 80
            frame["platform"]["top"] = [[80, 100], [220, 120]]
        result = self.run_frames(frames)
        self.assertEqual(result["frames"][0]["geometry"]["gap_above_top_px"], 0)
        self.assertFalse(result["frames"][0]["geometry"]["near_top"])
        self.assertEqual(result["evidence"]["status"], "unknown")

    def test_time_order_and_time_basis_change_block_support(self):
        frames = self.frames()
        frames[-1]["capture_time"] = frames[0]["capture_time"]
        self.assertIn("capture_times_not_increasing", self.run_frames(frames)["evidence"]["reasons"])
        frames = self.frames()
        frames[-1]["capture_time_basis"] = "caller_capture_start"
        self.assertIn("capture_time_basis_changed", self.run_frames(frames)["evidence"]["reasons"])

    def test_insufficient_or_sparse_frames_never_claim_support(self):
        frames = self.frames()
        self.assertEqual(self.run_frames(frames[:1])["evidence"]["status"], "unknown")
        frames[-1]["capture_time"] = "2026-10-11T00:00:20+00:00"
        self.assertIn("capture_gap_too_large", self.run_frames(frames)["evidence"]["reasons"])
        with self.assertRaises(ValueError):
            self.run_frames(frames, {"min_frames": 2})

    def test_cli_writes_report_and_does_not_overwrite_input(self):
        frames = self.frames()
        self.run_frames(frames)
        result = subprocess.run([sys.executable, str(ROOT / "scripts/exploration-landing-observer.py"),
                                 str(self.root / "annotations.json"), "--output", str(self.root / "cli")],
                                capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads((self.root / "cli/report.json").read_text())
        self.assertEqual(report["evidence"]["status"], "landed_candidate")
        self.assertNotIn("_time", report["frames"][0])
        frames[0]["image"] = "frame-001.png"
        Image.new("RGB", (320, 200)).save(self.root / "frame-001.png")
        (self.root / "annotations.json").write_text(json.dumps({"schema_version": 1, "frames": frames}))
        with self.assertRaises(ValueError):
            landing.analyze(self.root / "annotations.json", self.root)


if __name__ == "__main__":
    unittest.main()
