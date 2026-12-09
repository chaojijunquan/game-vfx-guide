"""取帧步号。不启浏览器。"""
from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from contact_sheet import (
    assert_outside_repo, classify_capture, frame_phases, frame_steps, is_gpu_environment,
    js_round, output_is_inside_repo, peak_index, phase_counts, strip_indices,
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
        self.assertEqual(phase_counts(20), (2, 8, 4, 4, 2))
        self.assertEqual(phase_counts(10), (1, 4, 2, 2, 1))
        self.assertEqual(phase_counts(7), (1, 3, 1, 1, 1))
        self.assertEqual(sum(phase_counts(1)), 1)
        self.assertEqual(sum(phase_counts(13)), 13)

    def test_normal(self):
        steps = frame_steps(1.0, 3.6, 20)
        self.assertEqual(steps, [
            15, 45,
            58, 59, 60, 61, 62, 63, 64, 65,
            66, 82, 98, 115,
            116, 138, 161, 185,
            200, 215,
        ])
        self.assertTrue(_strict(steps))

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


if __name__ == "__main__":
    unittest.main()
