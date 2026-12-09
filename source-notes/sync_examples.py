#!/usr/bin/env python3
"""
sync_examples.py —— 把 code/ 逐字节镜像到 skills/game-vfx-add/examples/（零依赖）

code/threejs/ 是可复用引擎模块的单一真源（director / rng / governor / meters / post / recipes …），
skills/game-vfx-add/examples/ 是随技能分发的副本，必须与真源逐字节一致（verify_repo.py 的 SYNC 检查同一规则）。
README.md 是各自目录的说明，不参与镜像。

用法：
  python source-notes/sync_examples.py           # 同步：复制新增 / 变化的文件，删除镜像里已无真源的文件
  python source-notes/sync_examples.py --check   # 只检查：一致退出 0，有漂移列出并退出 1（不改任何文件）

退出码：0 一致 / 同步完成；1 --check 发现漂移；2 参数或目录错误。
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "code"
DST = ROOT / "skills" / "game-vfx-add" / "examples"
IGNORE = {"README.md"}
SKIP_DIRS = {"__pycache__", "node_modules", ".git"}


def listing(base: Path) -> dict[str, Path]:
    if not base.is_dir():
        return {}
    out: dict[str, Path] = {}
    for p in base.rglob("*"):
        if not p.is_file() or p.name in IGNORE:
            continue
        r = p.relative_to(base)
        if any(part in SKIP_DIRS for part in r.parts):
            continue
        out[r.as_posix()] = p
    return out


def diff() -> tuple[list[str], list[str], list[str]]:
    src, dst = listing(SRC), listing(DST)
    missing = sorted(set(src) - set(dst))
    stale = sorted(set(dst) - set(src))
    changed = sorted(r for r in set(src) & set(dst) if src[r].read_bytes() != dst[r].read_bytes())
    return missing, stale, changed


def main() -> int:
    ap = argparse.ArgumentParser(description="Mirror code/ into skills/game-vfx-add/examples/ byte-for-byte.")
    ap.add_argument("--check", action="store_true", help="只检查不写：有漂移时退出 1")
    args = ap.parse_args()
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError):
            pass

    if not SRC.is_dir():
        print(f"[ERROR] 找不到真源目录 {SRC}")
        return 2
    missing, stale, changed = diff()

    if args.check:
        for r in missing:
            print(f"[DRIFT] 镜像缺文件：examples/{r}")
        for r in stale:
            print(f"[DRIFT] 镜像多出无真源的文件：examples/{r}")
        for r in changed:
            print(f"[DRIFT] 内容不一致：code/{r} ≠ examples/{r}")
        n = len(missing) + len(stale) + len(changed)
        if n:
            print(f"[FAIL] {n} 处漂移；运行 python source-notes/sync_examples.py 同步")
            return 1
        print(f"[PASS] code/ 与 skills/game-vfx-add/examples/ 逐字节一致（{len(listing(SRC))} 个文件）")
        return 0

    src = listing(SRC)
    for r in missing + changed:
        target = DST / r
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(src[r].read_bytes())
        print(f"[COPY] code/{r} → examples/{r}")
    for r in stale:
        (DST / r).unlink()
        print(f"[DELETE] examples/{r}（真源已不存在）")
    print(f"[DONE] 复制 {len(missing) + len(changed)} 个，删除 {len(stale)} 个；共 {len(src)} 个文件已对齐")
    return 0


if __name__ == "__main__":
    sys.exit(main())
