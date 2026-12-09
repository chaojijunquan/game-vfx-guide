#!/usr/bin/env python3
"""
verify_repo.py —— game-vfx-guide 仓库上线前自动化门禁自检：
  1. 编码：全部文本文件 UTF-8 无 BOM；脚本（.sh / .ps1 / .py）纯 LF 换行
  2. 技能：恰好 4 个技能目录；SKILL.md <= 60 行；frontmatter 只含 name 与 description，
     name 与目录名一致、description 非空；技能目录内零 ../../ 跨目录引用
  3. 代码同步：code/ 与 skills/game-vfx-add/examples/ 逐字节一致（README.md 是目录说明，不参与镜像）
  4. Markdown 本地相对链接与图片 0 死链
  5. 视觉资产：GIF / 实验室截图 / 浅深双套示意图齐全
     —— 骨架阶段（P0–P3）可加 --allow-missing-assets，资产缺失时输出 SKIP 而不是 FAIL；
        P4 图文完成后去掉该开关，恢复强制检查
  6. 第三方协议：demo/vendor/ 下每个第三方库目录都必须带 LICENSE 文件；目录不存在时 SKIP。
     vendor 根目录只允许两份说明文件散放：README.md（来源与校验清单）、PATCHES.md（补丁记录）
  7. 脚本自测：skills/*/scripts/*.py 逐个跑 `--help`（失败或超时即 FAIL），帮助输出里列出 `--self-test`
     的再跑 `--self-test`，任何一个退出码非 0（或超时）就 FAIL；用 -B 运行，不在仓里留 __pycache__

注意：本仓恰好是 three.js 特效仓，不设「禁止 three.js / .glb」检查（与 game-dev-guide 相反）。

用法：
  python source-notes/verify_repo.py                         # 强制模式（P4 之后）
  python source-notes/verify_repo.py --allow-missing-assets  # 骨架阶段放宽视觉资产
"""
from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TEXT_EXTS = {".ps1", ".sh", ".md", ".py", ".js", ".mjs", ".html", ".css", ".json", ".glsl"}
LF_ONLY_EXTS = {".sh", ".ps1", ".py"}
SKIP_DIRS = {".git", "node_modules", "__pycache__", ".codegraph", "_frames"}
SKILLS = ("game-vfx-brief", "game-vfx-add", "game-vfx-budget", "game-vfx-eval")
SKILL_MAX_LINES = 60
SYNC_SRC = ROOT / "code"
SYNC_DST = ROOT / "skills" / "game-vfx-add" / "examples"
SYNC_IGNORE = {"README.md"}
VENDOR_DIR = ROOT / "demo" / "vendor"
LICENSE_NAMES = {"license", "license.md", "license.txt", "copying", "copying.md", "copying.txt"}
VENDOR_DOC_FILES = {"README.md", "PATCHES.md"}

# P4 图文阶段按最终清单补全；示意图要求浅 / 深两套同名同数。
REQUIRED_IMAGES = ("gif00-hero-showcase.gif", "lab-screenshot.png")
MIN_DIAGRAMS_PER_THEME = 1

errors: list[str] = []
notes: list[str] = []


def iter_files():
    for p in ROOT.rglob("*"):
        if not p.is_file():
            continue
        if any(part in SKIP_DIRS for part in p.relative_to(ROOT).parts):
            continue
        yield p


def rel(p: Path) -> str:
    return p.relative_to(ROOT).as_posix()


def check_encoding() -> None:
    for p in iter_files():
        ext = p.suffix.lower()
        if ext not in TEXT_EXTS:
            continue
        raw = p.read_bytes()
        if raw.startswith(b"\xef\xbb\xbf"):
            errors.append(f"[BOM] UTF-8 BOM detected: {rel(p)}")
        if ext in LF_ONLY_EXTS and b"\r\n" in raw:
            errors.append(f"[CRLF] Non-LF line endings in {rel(p)}")
        try:
            raw.decode("utf-8")
        except UnicodeDecodeError as exc:
            errors.append(f"[UTF8] Not valid UTF-8: {rel(p)} ({exc})")


def parse_frontmatter(text: str) -> tuple[dict[str, str], str | None]:
    """极简 YAML frontmatter 解析：只认顶层键，支持 `key: value` 与 `key: >-` 折叠块。"""
    if not text.startswith("---\n"):
        return {}, "File must start with '---' frontmatter"
    end = text.find("\n---\n", 4)
    if end == -1:
        return {}, "Missing closing '---' for frontmatter"
    fields: dict[str, str] = {}
    current: str | None = None
    for line in text[4:end].split("\n"):
        if not line.strip():
            continue
        m = re.match(r"^([A-Za-z0-9_-]+):\s*(.*)$", line)
        if m and not line.startswith((" ", "\t")):
            current = m.group(1)
            if current in fields:
                return fields, f"Duplicate key '{current}'"
            val = m.group(2).strip()
            fields[current] = "" if val in {">", ">-", "|", "|-"} else val.strip("'\"")
        elif current is not None and line.startswith((" ", "\t")):
            fields[current] = (fields[current] + " " + line.strip()).strip()
        else:
            return fields, f"Unparseable frontmatter line: {line!r}"
    return fields, None


