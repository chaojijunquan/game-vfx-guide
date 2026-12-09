"""浏览器检查的公用部分：起停只读静态服务器、起无头浏览器、收集 console / pageerror / HTTP 错误。

退出码约定（lab_check.py / engine_check.py 共用）：
  0 全部通过；1 有失败项（含页面初始化失败、超时、断言失败）；2 只用于环境问题：没装 playwright、浏览器起不来、服务器起不来。
"""
from __future__ import annotations

import contextlib
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CHROME_ARGS = ["--enable-unsafe-webgpu", "--ignore-gpu-blocklist", "--use-angle=d3d11"]


class EnvError(RuntimeError):
    """环境问题（退出码 2）。只在没装 playwright、浏览器或服务器起不来时抛。"""


def free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def start_server() -> tuple[subprocess.Popen, int]:
    port = free_port()
    proc = subprocess.Popen([sys.executable, "-m", "http.server", str(port), "--bind", "127.0.0.1", "--directory", str(ROOT)],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(50):
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.2):
                return proc, port
        except OSError:
            if proc.poll() is not None:
                break
            time.sleep(0.1)
    proc.terminate()
    raise EnvError("静态服务器没起来")


def stop_server(proc: subprocess.Popen) -> bool:
    proc.terminate()
    try:
        proc.wait(5)
    except subprocess.TimeoutExpired:
        proc.kill()
    return proc.poll() is not None


@contextlib.contextmanager
def browser_session(channel: str = "chrome", headed: bool = False):
    """yield (playwright_browser, base_url, server_info)。服务器与浏览器都由这里起停。"""
    try:
        from playwright.sync_api import sync_playwright
    except ImportError as e:
        raise EnvError("没装 playwright（pip install playwright）") from e
    server, port = start_server()
    info = {"port": port, "pid": server.pid}
    try:
        with sync_playwright() as pw:
            launch = {"headless": not headed, "args": CHROME_ARGS}
            if channel != "chromium":
                launch["channel"] = channel
            try:
                browser = pw.chromium.launch(**launch)
            except Exception as e:  # 浏览器起不来属于环境问题
                raise EnvError(f"浏览器起不来：{type(e).__name__}: {str(e)[:200]}") from e
            remember_launch(browser, launch)
            try:
                yield browser, f"http://127.0.0.1:{port}", info
            finally:
                browser.close()
    finally:
        info["stopped"] = stop_server(server)


_LAUNCH: dict[int, dict] = {}


def remember_launch(browser, launch: dict) -> None:
    """记下 browser 的启动参数（channel / args / headless），fresh_profile 用同样的参数起一个全新用户目录的浏览器。"""
    _LAUNCH[id(browser)] = dict(launch)


def persistent_launch_options(browser, viewport: dict) -> dict:
    opts = dict(_LAUNCH.get(id(browser), {"headless": True, "args": CHROME_ARGS}))
    opts["viewport"] = viewport
    return opts


@contextlib.contextmanager
def fresh_user_data_dir():
    """每次给一个新的空用户目录，用完删掉（Chrome 的 GPU / 着色器缓存都在用户目录里）。"""
    d = tempfile.mkdtemp(prefix="vfx-fresh-profile-")
    try:
        yield d
    finally:
        shutil.rmtree(d, ignore_errors=True)


@contextlib.contextmanager
def fresh_profile(browser, viewport: dict):
    """yield 一个全新用户目录的浏览器上下文（launch_persistent_context，参数同 browser）。
    预热门禁用：同一浏览器进程里前面的页面编译过的着色器会留在进程缓存里，第二次测「预热后首播」会偏乐观（P2C-ENG-1 E0）。"""
    with fresh_user_data_dir() as d:
        ctx = browser.browser_type.launch_persistent_context(d, **persistent_launch_options(browser, viewport))
        try:
            yield ctx
        finally:
            ctx.close()


class ConsoleLog:
    """挂在 page 上收集 error / warning / pageerror / HTTP >= 400；clear() 后重新计。"""

    def __init__(self, page):
        self.items: list[dict] = []
        page.on("console", self._on_console)
        page.on("pageerror", lambda e: self.items.append({"type": "pageerror", "text": str(e)[:300]}))
        page.on("response", lambda r: r.status >= 400 and self.items.append({"type": "http", "text": f"{r.status} {r.url}"}))

    def _on_console(self, msg) -> None:
        if msg.type in ("error", "warning") or "SMOKE" in msg.text:
            self.items.append({"type": msg.type, "text": msg.text[:300]})

    def clear(self) -> None:
        self.items.clear()

    def snapshot(self) -> list[dict]:
        return list(self.items)


def check(name: str, ok: bool | None, method: str, **data) -> dict:
    status = "skip" if ok is None else ("pass" if ok else "fail")
    return {"check": name, "status": status, "method": method, **data}


def failed(name: str, method: str, exc: Exception) -> dict:
    """页面初始化失败、超时、断言异常：一律记为失败项（退出码 1），不当环境问题。"""
    return check(name, False, method, error=f"{type(exc).__name__}: {str(exc)[:400]}")
