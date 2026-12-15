#!/usr/bin/env python3
"""Offline, manually annotated screen geometry. Never captures or controls a game."""
import argparse
from datetime import datetime
import hashlib
import json
import math
from pathlib import Path

from PIL import Image, ImageDraw


DEFAULTS = {
    "top_tolerance_px": 4.0, "stable_tolerance_px": 3.0,
    "safe_inset_px": 4.0, "boundary_risk_px": 12.0,
    "min_frames": 3, "min_span_seconds": 0.2, "max_gap_seconds": 3.0,
    "scale_tolerance_fraction": 0.03,
}


def number(value, label, minimum=None):
    if type(value) not in (int, float) or not math.isfinite(value):
        raise ValueError(f"{label}: expected finite number")
    if minimum is not None and value < minimum:
        raise ValueError(f"{label}: must be >= {minimum}")
    return float(value)


def point(value, size, label):
    if not isinstance(value, list) or len(value) != 2:
        raise ValueError(f"{label}: expected [x,y]")
    x, y = [number(n, label) for n in value]
    if not (0 <= x < size[0] and 0 <= y < size[1]):
        raise ValueError(f"{label}: outside image bounds")
    return [x, y]


def line(value, size, label):
    if not isinstance(value, list) or len(value) != 2:
        raise ValueError(f"{label}: expected two endpoints")
    a, b = [point(p, size, label) for p in value]
    if a == b:
        raise ValueError(f"{label}: endpoints must differ")
    return [a, b]


def timestamp(value):
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError("capture_time: expected timezone-aware ISO8601 or null")
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as error:
        raise ValueError("capture_time: invalid ISO8601") from error
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        raise ValueError("capture_time: timezone required")
    return parsed.timestamp()


def segment_distance(p, edge):
    a, b = edge
    dx, dy = b[0] - a[0], b[1] - a[1]
    t = max(0, min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)))
    return math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy)


