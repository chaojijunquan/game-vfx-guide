"""自有序列帧烘焙：Playwright 无头驱动 bake.html（WebGL2 流体 + 体积渲染），拼图集、出接触表。产物默认写系统临时目录（--out 可改，别写进仓库）。

用法：
  python bake.py <preset> [--out DIR] [--tag TAG] [--frames N] [--px 128] [--ss 2] [--set k=v ...] [--preview] [--twice]
  --preview   只出接触表（不写三档图集）
  --twice     连烘两遍，比较图集 PNG 的 SHA-256（确定性）
图集：帧 0 在左上，行优先；RGB = sRGB 编码的「线性、预乘 alpha」颜色，A = 线性不透明度。
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import sys
import tempfile
import time
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
CHROME_ARGS = ["--ignore-gpu-blocklist", "--use-angle=d3d11", "--disable-gpu-vsync", "--disable-frame-rate-limit"]
BG = (11 / 255, 13 / 255, 22 / 255)  # 接触表底色（接近 D1 暗场）


def srgb_encode(x: np.ndarray) -> np.ndarray:
    x = np.clip(x, 0.0, 1.0)
    return np.where(x <= 0.0031308, x * 12.92, 1.055 * np.power(x, 1 / 2.4) - 0.055)


def srgb_decode(x: np.ndarray) -> np.ndarray:
    return np.where(x <= 0.04045, x / 12.92, np.power((x + 0.055) / 1.055, 2.4))


def dither(h: int, w: int, c: int) -> np.ndarray:
    """确定性抖动（interleaved gradient noise），每个通道错开，范围 [-0.5, 0.5) 个量化级。"""
    y, x = np.mgrid[0:h, 0:w].astype(np.float64)
    out = np.empty((h, w, c), np.float64)
    for k in range(c):
        out[..., k] = np.modf(52.9829189 * np.modf(0.06711056 * (x + 5.588238 * k) + 0.00583715 * (y + 3.14159 * k))[0])[0] - 0.5
    return out


def quantize(lin: np.ndarray) -> np.ndarray:
    """线性预乘 float (h, w, 4) → uint8：RGB 做 sRGB 编码，A 线性；空像素保持全 0。"""
    enc = np.concatenate([srgb_encode(lin[..., :3]), np.clip(lin[..., 3:], 0, 1)], axis=-1).astype(np.float64)
    q = np.floor(enc * 255.0 + 0.5 + dither(*enc.shape))
    q = np.clip(q, 0, 255)
    empty = (lin[..., 3] <= 1e-5) & (lin[..., :3].max(axis=-1) <= 1e-5)
    q[empty] = 0
    return q.astype(np.uint8)


def box(lin: np.ndarray, k: int) -> np.ndarray:
    h, w, c = lin.shape
    return lin.reshape(h // k, k, w // k, k, c).mean(axis=(1, 3))


def atlas(frames: np.ndarray, cols: int) -> np.ndarray:
    n, h, w, c = frames.shape
    rows = (n + cols - 1) // cols
    out = np.zeros((rows * h, cols * w, c), frames.dtype)
    for i in range(n):
        out[(i // cols) * h:(i // cols + 1) * h, (i % cols) * w:(i % cols + 1) * w] = frames[i]
    return out


def over_bg(q8: np.ndarray, bg=BG, gain: float = 1.0) -> np.ndarray:
    """把量化后的预乘帧合到底色上（线性空间），返回 uint8 RGB。"""
    f = q8.astype(np.float64) / 255.0
    lin = srgb_decode(f[..., :3]) * gain + (1.0 - f[..., 3:]) * srgb_decode(np.array(bg))
    return (srgb_encode(lin) * 255.0 + 0.5).astype(np.uint8)


def contact(frames8: np.ndarray, picks: list[int], scale: int, cols: int, label: str, bg=BG) -> Image.Image:
    n, h, w, _ = frames8.shape
    rows = (len(picks) + cols - 1) // cols
    sheet = Image.new("RGB", (cols * w * scale, rows * h * scale + 16), tuple(int(v * 255) for v in bg))
    d = ImageDraw.Draw(sheet)
    for j, i in enumerate(picks):
        im = Image.fromarray(over_bg(frames8[i], bg)).resize((w * scale, h * scale), Image.BICUBIC)
        x, y = (j % cols) * w * scale, (j // cols) * h * scale + 16
        sheet.paste(im, (x, y))
        d.text((x + 3, y + 2), f"#{i}", fill=(150, 160, 180))
    d.text((3, 2), label, fill=(200, 205, 215))
    return sheet


def child_pids(root: int) -> list[tuple[int, str]]:
    """root 进程的全部子孙（pid, 名字）。Windows：一次 PowerShell 查询。"""
    import subprocess
    ps = "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId),$($_.ParentProcessId),$($_.Name)\" }"
    out = subprocess.run(["powershell", "-NoProfile", "-Command", ps], capture_output=True, text=True, timeout=60).stdout
    rows = [ln.strip().split(",", 2) for ln in out.splitlines() if ln.strip().count(",") >= 2]
    kids: dict[int, list[tuple[int, str]]] = {}
    for pid, ppid, name in rows:
        if pid.isdigit() and ppid.isdigit():
            kids.setdefault(int(ppid), []).append((int(pid), name))
    found, stack = [], [root]
    while stack:
        for pid, name in kids.get(stack.pop(), []):
            found.append((pid, name)); stack.append(pid)
    return found


class Browser:
    """自己起、自己停的无头浏览器。记下本进程名下的子孙进程（Playwright 驱动和 Chrome），退出时核对都没了，剩下的按 PID 结束。"""

    def __enter__(self):
        import os
        from playwright.sync_api import sync_playwright
        self.pw = sync_playwright().start()
        self.browser = self.pw.chromium.launch(headless=True, channel="chrome", args=CHROME_ARGS)
        self.page = self.browser.new_page(viewport={"width": 400, "height": 300})
        self.pids = [(p, n) for p, n in child_pids(os.getpid()) if n.lower() != "powershell.exe"]
        self.logs: list[str] = []
        self.page.on("console", lambda m: self.logs.append(f"{m.type}: {m.text}"[:400]) if m.type in ("error", "warning") else None)
        self.page.on("pageerror", lambda e: self.logs.append("pageerror: " + str(e)[:800]))
        self.page.goto((HERE / "bake.html").as_uri())
        self.page.wait_for_function("() => window.__ready === true", timeout=30000)
        return self

    def __exit__(self, *a):
        import subprocess
        try:
            self.browser.close()
        finally:
            self.pw.stop()
        time.sleep(0.5)
        alive = subprocess.run(["powershell", "-NoProfile", "-Command", "Get-Process -Id " + ",".join(str(p) for p, _ in self.pids) + " -ErrorAction SilentlyContinue | ForEach-Object { $_.Id }"],
                               capture_output=True, text=True, timeout=60).stdout.split() if self.pids else []
        for pid in alive:
            subprocess.run(["taskkill", "/PID", pid, "/F"], capture_output=True)
        self.proc_report = {"started": len(self.pids), "left_after_close": len(alive), "killed_by_pid": [int(p) for p in alive]}
        print("[proc]", json.dumps(self.proc_report))


def parse_sets(items: list[str]) -> dict:
    out = {}
    for it in items or []:
        k, _, v = it.partition("=")
        out[k] = json.loads(v)
    return out


def bake(page, name: str, over: dict, px: int, ss: int, frames: int | None = None, log=print) -> tuple[np.ndarray, dict]:
    """返回 (frames float32 (n, px, px, 4) 线性预乘、行序自上而下, info)。"""
    t0 = time.time()
    info = page.evaluate("([n, o]) => baker.init(n, o, 0)", [name, over])
    P = page.evaluate("([n, o]) => { const p = Object.assign({}, baker.presets[n], o); delete p.glslInit; delete p.glslSrc; return p; }", [name, over])
    n = frames or P["frames"]
    out = np.zeros((n, px, px, 4), np.float32)

    def grab(extra):
        raw = base64.b64decode(page.evaluate("([px, ss, ex]) => baker.capture(px, ss, ex)", [px, ss, extra]))
        return np.frombuffer(raw, np.float32).reshape(px, px, 4)[::-1]

    if P.get("loop"):
        # 首尾相接：两份一模一样的模拟，槽 0 超前一整圈（n 帧）。第 i 帧 = 着色( cos·槽0 的场 + sin·槽1 的场 )，权重角 = i/n · 90°。
        # out[0] 是纯的 F[n]；out[n-1] 几乎是纯的 F[n-1]，它的下一帧正是 F[n] —— 混的是温度场，不是两张图，所以半透明处是「凉一点的火」而不是「暗黄」
        page.evaluate("([n, o]) => baker.init(n, o, 1)", [name, over])
        warm = P.get("warm", 0)
        page.evaluate("([a, b]) => { baker.step(a, 0); baker.step(b, 1); }", [warm + n * P["sub"], warm])
        for i in range(n):
            page.evaluate("(k) => { baker.step(k, 0); baker.step(k, 1); }", P["sub"])
            ang = (i / n) * np.pi / 2
            out[i] = grab({"slot": 0, "mixSlot": 1, "wa": float(np.cos(ang)), "wb": float(np.sin(ang)), "fade": 1.0})
        page.evaluate("() => { baker.use(1); baker.dispose(); baker.use(0); }")
    else:
        if P.get("warm"):
            page.evaluate("(k) => baker.step(k, 0)", P["warm"])
        for i in range(n):
            page.evaluate("(k) => baker.step(k, 0)", P["sub"])
            out[i] = grab({})
    info.update(preset=name, frames=n, fps=P["fps"], px=px, ss=ss, seconds=round(time.time() - t0, 2), params=P)
    log(f"[bake] {name}: {n} 帧 {px}px ss{ss}，N={info['N']}，{info['seconds']} s，{info['renderer'][:60]}")
    return out, info


def save_set(frames: np.ndarray, info: dict, out_dir: Path, name: str, cols: int = 8) -> dict:
    out_dir.mkdir(parents=True, exist_ok=True)
    n, px = frames.shape[0], frames.shape[1]
    res = {}
    for tier, k in (("1024", 1), ("512", 2), ("256", 4)):
        fr = frames if k == 1 else np.stack([box(f, k) for f in frames])
        q = quantize(atlas(fr, cols).astype(np.float64))
        path = out_dir / f"{name}_{cols}x{(n + cols - 1) // cols}_{q.shape[1]}.png"
        Image.fromarray(q, "RGBA").save(path, optimize=False, compress_level=9)
        res[tier] = {"file": path.name, "size": [int(q.shape[1]), int(q.shape[0])], "cell": px // k, "gpu_kb_rgba8": q.shape[0] * q.shape[1] * 4 // 1024,
                     "png_kb": round(path.stat().st_size / 1024, 1), "sha256": hashlib.sha256(path.read_bytes()).hexdigest()}
    return res


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("preset")
    ap.add_argument("--out", default=str(Path(tempfile.gettempdir()) / "vfx-bake"))
    ap.add_argument("--tag", default="")
    ap.add_argument("--frames", type=int)
    ap.add_argument("--px", type=int, default=128)
    ap.add_argument("--ss", type=int, default=3)
    ap.add_argument("--set", nargs="*", default=[])
    ap.add_argument("--preview", action="store_true")
    ap.add_argument("--twice", action="store_true")
    ap.add_argument("--picks", type=int, default=16)
    ap.add_argument("--zoom", help="逗号分隔的帧号：另出一张 3 倍双线性放大的近看图")
    args = ap.parse_args()
    over = parse_sets(args.set)
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    tag = args.preset + (("_" + args.tag) if args.tag else "")
    with Browser() as b:
        try:
            frames, info = bake(b.page, args.preset, over, args.px, args.ss, args.frames)
        except Exception as e:
            print("FAILED:", str(e)[:3000]); print("\n".join(b.logs[-10:])); return 1
        n = frames.shape[0]
        f8 = np.stack([quantize(f.astype(np.float64)) for f in frames])
        picks = [round(i * (n - 1) / (args.picks - 1)) for i in range(args.picks)]
        a = frames[..., 3]
        stats = {"alpha_max": [round(float(a[i].max()), 3) for i in picks], "cover": [round(float((a[i] > 0.02).mean()), 3) for i in picks],
                 "edge_alpha_max": round(float(max(a[:, 0].max(), a[:, -1].max(), a[:, :, 0].max(), a[:, :, -1].max())), 5),
                 "near_edge_alpha_max": round(float(max(a[:, 4].max(), a[:, -5].max(), a[:, :, 4].max(), a[:, :, -5].max())), 4),
                 "rgb_max": round(float(frames[..., :3].max()), 3), "white_frac_max": round(float(((frames[..., :3].min(axis=-1) > 0.8).mean(axis=(1, 2))).max()), 4)}
        contact(f8, picks, 2, 8 if args.picks > 8 else args.picks, f"{tag}  {n}f @{info['fps']}fps  N={info['N']}").save(out_dir / f"{tag}_sheet.png")
        if args.zoom:
            zi = [int(x) for x in args.zoom.split(",")]
            zs = Image.new("RGB", (len(zi) * args.px * 3, args.px * 3), tuple(int(v * 255) for v in BG))
            for j, i in enumerate(zi):
                zs.paste(Image.fromarray(over_bg(f8[i])).resize((args.px * 3, args.px * 3), Image.BILINEAR), (j * args.px * 3, 0))
            zs.save(out_dir / f"{tag}_zoom.png")
        print("[stats]", json.dumps(stats))
        print("[sheet]", out_dir / f"{tag}_sheet.png")
        if not args.preview:
            res = save_set(frames, info, out_dir, tag)
            np.save(out_dir / f"{tag}_frames.npy", frames)
            if args.twice:
                frames2, _ = bake(b.page, args.preset, over, args.px, args.ss, args.frames)
                res2 = save_set(frames2, info, out_dir / "_twice", tag)
                same = {k: res[k]["sha256"] == res2[k]["sha256"] for k in res}
                diff = float(np.abs(frames - frames2).max())
                print("[determinism] 同一页面连烘两遍：PNG 逐字节一致 =", same, "；float 帧最大差 =", diff)
                info["determinism"] = {"png_identical": same, "float_max_abs_diff": diff}
            info["atlases"] = res
            info["layout"] = {"cols": 8, "rows": (n + 7) // 8, "order": "帧 0 在左上，行优先", "encoding": "RGB = sRGB 编码的线性预乘色；A = 线性不透明度"}
            (out_dir / f"{tag}_manifest.json").write_text(json.dumps(info, ensure_ascii=False, indent=1), encoding="utf-8")
            print("[atlas]", json.dumps({k: [v["file"], v["gpu_kb_rgba8"], v["png_kb"], v["sha256"][:12]] for k, v in res.items()}))
        if b.logs:
            print("[console]", "\n".join(b.logs[-8:]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
