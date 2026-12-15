"""Read-only, bounded translation estimate for two already cropped minimaps.

Pale high-contrast pixels inside an annulus are evidence, not game coordinates.
No capture, controller, network, or asset interface is used.
"""
import argparse
import hashlib
import json
import math
from pathlib import Path

from PIL import Image


def wall_edges(image):
    image = image.convert("RGB")
    width, height = image.size
    pixels = image.load()
    cx, cy = (width - 1) / 2, (height - 1) / 2
    radius = min(width, height)
    valid, edges = set(), set()
    for y in range(1, height - 1):
        for x in range(1, width - 1):
            distance = math.hypot(x - cx, y - cy)
            # Ignore the player/cone and circular HUD rim even if pale.
            if not radius * .19 < distance < radius * .43:
                continue
            valid.add((x, y))
            rgb = pixels[x, y]
            brightness = sum(rgb) / 3
            if brightness < 140 or max(rgb) - min(rgb) > 42:
                continue
            contrast = max(abs(brightness - sum(pixels[x + dx, y + dy]) / 3)
                           for dx, dy in ((-1, 0), (1, 0), (0, -1), (0, 1)))
            if contrast >= 25:
                edges.add((x, y))
    return edges, valid


def expand(points):
    return {(x + dx, y + dy) for x, y in points
            for dx in (-1, 0, 1) for dy in (-1, 0, 1)}


def estimate(previous, current, max_shift=16, north_up_confirmed=False):
    if isinstance(max_shift, bool) or not isinstance(max_shift, int) or not 1 <= max_shift <= 64:
        raise ValueError("max_shift must be an integer from 1 to 64")
    if previous.size != current.size:
        raise ValueError("minimap dimensions differ; recalibrate before comparing")
    if min(previous.size) < 48 or max_shift >= min(previous.size) * .25:
        raise ValueError("crop too small for the requested search range")
    first, mask = wall_edges(previous)
    second, _ = wall_edges(current)
    result = {
        "schema_version": 1, "status": "rejected", "reason": None,
        "terrain_shift_pixels": None, "player_shift_pixels": None,
        "north_up_confirmed": bool(north_up_confirmed), "confidence": 0.0,
        "evidence": {"previous_edges": len(first), "current_edges": len(second)},
        "interpretation": "Image translation only; no absolute location, world distance, or collision inference",
    }
    if min(len(first), len(second)) < 30:
        result["reason"] = "insufficient_pale_wall_edges"
        return result
    first_expanded, second_expanded = expand(first), expand(second)
    candidates = []
    for dy in range(-max_shift, max_shift + 1):
        for dx in range(-max_shift, max_shift + 1):
            # Only score pixels visible outside both masks. Do not reward
            # translation into the excluded center or out of the crop.
            a = {(x, y) for x, y in first if (x + dx, y + dy) in mask}
            b = {(x - dx, y - dy) for x, y in second if (x - dx, y - dy) in mask}
            coverage = min(len(a) / len(first), len(b) / len(second))
            if min(len(a), len(b)) < 30 or coverage < .55:
                continue
            exact = 2 * len(a & b) / (len(a) + len(b))
            tolerant = (sum((x + dx, y + dy) in second_expanded for x, y in a)
                        + sum((x, y) in first_expanded for x, y in b)) / (len(a) + len(b))
            score = .65 * tolerant + .35 * exact
            candidates.append((score, dx, dy, exact, tolerant, coverage, len(a & b)))
    if not candidates:
        result["reason"] = "insufficient_shared_wall_edges"
        return result
    candidates.sort(reverse=True)
    best = candidates[0]
    score, dx, dy, exact, tolerant, coverage, support = best
    alternate = max((row[0] for row in candidates
                     if max(abs(row[1] - dx), abs(row[2] - dy)) >= 3), default=0)
    margin = score - alternate
    result["evidence"].update({
        "best_candidate_pixels": {"dx": dx, "dy": dy},
        "match_score": round(score, 4), "exact_edge_overlap": round(exact, 4),
        "tolerant_edge_overlap": round(tolerant, 4), "shared_coverage": round(coverage, 4),
        "exact_support_pixels": support, "alternate_score": round(alternate, 4),
        "peak_margin": round(margin, 4), "max_shift": max_shift,
    })
    if abs(dx) == max_shift or abs(dy) == max_shift:
        result["reason"] = "search_boundary_match"
    elif score < .78 or exact < .48 or support < 30:
        result["reason"] = "weak_translation_match"
    elif margin < .045:
        result["reason"] = "ambiguous_translation_match"
    elif dx == 0 and dy == 0:
        result["reason"] = "no_resolved_translation"
    else:
        result["status"] = "accepted"
        result["reason"] = "consistent_pale_wall_translation"
        result["terrain_shift_pixels"] = {"dx": dx, "dy": dy}
        if north_up_confirmed:
            result["player_shift_pixels"] = {"dx": -dx, "dy": -dy}
        # A heuristic quality indicator, never a probability of real movement.
        result["confidence"] = round(min(score, margin / .15, coverage), 4)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--previous", required=True, type=Path)
    parser.add_argument("--current", required=True, type=Path)
    parser.add_argument("--max-shift", default=16, type=int)
    parser.add_argument("--north-up-confirmed", action="store_true",
                        help="Caller has independently verified fixed north-up map orientation")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if args.output and args.output.resolve() in (args.previous.resolve(), args.current.resolve()):
        parser.error("output must not overwrite an input image")
    try:
        with Image.open(args.previous) as previous, Image.open(args.current) as current:
            result = estimate(previous, current, args.max_shift, args.north_up_confirmed)
    except (ValueError, OSError) as error:
        parser.error(str(error))
    result["inputs"] = {"previous": str(args.previous.resolve()), "current": str(args.current.resolve())}
    result["input_sha256"] = {
        "previous": hashlib.sha256(args.previous.read_bytes()).hexdigest(),
        "current": hashlib.sha256(args.current.read_bytes()).hexdigest(),
    }
    serialized = json.dumps(result, ensure_ascii=False, indent=2) + "\n"
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(serialized, encoding="utf-8")
    print(serialized, end="")


if __name__ == "__main__":
    main()