def frame_geometry(frame, base, settings):
    if not isinstance(frame, dict) or not isinstance(frame.get("image"), str):
        raise ValueError("frame requires local image path")
    path = (base / frame["image"]).resolve()
    with Image.open(path) as loaded:
        image = loaded.convert("RGB")
    size = list(image.size)
    digest = hashlib.sha256(bytes(str(image.size), "ascii") + image.tobytes()).hexdigest()
    result = {
        "image": str(path), "image_size": size, "pixel_sha256": digest,
        "capture_time": frame.get("capture_time"),
        "capture_time_basis": frame.get("capture_time_basis"),
        "session_id": frame.get("session_id"), "view_id": frame.get("view_id"),
        "platform_id": None, "status": "unknown", "reasons": [], "geometry": None,
        "jump_remaining": frame.get("jump_remaining"),
    }
    result["_time"] = timestamp(frame.get("capture_time"))
    if result["jump_remaining"] is not None:
        value = result["jump_remaining"]
        if type(value) is not int or value < 0:
            raise ValueError("jump_remaining: expected nonnegative manually read integer")
    declared = frame.get("image_size")
    if (not isinstance(declared, list) or len(declared) != 2
            or any(type(n) is not int or n <= 0 for n in declared)):
        result["reasons"].append("missing_image_size_calibration")
        return result, image
    if declared != size:
        result["reasons"].append("image_size_changed_reannotate")
        return result, image
    if frame.get("expected_pixel_sha256") is not None and frame["expected_pixel_sha256"] != digest:
        result["reasons"].append("annotated_image_hash_mismatch")
        return result, image
    foot, platform = frame.get("foot"), frame.get("platform")
    if not isinstance(foot, dict) or not isinstance(platform, dict):
        result["reasons"].append("missing_foot_or_platform_annotation")
        return result, image
    if not isinstance(platform.get("id"), str) or not platform["id"].strip():
        result["reasons"].append("missing_platform_semantic_id")
        return result, image
    result["platform_id"] = platform["id"]
    p = point(foot.get("point"), size, "foot.point")
    width = number(foot.get("width_px"), "foot.width_px", 0.001)
    if p[0] - width / 2 < 0 or p[0] + width / 2 >= size[0]:
        raise ValueError("foot width extends outside image bounds")
    top = sorted(line(platform.get("top"), size, "platform.top"))
    left, right = top
    span = right[0] - left[0]
    if span <= 0:
        raise ValueError("platform.top must have nonzero horizontal span")
    inset = number(platform.get("safe_inset_px", settings["safe_inset_px"]), "safe_inset_px", 0)
    if inset * 2 >= span:
        raise ValueError("safe inset leaves no horizontal safe zone")
    safe = [left[0] + inset, right[0] - inset]
    footprint = [p[0] - width / 2, p[0] + width / 2]
    top_y = left[1] + (p[0] - left[0]) / span * (right[1] - left[1])
    gap = top_y - p[1]  # screen y grows down; positive means above top
    edge_gaps = [left[1] + (x - left[0]) / span * (right[1] - left[1]) - p[1] for x in footprint]
    inside = footprint[0] >= safe[0] and footprint[1] <= safe[1]
    near = max(abs(g) for g in edge_gaps) <= settings["top_tolerance_px"]
    boundaries = []
    if "obstacles" not in frame:
        result["reasons"].append("obstacle_annotations_not_reviewed")
    raw_boundaries = frame.get("obstacles", [])
    if not isinstance(raw_boundaries, list):
        raise ValueError("obstacles must be a list of annotated boundaries")
    if platform.get("bottom") is not None:
        raw_boundaries = raw_boundaries + [{"id": platform["id"] + ":bottom", "kind": "platform_bottom", "boundary": platform["bottom"]}]
    for index, boundary in enumerate(raw_boundaries):
        if not isinstance(boundary, dict) or not isinstance(boundary.get("id"), str):
            raise ValueError("boundary requires textual id")
        edge = line(boundary.get("boundary"), size, f"obstacles[{index}].boundary")
        # A foot-width screen segment is only an approximate clearance model.
        foot_edge = [[footprint[0], p[1]], [footprint[1], p[1]]]
        distance = min([segment_distance([x, p[1]], edge) for x in [*footprint, p[0]]]
                       + [segment_distance(endpoint, foot_edge) for endpoint in edge])
        # Crossing projected segments has zero clearance even between these samples.
        if min(a[0] for a in edge) <= footprint[1] and max(a[0] for a in edge) >= footprint[0]:
            if min(a[1] for a in edge) <= p[1] <= max(a[1] for a in edge):
                if edge[0][1] != edge[1][1]:
                    cross_x = edge[0][0] + (p[1] - edge[0][1]) * (edge[1][0] - edge[0][0]) / (edge[1][1] - edge[0][1])
                    if footprint[0] <= cross_x <= footprint[1]:
                        distance = 0.0
                elif edge[0][1] == p[1]:
                    distance = 0.0
        boundaries.append({"id": boundary["id"], "kind": boundary.get("kind", "unknown"),
                           "boundary": edge, "foot_clearance_px": distance,
                           "near_risk": distance <= settings["boundary_risk_px"]})
    result["geometry"] = {
        "foot": p, "foot_width_px": width, "footprint_x": footprint,
        "platform_top": top, "platform_span_px": span, "safe_x": safe,
        "top_y_at_foot_x": top_y, "gap_above_top_px": gap,
        "left_safe_margin_px": footprint[0] - safe[0],
        "right_safe_margin_px": safe[1] - footprint[1],
        "foot_fully_inside_safe_zone": inside, "near_top": near,
        "relative_x_fraction": (p[0] - left[0]) / span,
        "relative_gap_fraction": gap / span,
        "boundaries": boundaries,
    }
    if min(edge_gaps) > settings["top_tolerance_px"] and inside:
        result["status"] = "airborne"
        result["reasons"].append("annotated_foot_above_target_top")
    if not inside:
        result["reasons"].append("foot_outside_horizontal_safe_zone")
    if any(b["near_risk"] for b in boundaries):
        result["reasons"].append("near_annotated_boundary")
    return result, image


