"""lab_check.py 里不启浏览器的部分。"""
from __future__ import annotations

import unittest

from lab_check import JS_OVERDRAW_BREAKDOWN, OVERDRAW_METRIC, d1_budget, overdraw_peaks, shake_boxes
from _metrics import expand_bbox


def _st(p95, mx, fpc, cov=1.0):
    return {"p95": p95, "max": mx, "fragmentsPerCovered": fpc, "coveredPct": cov, "covered": 10, "fragments": 10 * fpc, "saturated": False}


def _frame(step, fire, imp, surv=1):
    groups = {}
    if fire is not None:
        groups["D1-fireball"] = {"rasterized": _st(*fire), "surviving": _st(surv, surv, surv)}
    if imp is not None:
        groups["D1-impact"] = {"rasterized": _st(*imp), "surviving": _st(surv, surv, surv)}
    return {"step": step, "t": step / 60, "groups": groups, "total": {"rasterized": _st(9, 9, 9), "surviving": _st(1, 1, 1)}}


def _budget(tier):
    return {
        "platform": "pc", "tier": tier,
        "effects": [{"id": "D1-fireball", "particles": 70, "emitters": 3, "draw_calls": 7},
                    {"id": "D1-impact", "particles": 80, "emitters": 5, "draw_calls": 12}],
        "scene": {"global_particles": 140, "frame_draw_calls": 38, "peak_concurrent_effects": 4},
        "_meta": {"backend": "WebGPU", "peak_flashes_per_s": 0},
    }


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


class OverdrawPeaksTest(unittest.TestCase):
    def test_peak_is_the_frame_with_the_highest_rasterized_p95(self):
        frames = [_frame(10, (2, 3, 1.5), None), _frame(70, (3, 12, 2.0), (4, 20, 2.5)), _frame(71, (3, 5, 1.8), (6, 9, 3.1)),
                  _frame(80, None, (6, 30, 2.0))]
        p = overdraw_peaks(frames)
        self.assertEqual(p["D1-fireball"]["p95"], 3)
        self.assertEqual(p["D1-fireball"]["step"], 70)  # 同为 3 时取 max 更大的那一帧
        self.assertEqual(p["D1-fireball"]["max"], 12)
        self.assertEqual(p["D1-impact"]["p95"], 6)
        self.assertEqual(p["D1-impact"]["step"], 80)
        self.assertEqual(p["D1-impact"]["max"], 30)
        self.assertEqual(p["D1-impact"]["fragmentsPerCovered"], 2.0)
        self.assertEqual(p["D1-impact"]["peakMax"], 30)
        self.assertEqual(p["scene"]["p95"], 9)
        self.assertIn("survivingP95", p["D1-impact"])

    def test_no_frames_means_no_peak(self):
        self.assertEqual(overdraw_peaks([]), {})


class D1BudgetTest(unittest.TestCase):
    def _gpu(self, backend="WebGPU"):
        return {"available": True, "backend": backend, "scale": 0.5, "size": [480, 270], "everySteps": 1, "untilStep": 240,
                "frames": [_frame(70, (3, 12, 2.0), (4, 20, 2.5)), _frame(80, (2, 4, 1.0), (6, 30, 2.0))],
                "breakdown": {"D1-impact": {"step": 80, "units": [{"name": "impact.billows", "p95Without": 4}]}}}

    def test_overdraw_layers_come_from_the_gpu_p95(self):
        out = d1_budget({t: _budget(t) for t in ("high", "med", "low")}, {t: self._gpu() for t in ("high", "med", "low")}, "test")
        fx = {e["id"]: e for e in out["effects"]}
        self.assertEqual(fx["D1-fireball"]["overdraw_layers"], 3)
        self.assertEqual(fx["D1-impact"]["overdraw_layers"], 6)
        meta = out["_meta"]
        self.assertNotIn("overdraw_bbox_upper_bound_not_budget_metric", meta)
        od = meta["overdraw"]
        self.assertEqual(od["metric"], OVERDRAW_METRIC)
        self.assertEqual(od["backend"], "WebGPU")
        imp = od["tiers"]["high"]["D1-impact"]
        # ENG-2b-FIX：layers 是预算口径的层数读数，覆盖区 p95 改名 covered_p95（旧读数没有 layers 时按 p95 算，这里 = 6）
        self.assertEqual(imp["layers"], 6)
        for key in ("layers", "covered_p95", "p95_multi", "max", "fragments_per_covered", "covered_pct", "step", "t_s", "surviving_p95",
                    "hot_area_limit", "hot_area_pct"):
            self.assertIn(key, imp)
        self.assertEqual(imp["step"], 80)
        self.assertEqual(imp["max"], 30)
        self.assertEqual(od["breakdown"]["D1-impact"]["units"][0]["name"], "impact.billows")
        self.assertEqual(meta["tiers"]["low"]["D1-impact"]["overdraw_layers"], 6)

    def test_unavailable_gpu_leaves_the_field_unmeasured_not_zero(self):
        gpu = {"available": False, "backend": "WebGL2", "error": "读回失败"}
        out = d1_budget({t: _budget(t) for t in ("high", "med", "low")}, {t: gpu for t in ("high", "med", "low")}, "test")
        for e in out["effects"]:
            self.assertNotIn("overdraw_layers", e)
        self.assertIn("读回失败", out["_meta"]["overdraw_layers"])


