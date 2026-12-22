#!/usr/bin/env python3
"""技能元数据与安装脚本门禁。八个姊妹仓各放一份，内容逐字节相同；要改就八份一起改。

用法：python -B source-notes/check_skill_meta.py        （退出 0 = 通过，1 = 有问题）
检查：
  1. frontmatter 只有 name 与 description，name 等于目录名，描述不含尖括号；
  2. 折叠写法（>-）的描述分两行：第一行 ≤ 196 列、合计 ≤ 400 列（中文按 2 列算）；
  3. 描述里点名的技能真实存在；
  4. 两个安装脚本都覆盖九个目录，无 BOM，LF 换行；
  5. 本机有 Windows PowerShell 5.1 时，install_skills.ps1 能被它解析；
  6. README 里八个姊妹仓都出现过（新增姊妹仓时改 REPOS 与 SKILLS，八份一起换）；
  7. 技能文档里的命令能照抄：脚本、templates/ 等文件在本技能目录里，子命令和参数在脚本里找得到。
"""
from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
import unicodedata
from pathlib import Path

MAX_FIRST, MAX_TOTAL = 196, 400
ENDS = (".claude", ".codex", ".agents", ".gemini/config", ".gemini", ".kimi-code", ".kimi", ".cursor", ".grok")
SKILLS = frozenset(
    "game-design-brief game-design-loop game-design-balance game-design-review "
    "game-dev-principles game-dev-process game-combat-rules game-combat-ai game-turnbased-vfx game-strategy-ui "
    "game-gear-paperdoll game-progression game-world-exploration game-economy-survival game-building-domain "
    "game-quests-narrative game-action-core game-action-fantasy game-action-wuxia game-action-xianxia game-action-iso-arpg "
    "game-hit-feel-brief game-hit-feel-add game-hit-feel-eval "
    "game-vfx-brief game-vfx-add game-vfx-budget game-vfx-eval "
    "game-ui-brief game-ui-layout game-ui-add game-ui-eval "
    "game-aesthetics-brief game-aesthetics-eval game-aesthetics-compare game-aesthetics-fix game-aesthetics-verdict "
    "painterly-chibi-3d-brief painterly-chibi-3d-add painterly-chibi-3d-eval "
    "game-playtest-brief game-playtest-run game-playtest-eval game-playtest-gate".split()
)
REPOS = ("game-design-guide", "game-dev-guide", "game-hit-feel-guide", "game-vfx-guide", "game-ui-guide",
         "game-aesthetics-guide", "game-painterly-chibi-3d-guide", "game-playtest-guide")
CMD = re.compile(r"\b(?:python3?|node)\s+(?:-B\s+)?([\w./-]+\.(?:py|mjs))([^\n`]*)")
LOCAL = ("scripts/", "templates/", "configs/", "references/", "examples/")
PS51 = ("$e=$null; [void][Management.Automation.Language.Parser]::ParseFile($env:PS1_PATH,[ref]$null,[ref]$e); @($e).Count")


def width(text: str) -> int:
    return sum(2 if unicodedata.east_asian_width(c) in "WF" else 1 for c in text)


def check_descriptions(root: Path) -> list[str]:
    problems: list[str] = []
    for md in sorted((root / "skills").glob("*/SKILL.md")):
        name = md.parent.name
        m = re.match(r"---\nname: (\S+)\ndescription: ?(.*?)\n---\n", md.read_text(encoding="utf-8"), re.S)
        if not m or m.group(1) != name:
            problems.append(f"[META] {name}: frontmatter 只能有 name（等于目录名）和 description")
            continue
        raw = m.group(2)
        lines = [x.strip() for x in raw.splitlines()[1:]] if raw.startswith(">-") else [raw.strip().strip('"')]
        text = " ".join(lines)
        if "<" in text or ">" in text:
            problems.append(f"[META] {name}: 描述含尖括号，官方校验器会拒收")
        if raw.startswith(">-") and (len(lines) != 2 or width(lines[0]) > MAX_FIRST or width(text) > MAX_TOTAL):
            problems.append(f"[META] {name}: 描述 {len(lines)} 行，首行 {width(lines[0])}/{MAX_FIRST} 列，合计 {width(text)}/{MAX_TOTAL} 列")
        for ref in re.findall(r"(?<![\w-])(?:game|painterly)-[a-z0-9]+(?:-[a-z0-9]+)*(?:-\*)?", text):
            hit = any(s.startswith(ref[:-1]) for s in SKILLS) if ref.endswith("*") else ref in SKILLS
            if not hit:
                problems.append(f"[META] {name}: 描述点名了不存在的技能 {ref}")
    return problems


