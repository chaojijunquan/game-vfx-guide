"""取帧步号。不启浏览器。"""
from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from contact_sheet import (
    BLAST_WINDOW_S, SheetError, assert_outside_repo, blast_window_problem, check_end_after_frames, classify_capture, dissipation_end,
    frame_phases, frame_steps, PRE_APPROACH_S, is_gpu_environment, js_round, output_is_inside_repo, peak_index, phase_counts,
    probe_environment_error, residual_problem, strip_indices,
)
from _harness import EnvError


ROOT = Path(__file__).resolve().parents[2]


def _strict(steps):
    return steps == sorted(set(steps)) and (not steps or steps[0] >= 0)


class FrameStepsTest(unittest.TestCase):
    def test_js_round_half_up(self):
        self.assertEqual(js_round(0.5), 1)
        self.assertEqual(js_round(1.5), 2)
        self.assertEqual(js_round(-0.5), 0)
        self.assertEqual(js_round(-1.5), -1)
        self.assertEqual(js_round(60.4), 60)

    def test_phase_counts(self):
        # 20 帧：冲击前 >= 4 帧、冲击窗 8 帧、爆炸饱满段 4 帧（命中后 0.1–0.6 s，p2-notes §8.6 第 7 条）、余韵 2、消散 2
        self.assertEqual(phase_counts(20), (4, 8, 4, 2, 2))
        self.assertGreaterEqual(phase_counts(20)[0], 4)
        self.assertEqual(phase_counts(10), (2, 4, 2, 1, 1))
        self.assertEqual(phase_counts(7), (1, 3, 1, 1, 1))
        self.assertEqual(sum(phase_counts(1)), 1)
        self.assertEqual(sum(phase_counts(13)), 13)

    def test_normal(self):
        steps = frame_steps(1.0, 3.6, 20)
        self.assertEqual(steps, [
            15, 45, 48, 57,
            58, 59, 60, 61, 62, 63, 64, 65,
            66, 76, 86, 96,
            115, 185,
            200, 215,
        ])
        # 预兆帧都在冲击窗（Th - 2/60）之前：前一半看蓄力（0.25–0.75 Th），后一半看来势（命中前 PRE_APPROACH_S 内）
        self.assertTrue(all(s < 58 for s in steps[:4]))
        self.assertGreaterEqual(steps[2], round((1.0 - PRE_APPROACH_S) * 60))
        self.assertTrue(_strict(steps))

    def test_frames_after_hit_cover_the_full_blast(self):
        # 命中后 0.1–0.6 s 是爆炸最饱满的一段（p2-notes §8.6 第 7 条）：至少 4 帧落在这段里，且都是 body 段。
        for th, te in ((1.125, 4.4), (1.18, 3.78), (1.0, 3.6), (0.5, 6.0)):
            steps = frame_steps(th, te, 20)
            phases = frame_phases(th, 20)
            lo, hi = js_round((th + BLAST_WINDOW_S[0]) * 60), js_round((th + BLAST_WINDOW_S[1]) * 60)
            inside = [i for i, s in enumerate(steps) if lo <= s <= hi]
            self.assertGreaterEqual(len(inside), 4, (th, te, steps))
            self.assertEqual([phases[i] for i in inside if phases[i] == "body"], ["body"] * 4, (th, te, steps))
            self.assertEqual(steps[inside[0]], lo)
            self.assertTrue(_strict(steps))
        self.assertEqual(BLAST_WINDOW_S, (0.1, 0.6))

    def test_blast_window_problem(self):
        steps = frame_steps(1.0, 3.6, 20)
        good = {"demo": "D1", "hitTime": 1.0, "frames": [{"step": s} for s in steps]}
        self.assertIsNone(blast_window_problem(good))
        bad = {"demo": "D1", "hitTime": 1.0, "frames": [{"step": s} for s in steps if not 66 <= s <= 96]}
        self.assertIsNotNone(blast_window_problem(bad))
        # 没有命中时间的示范不查这一条
        self.assertIsNone(blast_window_problem({"demo": "D9", "hitTime": None, "frames": [{"step": 0}]}))

    def test_small_hit_time(self):
        steps = frame_steps(0.008, 2.608, 20)
        self.assertEqual(len(steps), 20)
        self.assertTrue(_strict(steps))
        self.assertEqual(steps[0], 0)

    def test_empty_hit_time_is_uniform(self):
        self.assertEqual(frame_steps(None, 1.0, 5), [0, 15, 30, 45, 60])
        self.assertEqual(len(frame_steps(None, 3.6, 20)), 20)
        self.assertTrue(_strict(frame_steps(None, 3.6, 20)))

    def test_short_span_bumps_collisions(self):
        steps = frame_steps(1.0, 1.02, 20)
        self.assertEqual(len(steps), 20)
        self.assertTrue(_strict(steps))

    def test_frame_count_not_20(self):
        seven = frame_steps(1.0, 3.6, 7)
        self.assertEqual(len(seven), 7)
        self.assertTrue(_strict(seven))
        self.assertEqual(frame_steps(1.0, 3.6, 1), [58])
        self.assertEqual(frame_steps(1.0, 3.6, 0), [])

    def test_out_dir_must_leave_the_repo(self):
        self.assertTrue(output_is_inside_repo(ROOT / "tests" / "browser"))
        self.assertFalse(output_is_inside_repo(Path(tempfile.gettempdir()) / "vfx-sheets" / "d1"))
        with self.assertRaises(EnvError):
            assert_outside_repo(ROOT / "tests" / "sheet.png")
        outside = Path(tempfile.gettempdir()) / "vfx-sheets" / "d1" / "frames" / "00.png"
        self.assertFalse(output_is_inside_repo(outside))
        assert_outside_repo(outside)

    def test_strip_indices_without_hit_are_eight(self):
        phases = frame_phases(None, 20)
        idx = strip_indices(phases)
        self.assertEqual(len(idx), 8)
        self.assertEqual(idx, sorted(set(idx)))
        self.assertTrue(all(0 <= i < 20 for i in idx))
        hit = ["telegraph"] * 2 + ["impact"] * 8 + ["body"] * 4 + ["tail"] * 4 + ["fade"] * 2
        self.assertEqual(strip_indices(hit), [2, 3, 4, 5, 6, 7, 8, 9])

    def test_classify_request_against_actual(self):
        ok = {"demo": "D1", "cam": "action", "demoKnown": True, "camKnown": True}
        self.assertEqual(classify_capture("D1", "action", ok), "ok")
        self.assertEqual(classify_capture("D1", None, {**ok, "cam": None}), "ok")
        self.assertEqual(classify_capture("D2", None, {**ok, "demo": "D1", "cam": None}), "mismatch")
        self.assertEqual(classify_capture("D1", "nope", ok), "param")
        self.assertEqual(classify_capture("ZZ", None, {"demo": "D1", "cam": None, "demoKnown": False, "camKnown": True}), "param")

    def test_peak_without_hit_scans_every_frame(self):
        phases = frame_phases(None, 20)
        bright = [0.0] * 20
        bright[1] = 0.4
        self.assertEqual(peak_index(phases, bright), 1)
        self.assertNotIn(1, strip_indices(phases))
        hit = frame_phases(1.0, 20)
        bright_hit = [0.0] * 20
        bright_hit[0] = 0.9
        bright_hit[4] = 0.2
        self.assertEqual(peak_index(hit, bright_hit), 4)

    def test_gpu_environment_is_adapter_or_context_only(self):
        self.assertTrue(is_gpu_environment("THREE.WebGPUBackend: Unable to create WebGPU adapter."))
        self.assertTrue(is_gpu_environment("Failed to create WebGL context"))
        self.assertFalse(is_gpu_environment("WebGL shader compile failed: gpu program link error"))

    def test_gpu_shader_failure_is_code_error(self):
        # 着色器、程序建不起来是代码错误（退出码 1），哪怕报文里有 create / webgl / context。
        for text in (
            "THREE.WebGLBackend: Failed to create WebGL shader",
            "Unable to create WebGL program",
            "Failed to create WebGL shader in this context",
            "WebGL context lost",
        ):
            self.assertFalse(is_gpu_environment(text), text)
        for text in (
            "Failed to create WebGL context",
            "Could not create a WebGL2 context",
            "Error creating WebGL context.",
            "THREE.WebGPUBackend: Unable to create WebGPU adapter.",
        ):
            self.assertTrue(is_gpu_environment(text), text)

    def test_webgl1_is_not_a_usable_backend(self):
        # 实验室的回退后端是 WebGL2。只有 WebGL1 时等于没有后端：环境问题（退出码 2）。
        self.assertIsNotNone(probe_environment_error({"webgpu": False, "webgl2": False, "webgl1": True}))
        self.assertIsNotNone(probe_environment_error({"webgpu": False, "webgl2": False, "webgl1": False}))
        self.assertIsNone(probe_environment_error({"webgpu": False, "webgl2": True, "webgl1": True}))
        self.assertIsNone(probe_environment_error({"webgpu": True, "webgl2": False, "webgl1": False}))

    def test_uniform_plan_may_end_on_the_end_step(self):
        # 没有命中时间的示范：均匀取帧的最后一帧就是终点步，这是合法的，之后照常核对残留。
        end_step = 227
        steps = frame_steps(None, end_step / 60, 20)
        self.assertEqual(steps[-1], end_step)
        check_end_after_frames(steps, end_step)
        # 有命中时间：末帧是终点前一步
        hit_steps = frame_steps(1.18, end_step / 60, 20)
        self.assertEqual(hit_steps[-1], end_step - 1)
        check_end_after_frames(hit_steps, end_step)
        # 末帧晚于终点（取到了消散之后）才是错
        with self.assertRaises(SheetError):
            check_end_after_frames(steps[:-1] + [end_step + 1], end_step)

    def test_dissipation_end_has_no_cycle_fallback(self):
        # 量不到终点就报错，不再回退到循环周期。
        with self.assertRaises(SheetError):
            dissipation_end(None)
        with self.assertRaises(SheetError):
            dissipation_end({"time": 10.8, "steps": 648, "casts": None, "active": 1, "timeout": True})
        with self.assertRaises(SheetError):
            dissipation_end({"time": 3.78, "steps": 227, "casts": 2, "active": 0, "timeout": False})
        self.assertEqual(dissipation_end({"time": 3.78, "steps": 227, "casts": 1, "active": 0, "timeout": False}), (3.78, 227))
        # 示范不报发数时（casts 为空）照样按归零步，发数由终点后的整轮检查兜底。
        self.assertEqual(dissipation_end({"time": 2.0, "steps": 120, "casts": None, "active": 0, "timeout": False}), (2.0, 120))

    def test_residual_after_end(self):
        clean = {"at": 0, "after": 0, "casts": 1, "maxActive": 0, "castsAfter": 1, "effectPixels": [0, 0]}
        self.assertIsNone(residual_problem(clean))
        # 终点后一个循环内又有特效：下一发或残留
        self.assertIsNotNone(residual_problem({**clean, "maxActive": 2}))
        # 示范报的发数在终点后变了：下一发
        self.assertIsNotNone(residual_problem({**clean, "castsAfter": 2}))
        # 终点步或一个循环后画面还有特效像素
        self.assertIsNotNone(residual_problem({**clean, "effectPixels": [0, 15]}))
        self.assertIsNotNone(residual_problem({**clean, "effectPixels": []}))
        # 不报发数的示范：只看活跃数和像素
        self.assertIsNone(residual_problem({**clean, "casts": None, "castsAfter": None}))


if __name__ == "__main__":
    unittest.main()