if __name__ == "__main__":
    unittest.main()


class OverdrawEng2bTest(unittest.TestCase):
    """ENG-2a 审查的 P2：255 层饱和要一路带到峰值、预算 JSON；逐单元拆分前先同步可见性。"""

    def test_saturation_is_carried_into_peaks_and_budget(self):
        hot = _frame(10, (6, 255, 3), (6, 200, 3))
        hot["groups"]["D1-fireball"]["rasterized"]["saturated"] = True
        later = _frame(20, (7, 40, 3), (4, 30, 3))  # p95 更高、但这一帧没饱和
        pk = overdraw_peaks([hot, later])
        self.assertEqual(pk["D1-fireball"]["step"], 20)
        self.assertTrue(pk["D1-fireball"]["saturated"])  # 整段里饱和过就带着（这一帧的 p95 读数封顶在 255 层以内，可能偏低）
        self.assertFalse(pk["D1-impact"]["saturated"])
        gpu = {"available": True, "backend": "WebGPU", "scale": 0.5, "size": [480, 270], "everySteps": 1, "untilStep": 20,
               "frames": [hot, later], "breakdown": {}}
        out = d1_budget({t: _budget(t) for t in ("high", "med", "low")}, {t: gpu for t in ("high", "med", "low")}, "test")
        row = out["_meta"]["overdraw"]["tiers"]["high"]["D1-fireball"]
        self.assertTrue(row["saturated"])
        self.assertIn("D1-fireball", out["_meta"]["overdraw"]["saturated"])
        self.assertNotIn("D1-impact", out["_meta"]["overdraw"]["saturated"])

    def test_breakdown_syncs_visibility_after_seek(self):
        js = JS_OVERDRAW_BREAKDOWN
        i_seek, i_br = js.index("__lab.seek("), js.index("__lab.overdraw.breakdown()")
        i_sync = js.index("beforeRender()", i_seek)
        self.assertLess(i_sync, i_br)  # seek 之后、拆分之前先 beforeRender（扰动网格的可见性在 beforeRender 里设）


def _st2(p95, layers, mx, hot):
    return {"p95": p95, "layers": layers, "p95Multi": layers, "multiCovered": 100, "max": mx, "fragmentsPerCovered": 2.0,
            "coveredPct": 10.0, "covered": 10, "fragments": 20, "saturated": False, "hotPct": {"3": hot[0], "4": hot[1], "5": hot[2]}}


