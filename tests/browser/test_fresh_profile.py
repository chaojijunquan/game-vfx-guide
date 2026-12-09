"""预热门禁每次用全新的浏览器用户目录（P2C-ENG-1 E0）：同一浏览器进程里的着色器缓存会让第二次测量偏乐观。"""
import os
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import _harness  # noqa: E402


class FreshProfileDirTest(unittest.TestCase):
    def test_each_call_new_empty_dir_removed_after(self):
        with _harness.fresh_user_data_dir() as a, _harness.fresh_user_data_dir() as b:
            self.assertNotEqual(a, b)
            self.assertTrue(os.path.isdir(a) and os.path.isdir(b))
            self.assertEqual(os.listdir(a), [])
            Path(a, "GPUCache").mkdir()
        self.assertFalse(os.path.exists(a))
        self.assertFalse(os.path.exists(b))

    def test_launch_options_remembered_per_browser(self):
        class FakeBrowser:
            pass
        fb = FakeBrowser()
        _harness.remember_launch(fb, {"headless": True, "args": ["--x"], "channel": "chrome"})
        opts = _harness.persistent_launch_options(fb, {"width": 10, "height": 20})
        self.assertEqual(opts["channel"], "chrome")
        self.assertEqual(opts["args"], ["--x"])
        self.assertEqual(opts["viewport"], {"width": 10, "height": 20})
        self.assertTrue(opts["headless"])


if __name__ == "__main__":
    unittest.main()
