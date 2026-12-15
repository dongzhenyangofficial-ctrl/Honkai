"""Offline contracts: exact crop pixels, evidence provenance, feed ordering, HTTP confinement."""
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
import urllib.error
import urllib.request

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("observer", ROOT / "scripts" / "exploration-observer.py")
observer = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(observer)


def source(frame_id, scene="world"):
    return {"schema_version": 1, "frame_id": frame_id, "image": frame_id + ".png",
            "source_mode": "history", "capture_time": None, "session_label": "offline synthetic test",
            "scene_mode": scene, "capture_time_basis": "unknown historical time"}


def picture(path, size=(12, 10), offset=0):
    im = Image.new("RGB", size)
    im.putdata([((x + offset) % 256, y, x + y) for y in range(size[1]) for x in range(size[0])])
    im.save(path)
    return im


class ObserverTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.output = self.root / "output"
        observer.calibrate(self.output, [12, 10], [0, 2, 12, 6], [1, 2, 4, 3])

    def tearDown(self):
        self.temporary.cleanup()

    def frame(self, name, size=(12, 10), scene="world", offset=0):
        path = self.root / (name + ".png")
        image = picture(path, size, offset)
        return image, observer.update(path, self.output, source(name, scene))

    def test_exact_pixels_and_preserved_previous(self):
        image, first = self.frame("first")
        minimap = Image.open(self.output / first["current"]["files"]["minimap"])
        self.assertEqual(minimap.size, (4, 3))
        self.assertEqual(minimap.tobytes(), image.crop((1, 2, 5, 5)).tobytes())
        second_image, second = self.frame("second", offset=10)
        self.assertEqual(second["previous"], first["current"])
        self.assertEqual(Image.open(self.output / second["previous"]["files"]["original"]).tobytes(), image.tobytes())
        self.assertEqual(Image.open(self.output / second["current"]["files"]["world"]).tobytes(), second_image.crop((0, 2, 12, 8)).tobytes())
        self.assertIsNone(second["current"]["capture_time"])
        self.assertEqual(second["current"]["source_mode"], "history")

    def test_roi_validation_does_not_replace_calibration(self):
        before = (self.output / "calibration.json").read_bytes()
        for roi in ([0, 0, 0, 1], [-1, 0, 1, 1], [10, 0, 3, 1], [0, 8, 1, 3], [True, 0, 1, 1], [0.5, 0, 1, 1]):
            with self.subTest(roi=roi), self.assertRaises(ValueError):
                observer.calibrate(self.output, [12, 10], [0, 2, 12, 6], roi)
        self.assertEqual((self.output / "calibration.json").read_bytes(), before)

    def test_duplicate_pixels_and_original_evidence_bytes(self):
        self.frame("first")
        _, duplicate = self.frame("same-pixels-new-id")
        self.assertTrue(duplicate["current"]["matches_previous_pixels"])
        source_bytes = (self.root / "same-pixels-new-id.png").read_bytes()
        self.assertEqual((self.output / duplicate["current"]["files"]["original"]).read_bytes(), source_bytes)
        _, changed = self.frame("changed", offset=1)
        self.assertFalse(changed["current"]["matches_previous_pixels"])

    def test_cua_jpeg_bytes_with_png_name(self):
        path = self.root / "jpeg-capture.png"
        Image.new("RGB", (12, 10), "blue").save(path, format="JPEG")
        state = observer.update(path, self.output, source("jpeg-capture"))
        self.assertEqual(state["current"]["input_format"], "JPEG")
        self.assertTrue(state["current"]["files"]["original"].endswith(".jpg"))
        self.assertEqual((self.output / state["current"]["files"]["original"]).read_bytes(), path.read_bytes())

    def test_resolution_change_latches_invalidation(self):
        self.frame("initial")
        _, changed = self.frame("changed", (13, 10))
        self.assertFalse(changed["current"]["calibration"]["valid"])
        self.assertEqual(set(changed["current"]["files"]), {"original"})
        _, restored = self.frame("restored")
        self.assertFalse(restored["current"]["calibration"]["valid"])
        observer.calibrate(self.output, [12, 10], [0, 2, 12, 6], [1, 2, 4, 3])
        _, recalibrated = self.frame("recalibrated")
        self.assertTrue(recalibrated["current"]["crops_available"])

    def test_nonworld_frame_pauses_without_poisoning_geometry(self):
        for scene in ("menu", "map", "battle", "puzzle", "unknown"):
            _, state = self.frame(scene, scene=scene)
            self.assertTrue(state["current"]["calibration"]["valid"])
            self.assertFalse(state["current"]["crops_available"])
            self.assertEqual(set(state["current"]["files"]), {"original"})
        _, world = self.frame("back-to-world")
        self.assertTrue(world["current"]["crops_available"])

    def test_observed_requires_capture_evidence_and_preserves_basis(self):
        candidate = {**source("observed"), "source_mode": "observed"}
        with self.assertRaises(ValueError):
            observer.validate_source(candidate)
        candidate["capture_time"] = "2026-01-01T00:00:00"
        with self.assertRaises(ValueError):
            observer.validate_source(candidate)
        candidate.update(capture_time="2026-01-01T00:00:00Z", capture_started_at="2025-12-31T23:59:59Z", tab_id="2", capture_time_basis="CUA returned; cloud video time unknown")
        self.assertEqual(observer.validate_source(candidate)["capture_time_basis"], candidate["capture_time_basis"])
        with self.assertRaises(ValueError):
            observer.validate_source({**candidate, "image": "../observed.png"})
        with self.assertRaises(ValueError):
            observer.validate_source([])

    def test_ready_signal_feed_order_and_restart(self):
        feed = self.root / "feed"
        feed.mkdir()
        picture(feed / "001.png")
        self.assertEqual(observer.process_feed(feed, self.output), 0)
        observer.atomic_json(feed / "001.json", source("001"))
        # JSON alone must wait rather than permanently reject a pending producer.
        observer.atomic_json(feed / "002.json", source("002"))
        self.assertEqual(observer.process_feed(feed, self.output), 1)
        picture(feed / "002.png", offset=3)
        picture(feed / "003.png", offset=5)
        observer.atomic_json(feed / "003.json", source("003"))
        self.assertEqual(observer.process_feed(feed, self.output), 2)
        state = observer.read_json(self.output / "state.json")
        self.assertEqual(state["current"]["frame_id"], "003")
        self.assertEqual(state["previous"]["frame_id"], "002")
        self.assertEqual(observer.process_feed(feed, self.output), 0)
        self.assertEqual(observer.read_json(self.output / "state.json"), state)

    def test_http_read_only_and_traversal_rejection(self):
        self.frame("http")
        (self.root / "secret.txt").write_text("not served", encoding="utf-8")
        (self.output / "arbitrary.txt").write_text("not served", encoding="utf-8")
        process = subprocess.Popen(["node", str(ROOT / "scripts" / "exploration-viewer.cjs"), "--output", str(self.output), "--port", "0"], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        try:
            url = process.stdout.readline().strip().split()[-1]
            self.assertTrue(url.startswith("http://127.0.0.1:"), url)
            with urllib.request.urlopen(url + "state.json") as response:
                self.assertEqual(response.status, 200)
                self.assertEqual(response.headers["Cache-Control"], "no-store")
            requests = [("%2e%2e/secret.txt", "GET", 403), ("arbitrary.txt", "GET", 403), ("state.json", "POST", 405), ("frames/x/%2e%2e/state.json", "GET", 403), ("%5c..%5csecret.txt", "GET", 403)]
            for suffix, method, expected in requests:
                with self.subTest(suffix=suffix, method=method), self.assertRaises(urllib.error.HTTPError) as error:
                    urllib.request.urlopen(urllib.request.Request(url + suffix, method=method))
                self.assertEqual(error.exception.code, expected)
            try:
                (self.output / "frames" / "external").mkdir()
                (self.output / "frames" / "external" / "original.png").symlink_to(self.root / "secret.txt")
            except OSError:
                pass  # Windows may not grant symlink creation; traversal checks above still run.
            else:
                with self.assertRaises(urllib.error.HTTPError) as error:
                    urllib.request.urlopen(url + "frames/external/original.png")
                self.assertEqual(error.exception.code, 403)
        finally:
            process.terminate()
            process.communicate(timeout=5)


if __name__ == "__main__":
    unittest.main()