def temporal_evidence(frames, settings):
    window = frames[-settings["min_frames"]:]
    reasons = []
    if len(window) < settings["min_frames"]:
        reasons.append("insufficient_frames")
    if any(f["geometry"] is None for f in window):
        reasons.append("missing_or_invalid_geometry")
    if any("obstacle_annotations_not_reviewed" in f["reasons"] for f in window):
        reasons.append("obstacle_annotations_not_reviewed")
    if len({f["pixel_sha256"] for f in window}) < len(window):
        reasons.append("repeated_pixel_frame")
    for field in ("platform_id", "session_id", "view_id"):
        values = [f[field] for f in window]
        if any(not isinstance(v, str) or not v.strip() for v in values) or len(set(values)) != 1:
            reasons.append("missing_or_changed_" + field)
    if len({tuple(f["image_size"]) for f in window}) != 1:
        reasons.append("image_dimensions_changed")
    times = [f["_time"] for f in window]
    span_seconds = None
    if any(t is None for t in times) or any(f["capture_time_basis"] not in ("caller_screenshot_completion", "caller_capture_start") for f in window):
        reasons.append("unknown_capture_time_or_basis")
    else:
        if len({f["capture_time_basis"] for f in window}) != 1:
            reasons.append("capture_time_basis_changed")
        gaps = [b - a for a, b in zip(times, times[1:])]
        span_seconds = times[-1] - times[0]
        if any(g <= 0 for g in gaps):
            reasons.append("capture_times_not_increasing")
        if any(g > settings["max_gap_seconds"] for g in gaps):
            reasons.append("capture_gap_too_large")
        if span_seconds < settings["min_span_seconds"]:
            reasons.append("capture_span_too_short")
    motion = []
    if all(f["geometry"] is not None for f in window):
        first = window[0]["geometry"]
        spans = [f["geometry"]["platform_span_px"] for f in window]
        # Scale or projection change needs new calibration; normalizing would hide it.
        if max(spans) / min(spans) - 1 > settings["scale_tolerance_fraction"]:
            reasons.append("platform_scale_or_projection_changed")
        vectors = [(g["platform_top"][1][0] - g["platform_top"][0][0], g["platform_top"][1][1] - g["platform_top"][0][1]) for g in [f["geometry"] for f in window]]
        if any(math.hypot(v[0] - vectors[0][0], v[1] - vectors[0][1]) > settings["stable_tolerance_px"] for v in vectors):
            reasons.append("platform_shape_or_projection_changed")
        xs = [f["geometry"]["relative_x_fraction"] * spans[0] for f in window]
        ys = [f["geometry"]["relative_gap_fraction"] * spans[0] for f in window]
        if max(xs) - min(xs) > settings["stable_tolerance_px"] or max(ys) - min(ys) > settings["stable_tolerance_px"]:
            reasons.append("foot_motion_relative_to_platform")
        for frame in window:
            g = frame["geometry"]
            motion.append({"camera_translation_approx_px": [g["platform_top"][0][i] - first["platform_top"][0][i] for i in (0, 1)],
                           "foot_relative_delta_px": [(g["relative_x_fraction"] - first["relative_x_fraction"]) * spans[0],
                                                     (g["relative_gap_fraction"] - first["relative_gap_fraction"]) * spans[0]]})
        if any(not f["geometry"]["near_top"] or not f["geometry"]["foot_fully_inside_safe_zone"] for f in window):
            reasons.append("not_all_feet_near_top_and_inside_safe_zone")
        if any(any(b["near_risk"] for b in f["geometry"]["boundaries"]) for f in window):
            reasons.append("near_annotated_boundary")
    status = "landed_candidate" if not reasons else "unknown"
    # Missing freshness/time/session evidence always dominates a geometric airborne hint.
    provenance_blocks = [r for r in reasons if r not in ("not_all_feet_near_top_and_inside_safe_zone", "foot_motion_relative_to_platform", "near_annotated_boundary")]
    if not provenance_blocks and frames[-1]["status"] == "airborne":
        status = "airborne"
    recovered = "unknown"
    if not provenance_blocks and all(f["jump_remaining"] is not None for f in window):
        recovered = "increase_observed" if any(b["jump_remaining"] > a["jump_remaining"] for a, b in zip(window, window[1:])) else "no_increase_observed"
    return {"status": status, "reasons": reasons, "window_frame_count": len(window),
            "capture_span_seconds": span_seconds, "relative_motion": motion,
            "jump_remaining_observation": recovered,
            "final_confirmation": "Caller must verify stable support, jump reset and actual reward in the game. Capture times are caller declarations, not video timestamps."}


