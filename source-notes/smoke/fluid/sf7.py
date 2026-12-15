#!/usr/bin/env python3
"""S-F7 spike 驱动：起静态服务器 + 无头 Chrome（WebGPU），跑 sf7.html 的 run()，打印 JSON。只记录，不判门槛（结论写在 smoke-report）。
用法（仓库根）：python source-notes/smoke/fluid/sf7.py [--reps 300]"""
import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "tests" / "browser"))
from _harness import EnvError, browser_session  # noqa: E402


def main() -> int:
    ap = argparse.ArgumentParser(description="S-F7 spike: WebGPU compute Jacobi vs fragment passes")
    ap.add_argument("--reps", type=int, default=300)
    ap.add_argument("--channel", default="chrome")
    args = ap.parse_args()
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, ValueError):
        pass
    try:
        with browser_session(args.channel) as (browser, base, _info):
            page = browser.new_page()
            page.set_default_timeout(300_000)
            errs = []
            page.on("pageerror", lambda e: errs.append(str(e)))
            page.goto(f"{base}/source-notes/smoke/fluid/sf7.html", wait_until="load")
            page.wait_for_function("window.__sf7Ready === true", timeout=120_000)
            out = {"runs": [page.evaluate("async (n) => await window.__sf7.run({ reps: n })", args.reps) for _ in range(3)], "pageErrors": errs}
    except EnvError as e:
        print(json.dumps({"env_error": str(e)}, ensure_ascii=False))
        return 2
    print(json.dumps(out, ensure_ascii=False, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