class OverdrawLayersFixTest(unittest.TestCase):
    """ENG-2b-FIX 第 2 条：峰值帧按 layers 挑，overdraw_layers 填 layers；另报 overdraw_hot_area（本档上限以上的像素占屏比，取整段最大）。"""

    def _frames(self):
        # 第 10 步：覆盖区 p95 13、layers 13；第 20 步：一张大薄片把 p95 稀释到 10，但 layers 14（更热）
        a = {"step": 10, "t": 10 / 60, "groups": {"D1-impact": {"rasterized": _st2(13, 13, 25, (6.0, 4.0, 2.0)), "surviving": _st2(7, 7, 9, (0, 0, 0))}},
             "total": {"rasterized": _st2(13, 13, 25, (6.0, 4.0, 2.0)), "surviving": _st2(7, 7, 9, (0, 0, 0))}}
        b = {"step": 20, "t": 20 / 60, "groups": {"D1-impact": {"rasterized": _st2(10, 14, 25, (5.0, 3.0, 2.5)), "surviving": _st2(8, 8, 9, (0, 0, 0))}},
             "total": {"rasterized": _st2(10, 14, 25, (5.0, 3.0, 2.5)), "surviving": _st2(8, 8, 9, (0, 0, 0))}}
        return [a, b]

    def test_peak_frame_and_budget_use_layers(self):
        pk = overdraw_peaks(self._frames())
        self.assertEqual(pk["D1-impact"]["step"], 20)
        self.assertEqual(pk["D1-impact"]["layers"], 14)
        self.assertEqual(pk["D1-impact"]["p95"], 10)
        self.assertEqual(pk["D1-impact"]["hotPct"], {"3": 6.0, "4": 4.0, "5": 2.5})  # 每个阈值取整段最大

    def test_budget_reports_layers_and_hot_area_for_the_tier_limit(self):
        gpu = {"available": True, "backend": "WebGPU", "scale": 0.5, "size": [480, 270], "everySteps": 1, "untilStep": 20,
               "frames": self._frames(), "breakdown": {}}
        budgets = {t: _budget(t) for t in ("high", "med", "low")}
        out = d1_budget(budgets, {t: gpu for t in ("high", "med", "low")}, "test")
        fx = {e["id"]: e for e in out["effects"]}
        self.assertEqual(fx["D1-impact"]["overdraw_layers"], 14)
        self.assertEqual(fx["D1-impact"]["overdraw_hot_area"], 2.5)  # high 档上限 5 层：层数 > 5 的像素占屏 2.5%
        row = out["_meta"]["overdraw"]["tiers"]
        self.assertEqual(row["med"]["D1-impact"]["hot_area_pct"], 4.0)  # med 上限 4
        self.assertEqual(row["low"]["D1-impact"]["hot_area_pct"], 6.0)  # low 上限 3
        self.assertEqual(row["high"]["D1-impact"]["covered_p95"], 10)
        self.assertEqual(out["_meta"]["tiers"]["low"]["D1-impact"]["overdraw_layers"], 14)
        self.assertIn("p95", out["_meta"]["overdraw"]["metric"])
        self.assertIn(">= 2", out["_meta"]["overdraw"]["metric"])


class OverdrawNthFix2Test(unittest.TestCase):
    """ENG-2b-FIX2：layers 是第 N 高像素的层数；上一版的 max(覆盖区 p95, >=2 层 p95) 留作 layers_multi 参考，行里写清 N 与来源。"""

    def test_row_carries_nth_and_reference_readings(self):
        st = _st2(10, 14, 25, (5.0, 3.0, 2.5))
        st.update({"nth": 144, "nthLayers": 14, "layersFrom": "nth", "layersMulti": 12})
        fr = {"step": 5, "t": 5 / 60, "groups": {"D1-impact": {"rasterized": st, "surviving": _st2(8, 8, 9, (0, 0, 0))}},
              "total": {"rasterized": st, "surviving": _st2(8, 8, 9, (0, 0, 0))}}
        gpu = {"available": True, "backend": "WebGPU", "scale": 0.5, "size": [480, 270], "everySteps": 1, "untilStep": 5, "frames": [fr], "breakdown": {}}
        out = d1_budget({t: _budget(t) for t in ("high", "med", "low")}, {t: gpu for t in ("high", "med", "low")}, "test")
        row = out["_meta"]["overdraw"]["tiers"]["high"]["D1-impact"]
        self.assertEqual(row["layers"], 14)
        self.assertEqual(row["layers_from"], "nth")
        self.assertEqual(row["nth_n"], 144)
        self.assertEqual(row["layers_multi"], 12)
        self.assertEqual(row["covered_p95"], 10)
        self.assertIn("第 N 高", out["_meta"]["overdraw"]["metric"])
