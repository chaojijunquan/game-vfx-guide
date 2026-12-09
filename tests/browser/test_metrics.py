"""帧读数。合成图，不启浏览器。"""
from __future__ import annotations

import re
import unittest
from pathlib import Path

from PIL import Image

import _metrics as M


ROOT = Path(__file__).resolve().parents[2]


def _solid(w, h, rgb):
    return Image.new("RGB", (w, h), rgb)


def _num(text, key):
    found = re.search(rf"{key}[\"']?\s*[:=]\s*(-?\d+(?:\.\d+)?)", text)
    if not found:
        raise AssertionError(key)
    raw = found.group(1)
    return float(raw) if "." in raw else int(raw)


class MetricsTest(unittest.TestCase):
    def test_constants_match_probe_and_meters(self):
        probe = (ROOT / "skills" / "game-vfx-eval" / "scripts" / "vfx_probe.py").read_text(encoding="utf-8")
        meters = (ROOT / "code" / "threejs" / "meters.js").read_text(encoding="utf-8")
        pairs = {
            "bright_luma": M.BRIGHT_LUMA,
            "bright_value_min": M.BRIGHT_VALUE_MIN,
            "bright_sat_value_min": M.BRIGHT_SAT_VALUE_MIN,
            "bright_sat_min": M.BRIGHT_SAT_MIN,
        }
        for key, value in pairs.items():
            self.assertEqual(_num(probe, key), value)
            self.assertEqual(_num(meters, key), value)
        self.assertEqual(M.SAT_NUM, 13)
        self.assertIn("暂定，首批特效出图后校准", Path(M.__file__).read_text(encoding="utf-8"))

    def test_black_white_half_and_thresholds(self):
        black = _solid(8, 8, (0, 0, 0))
        white = _solid(8, 8, (255, 255, 255))
        black_m = M.frame_metrics(black, black, black)
        self.assertEqual(black_m["effect_ratio"], 0)
        self.assertEqual(black_m["bright_ratio"], 0)
        self.assertEqual(black_m["near_white_ratio"], 0)
        self.assertEqual(black_m["mean_rel_lum"], 0)
        self.assertEqual(black_m["delta_rel_lum"], 0)

        white_m = M.frame_metrics(white, black, black)
        self.assertEqual(white_m["effect_ratio"], 1)
        self.assertEqual(white_m["bright_ratio"], 1)
        self.assertEqual(white_m["near_white_ratio"], 1)
        self.assertAlmostEqual(white_m["mean_rel_lum"], 1, places=6)

        half = _solid(4, 2, (0, 0, 0))
        px = half.load()
        for y in range(2):
            px[0, y] = (255, 255, 255)
            px[1, y] = (255, 255, 255)
        half_m = M.frame_metrics(half, _solid(4, 2, (0, 0, 0)), _solid(4, 2, (0, 0, 0)))
        self.assertAlmostEqual(half_m["effect_ratio"], 0.5, places=6)
        self.assertAlmostEqual(half_m["bright_ratio"], 0.5, places=6)

        tint = _solid(2, 2, (242, 235, 225))
        tint_m = M.frame_metrics(tint, _solid(2, 2, (0, 0, 0)), _solid(2, 2, (0, 0, 0)))
        self.assertEqual(tint_m["effect_ratio"], 1)
        self.assertEqual(tint_m["near_white_ratio"], 0)
        self.assertEqual(tint_m["bright_ratio"], 1)
        self.assertTrue(M.is_bright(242, 235, 225))
        self.assertFalse(M.is_bright(0, 0, 0))

        base = _solid(2, 2, (0, 0, 0))
        d24 = base.copy()
        d24.load()[0, 0] = (24, 0, 0)
        d25 = base.copy()
        d25.load()[0, 0] = (25, 0, 0)
        self.assertEqual(M.frame_metrics(d24, base, base)["effect_ratio"], 0)
        self.assertAlmostEqual(M.frame_metrics(d25, base, base)["effect_ratio"], 1 / 4, places=6)
        self.assertEqual(M.frame_metrics(d25, base, base)["bright_ratio"], 0)
        self.assertEqual(M.frame_metrics(d25, base, base)["near_white_ratio"], 0)

    def test_blocks_brighter_than_previous(self):
        prev = _solid(32, 32, (0, 0, 0))
        cur = prev.copy()
        px = cur.load()
        for y in range(16):
            for x in range(16):
                px[x, y] = (255, 255, 255)
        m = M.frame_metrics(cur, prev, prev)
        self.assertAlmostEqual(m["blocks_brighter_ratio"], 0.25, places=6)
        self.assertAlmostEqual(m["delta_rel_lum"], 0.25, places=5)


if __name__ == "__main__":
    unittest.main()
