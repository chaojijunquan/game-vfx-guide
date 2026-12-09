"""detail.png 按阶段分三段裁切：冲击窗之前 / 之中 / 之后。不启浏览器。"""
from __future__ import annotations

import copy
import unittest

from PIL import Image

from contact_sheet import (
    CROP_WIDE, DETAIL_CELL, DETAIL_MAX_ROWS, DETAIL_SIZE, FRAME_H, FRAME_W, PRE_IMPACT_MIN_BODY, PRE_IMPACT_MIN_FRAMES, _detail,
    crop_ratio, detail_grid, detail_segments, frame_phases, segment_crops, segment_problems,
)
from _metrics import expand_bbox

# 实测 D1 seed2-scene 各帧本体框的形状：预兆帧本体在画面左下角，冲击窗在中间，余韵的烟更高更宽。
# 20 帧分配（P2C-ENG-1 E0）：预兆 4 帧 + 冲击窗 8 帧 + 消散 8 帧。
BODIES = [None, (2, 480, 7, 486), (3, 470, 9, 486), (5, 460, 12, 486)] + [(400, 206, 506, 365)] * 8 \
    + [(409, 202, 506, 370)] * 2 \
    + [(348, 133, 528, 376), (393, 92, 542, 407), (420, 340, 502, 382), (430, 340, 500, 380)] \
    + [(469, 351, 475, 355), None]


def _metrics_list(bodies=BODIES):
    # 被照亮的地面让「任何差异」框满整帧；裁框只看本体。
    return [{"bbox": (0, 0, 959, 539), "body_bbox": b} for b in bodies]


def _inside(b, crop):
    x, y, w, h = crop
    return x <= b[0] and y <= b[1] and b[2] < x + w and b[3] < y + h


def _manifest(demo="D1"):
    phases = frame_phases(1.0, 20)
    segs = segment_crops(_metrics_list(), phases)
    return {
        "demo": demo,
        "impactIndices": list(range(4, 12)),
        "detailSegments": segs,
        "frames": [{"index": i, "body_bbox": list(b) if b else None} for i, b in enumerate(BODIES)],
    }


