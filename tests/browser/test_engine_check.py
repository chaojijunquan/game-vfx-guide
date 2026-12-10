"""engine_check.py 里不起浏览器的部分（ENG-2b 第 2 条：实时压暗审计的采样口径）。用 node 跑页面里那段 JS 辅助函数。"""
from __future__ import annotations

import json
import shutil
import subprocess
import unittest

from engine_check import JS_DIM_RT_HELPERS, PHASE_MIN_MS

NODE = shutil.which("node")


def run_js(body: str) -> dict:
    src = "(async () => {" + JS_DIM_RT_HELPERS + body + "})().catch((e) => { console.log(JSON.stringify({ error: String(e) })); });"
    out = subprocess.run([NODE, "-e", src], capture_output=True, text=True, timeout=60, encoding="utf-8")
    return json.loads(out.stdout.strip().splitlines()[-1])


@unittest.skipIf(NODE is None, "没有 node")
class DimAuditTest(unittest.TestCase):
    def test_zero_interval_frames_are_not_samples(self):
        # 同一墙钟读数的相邻帧（Δt = 0）不算样本：5 帧里只有 2 个 Δt > 0 的相邻对
        r = run_js("""const rec = [0, 0, 16, 16, 16].map((t) => ({ b: t, a: t, t, v: 0 }));
          console.log(JSON.stringify(audit(rec)));""")
        self.assertEqual(r["pairs"], 1)
        self.assertEqual(r["bad"], 0)

    def test_change_with_zero_interval_is_still_a_violation(self):
        r = run_js("""const rec = [{ b: 0, a: 0, t: 0, v: 0 }, { b: 0, a: 0, t: 0, v: 0.01 }, { b: 16, a: 16, t: 16, v: 0.01 }];
          console.log(JSON.stringify(audit(rec)));""")
        self.assertEqual(r["bad"], 1)
        self.assertEqual(r["pairs"], 1)

    def test_every_phase_samples_at_least_the_minimum_wall_time(self):
        # 调用处写 100 ms，也按墙钟采满 PHASE_MIN_MS
        r = run_js("""const frame = () => new Promise((res) => setTimeout(res, 5));
          await phase(100, frame); await phase(150, frame); console.log(JSON.stringify(audit([])));""")
        self.assertEqual(r["phases"], 2)
        self.assertGreaterEqual(r["minPhaseMs"], PHASE_MIN_MS)


if __name__ == "__main__":
    unittest.main()