def check_skills() -> None:
    skills_root = ROOT / "skills"
    if not skills_root.is_dir():
        errors.append("[SKILL] Missing skills/ directory")
        return
    actual = {p.name for p in skills_root.iterdir() if p.is_dir() and not p.name.startswith(".")}
    extra = actual - set(SKILLS)
    if extra:
        errors.append(f"[SKILL] Unexpected skill directories: {sorted(extra)}")
    for name in SKILLS:
        sdir = skills_root / name
        sfile = sdir / "SKILL.md"
        if not sfile.exists():
            errors.append(f"[SKILL] Missing skills/{name}/SKILL.md")
            continue
        text = sfile.read_text(encoding="utf-8")
        n_lines = len(text.splitlines())
        if n_lines > SKILL_MAX_LINES:
            errors.append(f"[SKILL] skills/{name}/SKILL.md exceeds {SKILL_MAX_LINES} lines ({n_lines})")
        fields, fm_err = parse_frontmatter(text)
        if fm_err:
            errors.append(f"[SKILL] skills/{name}/SKILL.md frontmatter error: {fm_err}")
        else:
            if set(fields) != {"name", "description"}:
                errors.append(
                    f"[SKILL] skills/{name}/SKILL.md frontmatter keys must be exactly "
                    f"['description', 'name'], got {sorted(fields)}"
                )
            if fields.get("name") != name:
                errors.append(f"[SKILL] skills/{name}/SKILL.md name='{fields.get('name')}' != '{name}'")
            if not fields.get("description"):
                errors.append(f"[SKILL] skills/{name}/SKILL.md has empty description")
        for f in sdir.rglob("*"):
            if f.is_file() and f.suffix.lower() in TEXT_EXTS:
                if "../../" in f.read_text(encoding="utf-8", errors="replace"):
                    errors.append(f"[SELF-CONTAINED] Cross-dir '../../' reference in {rel(f)}")


def check_code_sync() -> None:
    if not SYNC_SRC.is_dir():
        errors.append("[SYNC] Missing code/ directory")
        return
    src_files = {f.relative_to(SYNC_SRC) for f in SYNC_SRC.rglob("*") if f.is_file() and f.name not in SYNC_IGNORE}
    dst_files = (
        {f.relative_to(SYNC_DST) for f in SYNC_DST.rglob("*") if f.is_file() and f.name not in SYNC_IGNORE}
        if SYNC_DST.is_dir() else set()
    )
    for r in sorted(src_files - dst_files):
        errors.append(f"[SYNC] Missing example mirror: skills/game-vfx-add/examples/{r.as_posix()}")
    for r in sorted(dst_files - src_files):
        errors.append(f"[SYNC] Example without code/ source: skills/game-vfx-add/examples/{r.as_posix()}")
    for r in sorted(src_files & dst_files):
        if (SYNC_SRC / r).read_bytes() != (SYNC_DST / r).read_bytes():
            errors.append(f"[SYNC] Content drift between code/{r.as_posix()} and examples/{r.as_posix()}")
    if not src_files:
        notes.append("[INFO] [SYNC] code/ 下还没有参考实现文件（P2 补齐），镜像检查空跑通过")


def check_markdown_links() -> None:
    link_re = re.compile(r'(?:!\[[^\]]*\]\(|\[[^\]]*\]\(|src="|srcset=")([^)"\s#]+)')
    # 围栏代码块（``` 或 ~~~）与行内代码里的 [x](y) 只是示例文本，不算链接
    fence_re = re.compile(r"^[ \t]*(```|~~~).*?^[ \t]*\1[ \t]*$", re.S | re.M)
    inline_code_re = re.compile(r"(`+)[^`\n]*?\1")
    for md in iter_files():
        if md.suffix.lower() != ".md":
            continue
        txt = md.read_text(encoding="utf-8")
        txt = fence_re.sub("", txt)
        txt = inline_code_re.sub("", txt)
        for target in link_re.findall(txt):
            if target.startswith(("http://", "https://", "mailto:")):
                continue
            if not (md.parent / target).resolve().exists():
                errors.append(f"[LINK] Broken link '{target}' in {rel(md)}")