class DetailSegmentsTest(unittest.TestCase):
    def test_segments_split_at_the_impact_window(self):
        segs = detail_segments(frame_phases(1.0, 20))
        self.assertEqual([name for name, _ in segs], ["pre", "impact", "post"])
        self.assertEqual(segs[0][1], [0, 1, 2, 3])
        self.assertEqual(segs[1][1], list(range(4, 12)))
        self.assertEqual(segs[2][1], list(range(12, 20)))
        # 没有命中时间：冲击条是均匀序列里另取的 8 帧，跨度覆盖全部帧，三段仍然覆盖全部 20 帧。
        flat = [i for _, frames in detail_segments(frame_phases(None, 20)) for i in frames]
        self.assertEqual(flat, list(range(20)))

    def test_each_segment_has_its_own_body_crop(self):
        segs = segment_crops(_metrics_list(), frame_phases(1.0, 20))
        by = {s["name"]: s for s in segs}
        self.assertEqual(tuple(by["pre"]["crop"]), expand_bbox(2, 460, 12, 486, FRAME_W, FRAME_H))
        self.assertEqual(tuple(by["impact"]["crop"]), expand_bbox(400, 206, 506, 365, FRAME_W, FRAME_H))
        self.assertEqual(tuple(by["post"]["crop"]), expand_bbox(348, 92, 542, 407, FRAME_W, FRAME_H))
        # 冲击窗那一格明显放大（<= 60%），只有超过 60% 的段才标 crop_wide。
        self.assertLessEqual(crop_ratio(tuple(by["impact"]["crop"])), CROP_WIDE)
        for s in segs:
            self.assertIs(s["crop_wide"], crop_ratio(tuple(s["crop"])) > CROP_WIDE)
            self.assertEqual(s["range"], [s["frames"][0], s["frames"][-1]])

    def test_three_segments_cover_every_body(self):
        segs = segment_crops(_metrics_list(), frame_phases(1.0, 20))
        flat = [i for s in segs for i in s["frames"]]
        self.assertEqual(flat, list(range(20)))
        for s in segs:
            for i in s["frames"]:
                if BODIES[i]:
                    self.assertTrue(_inside(BODIES[i], s["crop"]), (s["name"], i))

    def test_only_the_wide_segment_is_flagged(self):
        bodies = list(BODIES)
        bodies[12] = (0, 0, 959, 539)
        segs = segment_crops(_metrics_list(bodies), frame_phases(1.0, 20))
        flags = {s["name"]: s["crop_wide"] for s in segs}
        self.assertEqual(flags, {"pre": False, "impact": False, "post": True})

    def test_segment_problems(self):
        self.assertEqual(segment_problems(_manifest()), [])
        # 某帧本体不在所属段的框里
        bad = _manifest()
        bad["frames"][1]["body_bbox"] = [900, 10, 950, 40]
        self.assertTrue(segment_problems(bad))
        # D1 冲击窗那一格超过 60%
        wide = _manifest()
        wide["detailSegments"][1]["crop"] = [0, 0, 960, 540]
        wide["detailSegments"][1]["cropRatio"] = 1.0
        wide["detailSegments"][1]["crop_wide"] = True
        self.assertTrue(segment_problems(wide))
        self.assertEqual(segment_problems(copy.deepcopy(wide) | {"demo": "D9"}), [])
        # 三段没有覆盖全部帧
        gap = _manifest()
        gap["detailSegments"][2]["frames"] = gap["detailSegments"][2]["frames"][:-1]
        gap["detailSegments"][2]["range"] = [12, 18]
        self.assertTrue(segment_problems(gap))
        # crop_wide 与比例对不上
        flag = _manifest()
        flag["detailSegments"][0]["crop_wide"] = True
        self.assertTrue(segment_problems(flag))

    def test_d1_pre_impact_needs_frames_with_body(self):
        # D1 冲击前至少 4 帧、其中至少 2 帧看得到本体（蓄力的火球），否则 detail.png 看不出预兆。
        self.assertEqual((PRE_IMPACT_MIN_FRAMES, PRE_IMPACT_MIN_BODY), (4, 2))
        dark = _manifest()
        for i in (1, 2, 3):
            dark["frames"][i]["body_bbox"] = None
        self.assertTrue(any("pre-impact" in p for p in segment_problems(dark)))
        self.assertEqual([p for p in segment_problems(copy.deepcopy(dark) | {"demo": "D9"}) if "pre-impact" in p], [])
        short = _manifest()
        short["detailSegments"][0]["frames"] = [0, 1]
        self.assertTrue(any("pre-impact" in p for p in segment_problems(short)))

    def test_detail_image_keeps_the_original_size(self):
        segs = segment_crops(_metrics_list(), frame_phases(1.0, 20))
        # 原规格 2400×1080：4 行 × 5 列，每格 480×270；每段从新的一格开始（不换行），靠格内段标签区分。
        frames = [Image.new("RGB", (FRAME_W, FRAME_H), (i * 10, 0, 0)) for i in range(20)]
        im = _detail(frames, segs, list(range(20)))
        self.assertEqual(im.size, DETAIL_SIZE)
        self.assertEqual(DETAIL_SIZE, (2400, 1080))
        cw, ch = DETAIL_CELL
        # 冲击窗第一帧（下标 4）紧跟预兆四帧，在第 1 行第 5 格；第 20 帧（下标 19）在第 4 行第 5 格。
        self.assertEqual(im.getpixel((4 * cw + cw // 2, ch // 2))[0], 40)
        self.assertEqual(im.getpixel((4 * cw + cw // 2, 3 * ch + ch // 2))[0], 190)

    def test_detail_grid_shrinks_cells_instead_of_adding_rows(self):
        self.assertEqual(detail_grid(20), (5, 4, (480, 270)))
        self.assertEqual(DETAIL_MAX_ROWS, 4)
        for n in (21, 26, 40):
            cols, rows, (w, h) = detail_grid(n)
            self.assertLessEqual(rows, 4, n)  # 最多 4 行（26 帧原来会排成 5 行）
            self.assertGreaterEqual(cols * rows, n)
            self.assertLessEqual(cols * w, DETAIL_SIZE[0])
            self.assertLessEqual(rows * h, DETAIL_SIZE[1])
            self.assertLess(h, 270)
            self.assertEqual(w * 9, h * 16)
        phases = frame_phases(1.0, 26)
        bodies = [(400, 206, 506, 365)] * 26
        segs = segment_crops(_metrics_list(bodies), phases)
        frames = [Image.new("RGB", (FRAME_W, FRAME_H), (50, 0, 0)) for _ in range(26)]
        self.assertEqual(_detail(frames, segs, list(range(26))).size, DETAIL_SIZE)

if __name__ == "__main__":
    unittest.main()
