"""lab_check.py 里不启浏览器的部分。"""
from __future__ import annotations

import unittest

from lab_check import shake_boxes
from _metrics import expand_bbox


class ShakeBoxesTest(unittest.TestCase):
    def test_shake_boxes_use_body_box(self):
        # 钉相机反证要测接触表实际用的本体框，不是「任何差异」框（被照亮的地面会让它满屏）。
        m = {"bbox": (1, 208, 956, 540), "body_bbox": (452, 245, 497, 287)}
        raw, box = shake_boxes(m, 962, 542)
        self.assertEqual(raw, (452, 245, 46, 43))
        self.assertEqual(box, expand_bbox(452, 245, 497, 287, 962, 542))

    def test_shake_boxes_without_body_is_full_frame(self):
        m = {"bbox": None, "body_bbox": None}
        self.assertEqual(shake_boxes(m, 962, 542), ((0, 0, 962, 542), (0, 0, 962, 542)))


if __name__ == "__main__":
    unittest.main()