def check_images(allow_missing: bool) -> None:
    problems: list[str] = []
    img_dir = ROOT / "images"
    for name in REQUIRED_IMAGES:
        p = img_dir / name
        if not p.exists() or p.stat().st_size < 2048:
            problems.append(f"[IMG] Missing or tiny asset: images/{name}")
            continue
        try:
            from PIL import Image  # 只在资产存在时才需要 Pillow
        except ImportError:
            problems.append("[IMG] Pillow not installed (pip install pillow), cannot check dimensions")
            break
        with Image.open(p) as im:
            if im.size[0] < 100 or im.size[1] < 100:
                problems.append(f"[IMG] Invalid dimensions {im.size} for images/{name}")
    themes = {}
    for theme in ("light", "dark"):
        d = img_dir / "diagrams" / theme
        themes[theme] = {p.name for p in d.glob("fig*.png")} if d.is_dir() else set()
        if len(themes[theme]) < MIN_DIAGRAMS_PER_THEME:
            problems.append(
                f"[DIAGRAM] Expected >= {MIN_DIAGRAMS_PER_THEME} fig*.png in images/diagrams/{theme}, "
                f"got {len(themes[theme])}"
            )
    if themes["light"] != themes["dark"]:
        diff = sorted(themes["light"] ^ themes["dark"])
        problems.append(f"[DIAGRAM] light/dark diagram sets differ: {diff}")

    if not problems:
        return
    if allow_missing:
        for p in problems:
            notes.append(f"[SKIP] {p}（--allow-missing-assets 骨架阶段放宽）")
    else:
        errors.extend(problems)


def check_vendor_licenses() -> None:
    if not VENDOR_DIR.is_dir():
        notes.append("[SKIP] [VENDOR] demo/vendor/ 不存在（P2 下载第三方库后启用协议检查）")
        return
    entries = [p for p in VENDOR_DIR.iterdir() if not p.name.startswith(".")]
    if not entries:
        notes.append("[SKIP] [VENDOR] demo/vendor/ 为空")
        return
    for p in sorted(entries):
        if p.is_file():
            if p.name in VENDOR_DOC_FILES:
                continue
            errors.append(f"[VENDOR] Loose file {rel(p)}: each third-party library must live in its own folder with a LICENSE")
            continue
        has_license = any(c.is_file() and c.name.lower() in LICENSE_NAMES for c in p.iterdir())
        if not has_license:
            errors.append(f"[VENDOR] Third-party library {rel(p)}/ has no LICENSE file")


SELF_TEST_TIMEOUT_S = 300


def _run_script(script: Path, *args: str) -> subprocess.CompletedProcess:
    env = dict(os.environ, PYTHONIOENCODING="utf-8")
    return subprocess.run([sys.executable, "-B", str(script), *args], cwd=str(ROOT),
                          capture_output=True, text=True, encoding="utf-8", errors="replace",
                          timeout=SELF_TEST_TIMEOUT_S, env=env)


def _tail(proc: subprocess.CompletedProcess) -> str:
    lines = proc.stdout.strip().splitlines() or proc.stderr.strip().splitlines() or ["(no output)"]
    return lines[-1][:200]


def check_script_self_tests() -> None:
    """逐个跑 skills/*/scripts/*.py --help：失败即 FAIL；帮助里列出 --self-test 的再跑自测，非 0 即 FAIL。
    不靠匹配源码字面量（单引号、拼接等写法都不会被漏掉）。"""
    scripts = sorted((ROOT / "skills").glob("*/scripts/*.py"))
    ran = answered = 0
    for script in scripts:
        try:
            helped = _run_script(script, "--help")
        except subprocess.TimeoutExpired:
            errors.append(f"[SELFTEST] {rel(script)} --help timed out after {SELF_TEST_TIMEOUT_S}s")
            continue
        if helped.returncode != 0:
            errors.append(f"[SELFTEST] {rel(script)} --help exit {helped.returncode}: {_tail(helped)}")
            continue
        answered += 1
        if "--self-test" not in helped.stdout:
            continue
        ran += 1
        try:
            proc = _run_script(script, "--self-test")
        except subprocess.TimeoutExpired:
            errors.append(f"[SELFTEST] {rel(script)} --self-test timed out after {SELF_TEST_TIMEOUT_S}s")
            continue
        if proc.returncode != 0:
            errors.append(f"[SELFTEST] {rel(script)} --self-test exit {proc.returncode}: {_tail(proc)}")
    notes.append(f"[INFO] [SELFTEST] {answered}/{len(scripts)} script(s) answered --help; ran --self-test for {ran}")


def main() -> int:
    ap = argparse.ArgumentParser(description="game-vfx-guide repository gate")
    ap.add_argument(
        "--allow-missing-assets",
        action="store_true",
        help="骨架阶段（P0–P3）专用：视觉资产缺失时输出 SKIP 而不是 FAIL。P4 之后不要再加。",
    )
    args = ap.parse_args()
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError):
            pass

    check_encoding()
    check_skills()
    check_code_sync()
    check_markdown_links()
    check_images(args.allow_missing_assets)
    check_vendor_licenses()
    check_script_self_tests()

    for n in notes:
        print(n)
    if errors:
        print("[FAIL] Repository gate failed:")
        for e in errors:
            print("  -", e)
        return 1
    mode = "skeleton mode (visual assets relaxed)" if args.allow_missing_assets else "strict mode"
    print(
        f"[PASS] All repository gates passed in {mode}: 0 BOM, LF scripts, "
        f"{len(SKILLS)} self-contained skills <= {SKILL_MAX_LINES} lines, byte-synced code, "
        f"0 broken links, vendor licenses ok, script self-tests green."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
