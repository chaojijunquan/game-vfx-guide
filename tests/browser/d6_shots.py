#!/usr/bin/env python3
"""d6_shots.py —— D6「预警法阵 → 陨石」验收图工具（美术迭代、验收看图用）。截图只写仓库外的目录。

按 __lab.seek(t) 逐个时刻截画布，每组拼成一条帧条（每格下面标时刻与说明）；组的格式与 d5_shots.py 相同（复用它的 shoot_group）。
--preset accept 一次出全套验收图（任务书 ART-D6 第 5 条）：
  near_strip / mid_strip      近景、中景按真实帧率取的帧条：法阵揭示、预警、陨石入场、命中、余波、结束后一帧
  noon_compare                正午预警对比（暗场 / 正午 × 中景 / 近景，同一时刻）
  ground_contact              落地贴地交界特写（近景裁一块放大：冲击壳底边、贴地环、焦坑熔缝）
  tiers_compare               三档对比（high / med / low，同一时刻：命中后 0.25 s）
  webgl_compare               WebGL2 对比（WebGPU / WebGL2，同一时刻）
  compute_compare             compute 击飞 vs quarks 爆散（high WebGPU / high WebGL2 回退，飞散中段）
  ART-D6-FIX 加的关键帧条：countdown_end（预兆收尾：笔画收拢、外圈留到命中前一帧）、impact_close_fine / impact_mid_fine（命中前后逐帧：
  陨石着地、爆炸从接触点长出来、贴地气浪）、aftermath（余韵）、rapid_noon_close / rapid_dark_mid（连放：暗画的弱化版、烟量）
  ART-D6-FIX2 加的关键帧条：rapid_wall_s7、hit_window_high / med / low、ring_closed、fizzle / fizzle_noon_mid、low_head、noon_rapid_haze（见 fix2_groups）
用法：
  python tests/browser/d6_shots.py --out <仓外目录> --preset accept
  python tests/browser/d6_shots.py --out <仓外目录> --groups <json>
退出码：0 截完且 console 没有 error；1 有页面错误；2 环境问题或输出目录在仓库里。
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _harness import EnvError, browser_session  # noqa: E402
from d5_shots import shoot_group  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
BASE = "fx=D6&seed=1&hud=0&paused=1"
# 真实帧率：60 fps 的步上取（1/60 的整数倍）
F = lambda n: round(n / 60, 4)  # noqa: E731
STRIP_T = [F(3), F(18), F(36), F(60), F(90), F(96), F(97), F(102), F(112), F(130), F(160), F(200), F(217)]
# 帧条标签用英文（截图字体没有中文字形）：外圈半圈读得出 / 外圈合拢法阵在画 / 法阵画完倒计时 / 陨石在天上 / 越近越亮照亮法阵 / 落地前一帧 / 命中 /
# 冲击壳 + 爆炸 / 碎屑飞出 / 熔缝扬尘 / 转烟冷却 / 淡出 / 结束后一帧
STRIP_L = ["ring half: readable", "ring closed, sigil drawing", "sigil done, countdown", "meteor in sky", "nearer = brighter, lights sigil",
           "frame before hit", "hit", "shock shell + blast", "debris out", "molten cracks, dust", "to smoke, cooling", "fade", "frame after end"]


def accept_groups() -> list[dict]:
    g = [
        {"name": "near_strip", "qs": BASE + "&cam=close", "times": STRIP_T, "labels": STRIP_L, "cols": 5, "cell": 0.5},
        {"name": "mid_strip", "qs": BASE, "times": STRIP_T, "labels": STRIP_L, "cols": 5, "cell": 0.5},
    ]
    for bg in ("", "&bg=noon"):
        for cam in ("", "&cam=close"):
            tag = ("noon" if bg else "dark") + ("_close" if cam else "_mid")
            g.append({"name": f"_noon_{tag}", "qs": BASE + bg + cam, "times": [F(3), F(36), F(90)], "single": True})
    g.append({"name": "_contact", "qs": BASE + "&cam=close", "times": [F(106), F(130), F(170)], "crop": [180, 300, 600, 220], "zoom": 2, "single": True})
    for tier in ("high", "med", "low"):
        g.append({"name": f"_tier_{tier}", "qs": BASE + f"&tier={tier}", "times": [F(96), F(111), F(150)], "single": True})
    for be in ("", "&forceWebGL=1"):
        tag = "webgl" if be else "webgpu"
        g.append({"name": f"_be_{tag}", "qs": BASE + be, "times": [F(60), F(108), F(150)], "single": True})
        g.append({"name": f"_cmp_{tag}", "qs": BASE + be + "&cam=close", "times": [F(110), F(125)], "single": True})
    fine = [F(94), F(95), F(96), F(97), F(98), F(100), F(102), F(106)]
    fine_l = ["-3f", "-2f", "-1f (meteor on ground)", "hit", "+1f", "+3f", "+5f", "+9f"]
    g += [
        {"name": "countdown_end", "qs": BASE, "times": [1.2, F(81), F(87), F(92), F(95), F(96)],
         "labels": ["strokes full", "collapse starts", "collapsing", "collapsed", "-2f", "-1f: ring still on"], "cols": 3, "cell": 0.5},
        {"name": "impact_close_fine", "qs": BASE + "&cam=close", "times": fine, "labels": fine_l, "cols": 4, "cell": 0.5},
        {"name": "impact_mid_fine", "qs": BASE, "times": fine, "labels": fine_l, "cols": 4, "cell": 0.5},
        {"name": "aftermath", "qs": BASE, "times": [2.2, 2.5, 2.8, 3.2, 3.5, F(217)], "labels": ["cracks", "smoke", "settle", "cool", "fade", "after end"],
         "cols": 3, "cell": 0.5},
        # ART-D6-FIX2：闪光闸改成按段数限，gap 0.4 放行第 0 / 2.4 / 4.8 s 施放的、gap 0.3 放行第 0 / 2.1 / 4.2 s 施放的（命中在施放后 1.617 s）
        {"name": "rapid_noon_close", "qs": "fx=D6&seed=7&hud=0&paused=1&gap=0.4&bg=noon&cam=close", "times": [1.2, 1.65, 2.4, 2.8, 4.05, 5.3],
         "labels": ["a", "b full hit", "c dim", "d dim", "e next full hit", "f dim"], "cols": 3, "cell": 0.5},
        {"name": "rapid_dark_mid", "qs": "fx=D6&seed=7&hud=0&paused=1&gap=0.3", "times": [1.2, 1.65, 2.4, 2.8, 3.75, 5.3],
         "labels": ["a", "b full hit", "c dim", "d dim", "e next full hit", "f dim"], "cols": 3, "cell": 0.5},
    ]
    g += fix2_groups()
    return g


def fix2_groups() -> list[dict]:
    """ART-D6-FIX2 加的关键帧条：
    rapid_wall_s7     连放旧焦坑上落新一发（复审证据 w_rapid_s7_noonclose 的 5.233–5.400 s）：新一发的贴地环在旧焦坑、暗法阵上面，冲击壳是贴地尘喷不是玻璃墙
    hit_window_tiers  三档近景命中前后逐帧（−1f / 命中 / +1f / +3f）：命中那一帧不比前一帧暗、火团不缩
    ring_closed       预警外圈、内双圈画完（近景 / 中景）：整圈合拢，没有缺口、接缝
    fizzle            被闪光闸拒掉的暗火一发（暗场近景、正午中景）：暗火 + 烟柱，不只是一小团褐烟
    low_head          low 档陨石入场（没有火尾）：火团头顺着速度拉长、烟迹够密，读得出方向
    noon_rapid_haze   正午连放 2.8–3.2 s 全画面：左上不再罩一层蓝灰雾"""
    rw = "fx=D6&seed=7&hud=0&paused=1&gap=0.4&bg=noon&cam=close"
    g = [{"name": "rapid_wall_s7", "qs": rw, "times": [5.2333, 5.25, 5.2667, 5.2833, 5.3, 5.4],
          "labels": ["5.233", "5.250", "5.267", "5.283", "5.300", "5.400"], "cols": 3, "cell": 0.5}]
    hw = [F(96), F(97), F(98), F(100)]
    for tier in ("high", "med", "low"):
        g.append({"name": f"hit_window_{tier}", "qs": BASE + f"&tier={tier}&cam=close", "times": hw, "labels": ["-1f", "hit", "+1f", "+3f"],
                  "cols": 4, "cell": 0.5})
    g += [
        {"name": "ring_closed", "qs": BASE + "&cam=close", "times": [F(30), F(48), F(72)], "labels": ["ring closed", "inner closed", "countdown"],
         "cols": 3, "cell": 0.5},
        {"name": "fizzle", "qs": "fx=D6&seed=7&hud=0&paused=1&gap=0.4&cam=close", "times": [2.05, 2.25, 2.6, 3.0],
         "labels": ["dim hit", "+0.25 s", "+0.6 s", "+1.0 s"], "cols": 4, "cell": 0.5},
        {"name": "fizzle_noon_mid", "qs": "fx=D6&seed=7&hud=0&paused=1&gap=0.4&bg=noon", "times": [2.05, 2.25, 2.6, 3.0],
         "labels": ["dim hit", "+0.25 s", "+0.6 s", "+1.0 s"], "cols": 4, "cell": 0.5},
        {"name": "low_head", "qs": BASE + "&tier=low&cam=close", "times": [F(70), F(84), F(90), F(95)], "labels": ["in sky", "nearer", "near", "-2f"],
         "cols": 4, "cell": 0.5},
        {"name": "noon_rapid_haze", "qs": "fx=D6&seed=7&hud=0&paused=1&gap=0.4&bg=noon", "times": [2.8, 3.0, 3.2], "labels": ["2.8", "3.0", "3.2"],
         "cols": 3, "cell": 0.5},
    ]
    return g


def grid(out: Path, name: str, rows: list[tuple[str, list[Path]]], cell: float = 0.5) -> None:
    """把单帧图按行拼起来：每行左边一列行名、每格下面标文件里的时刻。"""
    ims = [[Image.open(p) for p in ps] for _, ps in rows]
    w, h = ims[0][0].size
    cw, ch = int(w * cell), int(h * cell)
    lab = 150
    cols = max(len(r) for r in ims)
    sheet = Image.new("RGB", (lab + cw * cols, (ch + 20) * len(rows)), (16, 16, 20))
    dr = ImageDraw.Draw(sheet)
    for r, ((title, ps), row) in enumerate(zip(rows, ims)):
        y = r * (ch + 20)
        dr.text((6, y + ch // 2), title, fill=(230, 230, 230))
        for c, (p, im) in enumerate(zip(ps, row)):
            sheet.paste(im.resize((cw, ch), Image.Resampling.LANCZOS), (lab + c * cw, y))
            dr.text((lab + c * cw + 6, y + ch + 3), p.stem.split("_t")[-1] + " s", fill=(200, 200, 200))
    sheet.save(out / f"{name}.png")


def compose(out: Path) -> None:
    pick = lambda pre: sorted(out.glob(f"{pre}_t*.png"))  # noqa: E731
    grid(out, "noon_compare", [(t, pick(f"_noon_{t}")) for t in ("dark_mid", "noon_mid", "dark_close", "noon_close")])
    grid(out, "ground_contact", [("close-up x2", pick("_contact"))], cell=0.6)
    grid(out, "tiers_compare", [(t, pick(f"_tier_{t}")) for t in ("high", "med", "low")])
    grid(out, "webgl_compare", [("WebGPU", pick("_be_webgpu")), ("WebGL2", pick("_be_webgl"))])
    grid(out, "compute_compare", [("compute (WebGPU)", pick("_cmp_webgpu")), ("quarks (WebGL2)", pick("_cmp_webgl"))])
    for p in out.glob("_*.png"):
        p.unlink()


def main() -> int:
    ap = argparse.ArgumentParser(description="D6 验收图工具（看图用）")
    ap.add_argument("--out", required=True)
    ap.add_argument("--preset", choices=["accept"])
    ap.add_argument("--groups")
    ap.add_argument("--channel", default="chrome")
    a = ap.parse_args()
    out = Path(a.out).resolve()
    try:
        out.relative_to(ROOT)
        print("输出目录不能在仓库里")
        return 2
    except ValueError:
        pass
    out.mkdir(parents=True, exist_ok=True)
    groups = accept_groups() if a.preset == "accept" else json.loads(Path(a.groups).read_text(encoding="utf-8"))
    res = []
    try:
        with browser_session(a.channel) as (browser, base, _info):
            for g in groups:
                ctx = browser.new_context(viewport={"width": 1400, "height": 900}, device_scale_factor=1)
                try:
                    res.append(shoot_group(ctx.new_page(), base, out, g))
                finally:
                    ctx.close()
    except EnvError as e:
        print(json.dumps({"env_error": str(e)}, ensure_ascii=False))
        return 2
    if a.preset == "accept":
        compose(out)
    print(json.dumps([{"name": r["name"], "errors": r["errors"]} for r in res], ensure_ascii=False, indent=1))
    return 1 if any(r["errors"] for r in res) else 0


if __name__ == "__main__":
    sys.exit(main())