def check_installers(root: Path) -> list[str]:
    problems: list[str] = []
    for script in ("install_skills.ps1", "install_skills.sh"):
        data = (root / "scripts" / script).read_bytes()
        if data.startswith(b"\xef\xbb\xbf") or b"\r" in data:
            problems.append(f"[INSTALL] {script}: 要 UTF-8 无 BOM + LF")
        text = data.decode("utf-8").replace("\\", "/")
        missing = [end for end in ENDS if f"{end}/skills" not in text]
        if missing:
            problems.append(f"[INSTALL] {script}: 缺目录 {missing}")
    shell = shutil.which("powershell.exe")
    if shell is None:
        print("[INFO] [INSTALL] 没有 powershell.exe，PowerShell 5.1 解析未测")
        return problems
    env = {**os.environ, "PS1_PATH": str(root / "scripts" / "install_skills.ps1")}
    out = subprocess.run([shell, "-NoProfile", "-Command", PS51], env=env, capture_output=True, text=True, errors="replace")
    if out.stdout.strip() != "0":
        problems.append(f"[INSTALL] install_skills.ps1: PowerShell 5.1 解析出 {out.stdout.strip() or '未知'} 个错误")
    return problems


def check_readme(root: Path) -> list[str]:
    text = (root / "README.md").read_text(encoding="utf-8")
    missing = [name for name in REPOS if name not in text]
    return [f"[META] README.md 姊妹仓表缺 {missing}"] if missing else []


def check_commands(root: Path) -> list[str]:
    problems: list[str] = []
    for skill in sorted(p.parent for p in (root / "skills").glob("*/SKILL.md")):
        for doc in (skill / "SKILL.md", *sorted((skill / "references").glob("*.md"))):
            if doc.name.startswith("field-cases-"):
                continue  # 案例原文里的命令是叙述，不是让人照抄的
            text = re.sub(r"\\\n\s*", " ", doc.read_text(encoding="utf-8"))
            for script, rest in CMD.findall(text):
                where = f"[CMD] {doc.relative_to(root).as_posix()}: {(script + rest)[:80].strip()}"
                if not (skill / script).is_file():
                    problems.append(f"{where} → 技能目录里没有 {script}")
                    continue
                source = (skill / script).read_text(encoding="utf-8").replace('\\"', '"').replace("'", '"')
                words = re.sub(r"[\[\]]", " ", rest.split("  #")[0]).split()
                for word in words:
                    flag = re.split(r"[=|]", word)[0]
                    if flag.startswith("--") and f'"{flag}"' not in source:
                        problems.append(f"{where} → 没有参数 {flag}")
                    if word.startswith(LOCAL) and not set("<*{…") & set(word) and not (skill / word).exists():
                        problems.append(f"{where} → 技能目录里没有 {word}")
                if "add_parser(" in source and words and re.fullmatch(r"[a-z][a-z-]*", words[0]) and f'"{words[0]}"' not in source:
                    problems.append(f"{where} → 没有子命令 {words[0]}")
    return problems


def run(root: Path) -> list[str]:
    return check_descriptions(root) + check_installers(root) + check_readme(root) + check_commands(root)


if __name__ == "__main__":
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8")
    found = run(Path(__file__).resolve().parents[1])
    print("\n".join(found) or "[PASS] 技能元数据与安装脚本通过")
    sys.exit(1 if found else 0)