def render(image, frame, output):
    draw = ImageDraw.Draw(image)
    g = frame["geometry"]
    if g:
        draw.line([tuple(p) for p in g["platform_top"]], fill="#38e7b6", width=3)
        y = g["top_y_at_foot_x"]
        draw.line([(g["safe_x"][0], y), (g["safe_x"][1], y)], fill="#ffee44", width=2)
        p = g["foot"]
        draw.ellipse((p[0] - 4, p[1] - 4, p[0] + 4, p[1] + 4), fill="#ff60ca")
        draw.line([(g["footprint_x"][0], p[1]), (g["footprint_x"][1], p[1])], fill="#ff60ca", width=3)
        draw.line([tuple(p), (p[0], y)], fill="white", width=2)
        for edge in g["boundaries"]:
            draw.line([tuple(p) for p in edge["boundary"]], fill="#ff5555", width=3)
        text = f"MANUAL APPROX | {frame['status']} | gap above top: {g['gap_above_top_px']:.1f}px | margins: {g['left_safe_margin_px']:.1f}/{g['right_safe_margin_px']:.1f}px"
    else:
        text = "MANUAL APPROX | unknown | " + ", ".join(frame["reasons"])
    draw.rectangle((0, 0, image.width, 24), fill="black")
    draw.text((5, 5), text, fill="white")
    image.save(output)


def analyze(annotation_path, output_dir):
    annotation_path, output_dir = Path(annotation_path).resolve(), Path(output_dir).resolve()
    config = json.loads(annotation_path.read_text(encoding="utf-8-sig"))
    if not isinstance(config, dict) or config.get("schema_version") != 1 or not isinstance(config.get("frames"), list) or not config["frames"]:
        raise ValueError("schema_version 1 and nonempty frames required")
    settings = dict(DEFAULTS)
    if not isinstance(config.get("settings", {}), dict):
        raise ValueError("settings must be an object")
    for key, value in config.get("settings", {}).items():
        if key not in settings:
            raise ValueError(f"unknown setting: {key}")
        settings[key] = number(value, key, 0)
    if type(settings["min_frames"]) is float:
        if not settings["min_frames"].is_integer():
            raise ValueError("min_frames must be an integer")
        settings["min_frames"] = int(settings["min_frames"])
    if settings["min_frames"] < 3:
        raise ValueError("min_frames must be >= 3")
    frames, images = [], []
    for item in config["frames"]:
        frame, image = frame_geometry(item, annotation_path.parent, settings)
        frames.append(frame)
        images.append(image)
    evidence = temporal_evidence(frames, settings)
    inputs = {annotation_path, *(Path(f["image"]) for f in frames)}
    outputs = {output_dir / "report.json", *(output_dir / f"frame-{i + 1:03d}.png" for i in range(len(frames)))}
    if inputs & outputs:
        raise ValueError("output would overwrite an input image or annotation")
    output_dir.mkdir(parents=True, exist_ok=True)
    for index, (frame, image) in enumerate(zip(frames, images)):
        frame.pop("_time")
        frame["annotated_image"] = f"frame-{index + 1:03d}.png"
        render(image, frame, output_dir / frame["annotated_image"])
    result = {"schema_version": 1, "annotation_source": str(annotation_path),
              "mode": "offline_manual_screen_geometry", "settings": settings,
              "frames": frames, "evidence": evidence,
              "limitations": ["No automatic character/platform detection", "Screen projection only; no exact collision body or depth",
                              "No game input, resource use, live freshness verification or reward verification"]}
    (output_dir / "report.json").write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("annotation", help="local JSON; image paths relative to this JSON")
    parser.add_argument("--output", required=True, help="directory for annotated PNGs and report.json")
    args = parser.parse_args()
    try:
        result = analyze(args.annotation, args.output)
    except (ValueError, OSError, KeyError, TypeError) as error:
        parser.exit(2, f"error: {error}\n")
    print(json.dumps(result["evidence"], ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
