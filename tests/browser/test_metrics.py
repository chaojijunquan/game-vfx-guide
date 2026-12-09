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

        just_under = _solid(2, 2, (242, 242, 242))
        just_over = _solid(2, 2, (243, 243, 243))
        black2 = _solid(2, 2, (0, 0, 0))
        self.assertEqual(M.frame_metrics(just_under, black2, black2)["near_white_ratio"], 0)
        self.assertEqual(M.frame_metrics(just_over, black2, black2)["near_white_ratio"], 1)
        self.assertEqual(M.frame_metrics(_solid(2, 2, (242, 243, 243)), black2, black2)["near_white_ratio"], 0)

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

    def test_is_bright_branches(self):
        def parts(r, g, b):
            y = M._R601[r] + M._G601[g] + M._B601[b]
            if y > 255:
                y = 255
            mx = max(r, g, b)
            mn = min(r, g, b)
            luma = y >= M.BRIGHT_LUMA
            value = mx >= M.BRIGHT_VALUE_MIN
            sat = mx >= M.BRIGHT_SAT_VALUE_MIN and (mx - mn) * 20 > mx * M.SAT_NUM
            return luma, value, sat

        self.assertEqual(parts(200, 200, 200), (True, False, False))
        self.assertTrue(M.is_bright(200, 200, 200))
        self.assertEqual(parts(84, 84, 240), (False, True, False))
        self.assertTrue(M.is_bright(84, 84, 240))
        self.assertEqual(parts(200, 0, 0), (False, False, True))
        self.assertTrue(M.is_bright(200, 0, 0))
        self.assertEqual(parts(190, 190, 190), (False, False, False))
        self.assertFalse(M.is_bright(190, 190, 190))

    def test_expand_bbox(self):
        self.assertEqual(M.expand_bbox(0, 0, -1, -1, 960, 540), (0, 0, 960, 540))
        self.assertEqual(M.expand_bbox(0, 0, 959, 539, 960, 540), (0, 0, 960, 540))
        x, y, w, h = M.expand_bbox(100, 100, 100, 100, 960, 540)
        self.assertGreaterEqual(w, 240)
        self.assertGreaterEqual(h, 135)
        self.assertLessEqual(x, 100)
        self.assertLessEqual(y, 100)
        self.assertGreaterEqual(x + w, 101)
        self.assertGreaterEqual(y + h, 101)
        self.assertGreaterEqual(x, 0)
        self.assertGreaterEqual(y, 0)
        self.assertLessEqual(x + w, 960)
        self.assertLessEqual(y + h, 540)
        self.assertEqual(w * 9, h * 16)

    def test_expand_bbox_grows_twenty_percent(self):
        # 240×135 已是 16:9，且离画面边缘够远，外扩只乘 1.2。
        x, y, w, h = M.expand_bbox(200, 150, 439, 284, 960, 540)
        self.assertEqual((w, h), (288, 162))
        self.assertEqual(w * 9, h * 16)
        self.assertAlmostEqual(x + w / 2, (200 + 439) / 2, delta=1)
        self.assertAlmostEqual(y + h / 2, (150 + 284) / 2, delta=1)
        self.assertGreaterEqual(x, 0)
        self.assertLessEqual(x + w, 960)

    def test_expand_bbox_clamps_at_the_edge(self):
        x, y, w, h = M.expand_bbox(0, 200, 239, 334, 960, 540)
        self.assertEqual(x, 0)
        self.assertEqual((w, h), (288, 162))
        self.assertGreaterEqual(y, 0)
        self.assertLessEqual(y + h, 540)
        self.assertLessEqual(x + w, 960)

    def test_body_bbox_keeps_the_hot_core(self):
        base = _solid(32, 32, (0, 0, 0))
        cur = _solid(32, 32, (30, 0, 0))
        px = cur.load()
        for y in range(12, 20):
            for x in range(12, 20):
                px[x, y] = (255, 255, 255)
        m = M.frame_metrics(cur, base, base)
        self.assertEqual(m["bbox"], (0, 0, 31, 31))
        box = m["body_bbox"]
        self.assertGreaterEqual(box[0], 12)
        self.assertGreaterEqual(box[1], 12)
        self.assertLessEqual(box[2], 19)
        self.assertLessEqual(box[3], 19)

    def test_body_bbox_ignores_isolated_bright_sparks(self):
        # p2-notes §8.9 第 12 条：弹道上几粒和主体一样亮的单像素火星，不能把近景裁框撑到半屏宽。
        base = _solid(64, 64, (0, 0, 0))
        cur = _solid(64, 64, (30, 0, 0))
        px = cur.load()
        for y in range(20, 30):
            for x in range(20, 30):
                px[x, y] = (255, 255, 255)
        for x, y in ((2, 2), (60, 5), (5, 60), (61, 61)):
            px[x, y] = (255, 255, 255)
        m = M.frame_metrics(cur, base, base)
        self.assertEqual(m["body_bbox"], (20, 20, 29, 29))

    def test_body_bbox_keeps_a_thin_streak_attached_to_the_core(self):
        # 连在本体上的细长火花线是本体的一部分（连通域面积算整块），照样进框。
        base = _solid(64, 64, (0, 0, 0))
        cur = _solid(64, 64, (30, 0, 0))
        px = cur.load()
        for y in range(20, 30):
            for x in range(20, 30):
                px[x, y] = (255, 255, 255)
        for x in range(30, 50):
            px[x, 25] = (255, 255, 255)
        m = M.frame_metrics(cur, base, base)
        self.assertEqual(m["body_bbox"], (20, 20, 49, 29))

    def test_body_bbox_with_only_specks_is_not_empty(self):
        # 只有几粒火星、没有成块本体时（蓄力早段）：保留最大的那几块，不把本体判成空。
        base = _solid(32, 32, (0, 0, 0))
        cur = base.copy()
        px = cur.load()
        px[4, 4] = (255, 255, 255)
        px[20, 9] = (255, 255, 255)
        m = M.frame_metrics(cur, base, base)
        self.assertEqual(m["body_bbox"], (4, 4, 20, 9))

    def test_body_components_filter(self):
        # 连通域过滤（8 邻接）：小于最大块 BODY_MIN_BLOB_FRAC、且小于 BODY_MIN_BLOB_PX 的块丢掉。
        big = {(x, y) for x in range(10) for y in range(10)}
        speck = {(40, 40)}
        diag = {(50, 50), (51, 51)}  # 斜着相邻也算一块
        kept = M.body_components(big | speck | diag)
        self.assertEqual(kept, big)
        # 只有零星小块时以最大那块（2 像素）为准：同样大的留下，更小的单像素丢掉
        self.assertEqual(M.body_components(speck | diag), diag)
        self.assertEqual(M.body_components(speck | {(5, 5)}), speck | {(5, 5)})
        self.assertEqual(M.body_components(set()), set())


    def test_static_frame_has_zero_shift(self):
        # 纯色块（天空）各个位移同分，不能取第一个就报 8 像素：排除无纹理块。
        sky = _solid(80, 80, (86, 99, 122))
        self.assertIsNone(M.patch_shift(sky, sky, 20, 20))
        # 上半天空、下半有纹理的静止画面：位移为 0。
        im = _checker(200, 140, top_solid=70)
        self.assertEqual(M.bg_shift(im, im.copy()), 0)
        # 全是纯色：没有可测的块，返回 None，不冒充 0。
        self.assertIsNone(M.bg_shift(sky, sky))

    def test_textured_patch_finds_the_shift(self):
        im = _checker(200, 140, top_solid=0)
        moved = Image.new("RGB", im.size, (0, 0, 0))
        moved.paste(im, (3, 0))
        self.assertEqual(M.patch_shift(im, moved, 60, 60), 3)

    def test_effect_pixel_count_matches_frame_metrics(self):
        base = _solid(10, 10, (10, 20, 30))
        cur = base.copy()
        px = cur.load()
        px[1, 1] = (10 + 25, 20, 30)   # 差 25：算
        px[2, 2] = (10, 20 + 24, 30)   # 差 24：不算
        px[3, 3] = (200, 200, 200)
        m = M.frame_metrics(cur, base, base)
        self.assertEqual(M.effect_pixel_count(cur, base), 2)
        self.assertEqual(M.effect_pixel_count(cur, base), round(m["effect_ratio"] * 100))
        self.assertEqual(M.effect_pixel_count(base, base), 0)


def _checker(w, h, top_solid=0):
    """确定性的灰度纹理（伪随机格子），上面 top_solid 行是纯色。"""
    im = Image.new("RGB", (w, h), (90, 90, 80))
    px = im.load()
    seed = 12345
    for y in range(top_solid, h):
        for x in range(w):
            seed = (seed * 1103515245 + 12345) & 0x7FFFFFFF
            v = 70 + (seed >> 16) % 50
            px[x, y] = (v, v, v - 8)
    return im


if __name__ == "__main__":
    unittest.main()
