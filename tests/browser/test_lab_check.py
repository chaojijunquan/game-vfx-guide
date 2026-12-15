"""lab_check.py 里不启浏览器的部分。"""
from __future__ import annotations

import unittest

from lab_check import JS_OVERDRAW_BREAKDOWN, OVERDRAW_METRIC, d1_budget, overdraw_peaks, shake_boxes
from _metrics import expand_bbox


def _st(p95, mx, fpc, cov=1.0):
    return {"p95": p95, "max": mx, "fragmentsPerCovered": fpc, "coveredPct": cov, "covered": 10, "fragments": 10 * fpc, "saturated": False}


def _frame(step, fire, imp, surv=1):
    groups = {}
    if fire is not None:
        groups["D1-fireball"] = {"rasterized": _st(*fire), "surviving": _st(surv, surv, surv)}
    if imp is not None:
        groups["D1-impact"] = {"rasterized": _st(*imp), "surviving": _st(surv, surv, surv)}
    return {"step": step, "t": step / 60, "groups": groups, "total": {"rasterized": _st(9, 9, 9), "surviving": _st(1, 1, 1)}}


def _budget(tier):
    return {
        "platform": "pc", "tier": tier,
        "effects": [{"id": "D1-fireball", "particles": 70, "emitters": 3, "draw_calls": 7},
                    {"id": "D1-impact", "particles": 80, "emitters": 5, "draw_calls": 12}],
        "scene": {"global_particles": 140, "frame_draw_calls": 38, "peak_concurrent_effects": 4},
        "_meta": {"backend": "WebGPU", "peak_flashes_per_s": 0},
    }


class ShakeBoxesTest(unittest.TestCase):
    def test_shake_boxes_use_body_box(self):
        # 钉相机反证要测接触表实际用的本体框，不是「任何差异」框（被照亮的地面会让它满屏）。
        m = {"bbox": (1, 208, 956, 540), "body_bbox": (452, 245, 497, 287)}
        raw, box = shake_boxes(m, 962, 542)
        self.assertEqual(raw, (452, 245, 46, 43))
        self.assertEqual(box, expand_bbox(452, 245, 497, 287, 962, 542))

    def test_shake_boxes_without_body_is_full_frame(self):
        m = {"bbox": None, "body_bbox": None}
        self.assertEqual(shake_boxes(m, 962, 542), ((0, 0, 962, 542), (0, 0, 962, 542)))


class OverdrawPeaksTest(unittest.TestCase):
    def test_peak_is_the_frame_with_the_highest_rasterized_p95(self):
        frames = [_frame(10, (2, 3, 1.5), None), _frame(70, (3, 12, 2.0), (4, 20, 2.5)), _frame(71, (3, 5, 1.8), (6, 9, 3.1)),
                  _frame(80, None, (6, 30, 2.0))]
        p = overdraw_peaks(frames)
        self.assertEqual(p["D1-fireball"]["p95"], 3)
        self.assertEqual(p["D1-fireball"]["step"], 70)  # 同为 3 时取 max 更大的那一帧
        self.assertEqual(p["D1-fireball"]["max"], 12)
        self.assertEqual(p["D1-impact"]["p95"], 6)
        self.assertEqual(p["D1-impact"]["step"], 80)
        self.assertEqual(p["D1-impact"]["max"], 30)
        self.assertEqual(p["D1-impact"]["fragmentsPerCovered"], 2.0)
        self.assertEqual(p["D1-impact"]["peakMax"], 30)
        self.assertEqual(p["scene"]["p95"], 9)
        self.assertIn("survivingP95", p["D1-impact"])

    def test_no_frames_means_no_peak(self):
        self.assertEqual(overdraw_peaks([]), {})


class D1BudgetTest(unittest.TestCase):
    def _gpu(self, backend="WebGPU"):
        return {"available": True, "backend": backend, "scale": 0.5, "size": [480, 270], "everySteps": 1, "untilStep": 240,
                "frames": [_frame(70, (3, 12, 2.0), (4, 20, 2.5)), _frame(80, (2, 4, 1.0), (6, 30, 2.0))],
                "breakdown": {"D1-impact": {"step": 80, "units": [{"name": "impact.billows", "p95Without": 4}]}}}

    def test_overdraw_layers_come_from_the_gpu_p95(self):
        out = d1_budget({t: _budget(t) for t in ("high", "med", "low")}, {t: self._gpu() for t in ("high", "med", "low")}, "test")
        fx = {e["id"]: e for e in out["effects"]}
        self.assertEqual(fx["D1-fireball"]["overdraw_layers"], 3)
        self.assertEqual(fx["D1-impact"]["overdraw_layers"], 6)
        meta = out["_meta"]
        self.assertNotIn("overdraw_bbox_upper_bound_not_budget_metric", meta)
        od = meta["overdraw"]
        self.assertEqual(od["metric"], OVERDRAW_METRIC)
        self.assertEqual(od["backend"], "WebGPU")
        imp = od["tiers"]["high"]["D1-impact"]
        # ENG-2b-FIX：layers 是预算口径的层数读数，覆盖区 p95 改名 covered_p95（旧读数没有 layers 时按 p95 算，这里 = 6）
        self.assertEqual(imp["layers"], 6)
        for key in ("layers", "covered_p95", "p95_multi", "max", "fragments_per_covered", "covered_pct", "step", "t_s", "surviving_p95",
                    "hot_area_limit", "hot_area_pct"):
            self.assertIn(key, imp)
        self.assertEqual(imp["step"], 80)
        self.assertEqual(imp["max"], 30)
        self.assertEqual(od["breakdown"]["D1-impact"]["units"][0]["name"], "impact.billows")
        self.assertEqual(meta["tiers"]["low"]["D1-impact"]["overdraw_layers"], 6)

    def test_unavailable_gpu_leaves_the_field_unmeasured_not_zero(self):
        gpu = {"available": False, "backend": "WebGL2", "error": "读回失败"}
        out = d1_budget({t: _budget(t) for t in ("high", "med", "low")}, {t: gpu for t in ("high", "med", "low")}, "test")
        for e in out["effects"]:
            self.assertNotIn("overdraw_layers", e)
        self.assertIn("读回失败", out["_meta"]["overdraw_layers"])


class FluidCheckHookPathTest(unittest.TestCase):
    """fluid_check.py --hook 只收站点根绝对路径（第 2 次返修：Git Bash 把 /code/... 改写成 C:/Program Files/Git/code/...，回读核对拿改写后的值比自己、拦不住）。"""

    def test_hook_path(self):
        import fluid_check
        self.assertTrue(fluid_check.hook_path_ok("/code/threejs/fluid/fluid-passes.js"))
        for bad in ("C:/Program Files/Git/code/threejs/fluid/fluid-passes.js", "code/threejs/x.js", "//host/x.js", "/code/../x.js", "/C:/x.js", "\\code\\x.js", "/code/x.txt"):
            self.assertFalse(fluid_check.hook_path_ok(bad), bad)


if __name__ == "__main__":
    unittest.main()


class OverdrawEng2bTest(unittest.TestCase):
    """ENG-2a 审查的 P2：255 层饱和要一路带到峰值、预算 JSON；逐单元拆分前先同步可见性。"""

    def test_saturation_is_carried_into_peaks_and_budget(self):
        hot = _frame(10, (6, 255, 3), (6, 200, 3))
        hot["groups"]["D1-fireball"]["rasterized"]["saturated"] = True
        later = _frame(20, (7, 40, 3), (4, 30, 3))  # p95 更高、但这一帧没饱和
        pk = overdraw_peaks([hot, later])
        self.assertEqual(pk["D1-fireball"]["step"], 20)
        self.assertTrue(pk["D1-fireball"]["saturated"])  # 整段里饱和过就带着（这一帧的 p95 读数封顶在 255 层以内，可能偏低）
        self.assertFalse(pk["D1-impact"]["saturated"])
        gpu = {"available": True, "backend": "WebGPU", "scale": 0.5, "size": [480, 270], "everySteps": 1, "untilStep": 20,
               "frames": [hot, later], "breakdown": {}}
        out = d1_budget({t: _budget(t) for t in ("high", "med", "low")}, {t: gpu for t in ("high", "med", "low")}, "test")
        row = out["_meta"]["overdraw"]["tiers"]["high"]["D1-fireball"]
        self.assertTrue(row["saturated"])
        self.assertIn("D1-fireball", out["_meta"]["overdraw"]["saturated"])
        self.assertNotIn("D1-impact", out["_meta"]["overdraw"]["saturated"])

    def test_breakdown_syncs_visibility_after_seek(self):
        js = JS_OVERDRAW_BREAKDOWN
        i_seek, i_br = js.index("__lab.seek("), js.index("__lab.overdraw.breakdown()")
        i_sync = js.index("beforeRender()", i_seek)
        self.assertLess(i_sync, i_br)  # seek 之后、拆分之前先 beforeRender（扰动网格的可见性在 beforeRender 里设）


def _st2(p95, layers, mx, hot):
    return {"p95": p95, "layers": layers, "p95Multi": layers, "multiCovered": 100, "max": mx, "fragmentsPerCovered": 2.0,
            "coveredPct": 10.0, "covered": 10, "fragments": 20, "saturated": False, "hotPct": {"3": hot[0], "4": hot[1], "5": hot[2]}}


class OverdrawLayersFixTest(unittest.TestCase):
    """ENG-2b-FIX 第 2 条：峰值帧按 layers 挑，overdraw_layers 填 layers；另报 overdraw_hot_area（本档上限以上的像素占屏比，取整段最大）。"""

    def _frames(self):
        # 第 10 步：覆盖区 p95 13、layers 13；第 20 步：一张大薄片把 p95 稀释到 10，但 layers 14（更热）
        a = {"step": 10, "t": 10 / 60, "groups": {"D1-impact": {"rasterized": _st2(13, 13, 25, (6.0, 4.0, 2.0)), "surviving": _st2(7, 7, 9, (0, 0, 0))}},
             "total": {"rasterized": _st2(13, 13, 25, (6.0, 4.0, 2.0)), "surviving": _st2(7, 7, 9, (0, 0, 0))}}
        b = {"step": 20, "t": 20 / 60, "groups": {"D1-impact": {"rasterized": _st2(10, 14, 25, (5.0, 3.0, 2.5)), "surviving": _st2(8, 8, 9, (0, 0, 0))}},
             "total": {"rasterized": _st2(10, 14, 25, (5.0, 3.0, 2.5)), "surviving": _st2(8, 8, 9, (0, 0, 0))}}
        return [a, b]

    def test_peak_frame_and_budget_use_layers(self):
        pk = overdraw_peaks(self._frames())
        self.assertEqual(pk["D1-impact"]["step"], 20)
        self.assertEqual(pk["D1-impact"]["layers"], 14)
        self.assertEqual(pk["D1-impact"]["p95"], 10)
        self.assertEqual(pk["D1-impact"]["hotPct"], {"3": 6.0, "4": 4.0, "5": 2.5})  # 每个阈值取整段最大

    def test_budget_reports_layers_and_hot_area_for_the_tier_limit(self):
        gpu = {"available": True, "backend": "WebGPU", "scale": 0.5, "size": [480, 270], "everySteps": 1, "untilStep": 20,
               "frames": self._frames(), "breakdown": {}}
        budgets = {t: _budget(t) for t in ("high", "med", "low")}
        out = d1_budget(budgets, {t: gpu for t in ("high", "med", "low")}, "test")
        fx = {e["id"]: e for e in out["effects"]}
        self.assertEqual(fx["D1-impact"]["overdraw_layers"], 14)
        self.assertEqual(fx["D1-impact"]["overdraw_hot_area"], 2.5)  # high 档上限 5 层：层数 > 5 的像素占屏 2.5%
        row = out["_meta"]["overdraw"]["tiers"]
        self.assertEqual(row["med"]["D1-impact"]["hot_area_pct"], 4.0)  # med 上限 4
        self.assertEqual(row["low"]["D1-impact"]["hot_area_pct"], 6.0)  # low 上限 3
        self.assertEqual(row["high"]["D1-impact"]["covered_p95"], 10)
        self.assertEqual(out["_meta"]["tiers"]["low"]["D1-impact"]["overdraw_layers"], 14)
        self.assertIn("p95", out["_meta"]["overdraw"]["metric"])
        self.assertIn(">= 2", out["_meta"]["overdraw"]["metric"])


class OverdrawNthFix2Test(unittest.TestCase):
    """ENG-2b-FIX2：layers 是第 N 高像素的层数；上一版的 max(覆盖区 p95, >=2 层 p95) 留作 layers_multi 参考，行里写清 N 与来源。"""

    def test_row_carries_nth_and_reference_readings(self):
        st = _st2(10, 14, 25, (5.0, 3.0, 2.5))
        st.update({"nth": 144, "nthLayers": 14, "layersFrom": "nth", "layersMulti": 12})
        fr = {"step": 5, "t": 5 / 60, "groups": {"D1-impact": {"rasterized": st, "surviving": _st2(8, 8, 9, (0, 0, 0))}},
              "total": {"rasterized": st, "surviving": _st2(8, 8, 9, (0, 0, 0))}}
        gpu = {"available": True, "backend": "WebGPU", "scale": 0.5, "size": [480, 270], "everySteps": 1, "untilStep": 5, "frames": [fr], "breakdown": {}}
        out = d1_budget({t: _budget(t) for t in ("high", "med", "low")}, {t: gpu for t in ("high", "med", "low")}, "test")
        row = out["_meta"]["overdraw"]["tiers"]["high"]["D1-impact"]
        self.assertEqual(row["layers"], 14)
        self.assertEqual(row["layers_from"], "nth")
        self.assertEqual(row["nth_n"], 144)
        self.assertEqual(row["layers_multi"], 12)
        self.assertEqual(row["covered_p95"], 10)
        self.assertIn("第 N 高", out["_meta"]["overdraw"]["metric"])


# ---------------------------------------------------------------------------
# FLUID-DESIGN §13：lab_sections 插件分派（五条）与 common.py 量法（合成图 / 假数据）
# ---------------------------------------------------------------------------
import argparse  # noqa: E402
import ast  # noqa: E402
import importlib.util  # noqa: E402
import inspect  # noqa: E402
import math  # noqa: E402
import shutil  # noqa: E402
import subprocess  # noqa: E402
import sys  # noqa: E402
import tempfile  # noqa: E402
from pathlib import Path  # noqa: E402

import lab_check  # noqa: E402
import lab_sections  # noqa: E402

HERE = Path(__file__).resolve().parent
SECS = HERE / "lab_sections"

_FAKE_PLUGIN = '''FAKE = True
KEY = "{key}"
NUM = {num}


def add_args(ap):
    ap.add_argument("--only-{low}", action="store_true")
    ap.add_argument("--skip-{low}", action="store_true")


def only(args):
    return bool(getattr(args, "only_{low}", False))


def skip(args):
    return bool(getattr(args, "skip_{low}", False))


def run(lc, lab, page, have, primary, fq, method, results, guarded, args, out):
    return None
'''


def _load_fake_secs(tmp: Path):
    shutil.copy(SECS / "__init__.py", tmp / "__init__.py")
    (tmp / "d98.py").write_text(_FAKE_PLUGIN.format(key="D98", num=19, low="d98"), encoding="utf-8", newline="\n")
    (tmp / "d99.py").write_text(_FAKE_PLUGIN.format(key="D99", num=20, low="d99"), encoding="utf-8", newline="\n")
    spec = importlib.util.spec_from_file_location("_fake_secs", tmp / "__init__.py", submodule_search_locations=[str(tmp)])
    m = importlib.util.module_from_spec(spec)
    sys.modules["_fake_secs"] = m
    spec.loader.exec_module(m)
    return m


def _drop_fake():
    for k in [k for k in sys.modules if k == "_fake_secs" or k.startswith("_fake_secs.")]:
        del sys.modules[k]


def lab_check_imports(src: str, name: str = "<src>") -> list[str]:
    """ast.walk 全树：任何位置导入 lab_check（import / from … import / importlib.import_module('lab_check') / __import__('lab_check')）。"""
    bad = []
    for node in ast.walk(ast.parse(src)):
        if isinstance(node, ast.Import) and any(a.name == "lab_check" or a.name.startswith("lab_check.") for a in node.names):
            bad.append(f"{name}:{node.lineno}")
        elif isinstance(node, ast.ImportFrom) and node.module and (node.module == "lab_check" or node.module.startswith("lab_check.")):
            bad.append(f"{name}:{node.lineno}")
        elif isinstance(node, ast.Call) and node.args and isinstance(node.args[0], ast.Constant) and node.args[0].value == "lab_check":
            f = node.func
            fname = f.attr if isinstance(f, ast.Attribute) else (f.id if isinstance(f, ast.Name) else "")
            if fname in ("import_module", "__import__"):
                bad.append(f"{name}:{node.lineno}")
    return bad


def _is_attr(node, obj: str, attr: str) -> bool:
    return isinstance(node, ast.Attribute) and node.attr == attr and isinstance(node.value, ast.Name) and node.value.id == obj


def _is_sections_call(node) -> bool:
    return isinstance(node, ast.Call) and _is_attr(node.func, "lab_sections", "sections")


def _call_of(node, obj: str, attr: str) -> bool:
    return isinstance(node, ast.Call) and _is_attr(node.func, obj, attr)


def _guarded_lambda_runs(call) -> bool:
    return (isinstance(call, ast.Call) and isinstance(call.func, ast.Name) and call.func.id == "guarded" and len(call.args) >= 2
            and isinstance(call.args[1], ast.Lambda) and isinstance(call.args[1].body, ast.Call) and _is_attr(call.args[1].body.func, "_s", "run"))


def dispatch_errors(src: str) -> list[str]:
    """§13 第 5 条：run() 里 with browser_session(...) 块 body 的直接元素里，两处插件分派循环的位置与形状。"""
    tree = ast.parse(src)
    run = next((n for n in ast.walk(tree) if isinstance(n, ast.FunctionDef) and n.name == "run"), None)
    if run is None:
        return ["没有 run()"]
    w = next((n for n in ast.walk(run) if isinstance(n, ast.With) and isinstance(n.items[0].context_expr, ast.Call)
              and isinstance(n.items[0].context_expr.func, ast.Name) and n.items[0].context_expr.func.id == "browser_session"), None)
    if w is None:
        return ["没有 with browser_session(...)"]
    body, errs = w.body, []

    def idx_if(pred):
        return next((i for i, s in enumerate(body) if isinstance(s, ast.If) and pred(s.test)), None)

    i_only_d8 = idx_if(lambda t: _is_attr(t, "args", "only_d8"))
    i_only_sheet = idx_if(lambda t: _is_attr(t, "args", "only_sheet"))
    i_skip_d8 = idx_if(lambda t: isinstance(t, ast.UnaryOp) and isinstance(t.op, ast.Not) and _is_attr(t.operand, "args", "skip_d8"))
    fors = [(i, s) for i, s in enumerate(body) if isinstance(s, ast.For) and _is_sections_call(s.iter)]
    only_for = skip_for = None
    for i, f in fors:
        for st in f.body:
            if isinstance(st, ast.If) and isinstance(st.test, ast.Call) and _is_attr(st.test.func, "_sec", "only"):
                b = st.body
                if (len(b) >= 3 and isinstance(b[0], ast.Expr) and _guarded_lambda_runs(b[0].value) and isinstance(b[1], ast.Expr) and _call_of(b[1].value, "ctx", "close")
                        and isinstance(b[2], ast.Return) and isinstance(b[2].value, ast.Name) and b[2].value.id == "out"):
                    only_for = i
            if (isinstance(st, ast.If) and isinstance(st.test, ast.UnaryOp) and isinstance(st.test.op, ast.Not) and isinstance(st.test.operand, ast.Call)
                    and _is_attr(st.test.operand.func, "_sec", "skip") and st.body and isinstance(st.body[0], ast.Expr) and _guarded_lambda_runs(st.body[0].value)):
                skip_for = i
    if only_for is None:
        errs.append("with 块直接元素里没有 only 分派循环（guarded → ctx.close() → return out）")
    elif i_only_d8 is None or only_for != i_only_d8 + 1 or i_only_sheet is None or not only_for < i_only_sheet:
        errs.append(f"only 循环位置不对：for@{only_for} only_d8@{i_only_d8} only_sheet@{i_only_sheet}")
    if skip_for is None:
        errs.append("with 块直接元素里没有 skip 分派循环")
    elif i_skip_d8 is None or skip_for != i_skip_d8 + 1:
        errs.append(f"skip 循环位置不对：for@{skip_for} skip_d8@{i_skip_d8}")
    else:
        nxt = body[skip_for + 1] if skip_for + 1 < len(body) else None
        if not (isinstance(nxt, ast.AnnAssign) and isinstance(nxt.target, ast.Name) and nxt.target.id == "od_by_be"):
            errs.append("skip 循环之后不是 od_by_be: dict = {}")
    return errs


class LabSectionsDispatchTest(unittest.TestCase):
    """§13 test_lab_check 五条。"""

    def test_1_discover_after_import_lab_check(self):
        lab_sections.sections(lab_check)
        r = subprocess.run([sys.executable, "-c", "import lab_check, lab_sections; lab_sections.sections(lab_check)"], cwd=str(HERE), capture_output=True, text=True, timeout=120)
        self.assertEqual(r.returncode, 0, r.stderr[-800:])

    def test_2_static_guard_whole_tree(self):
        bad = []
        for p in sorted(SECS.glob("*.py")):
            bad += lab_check_imports(p.read_text(encoding="utf-8"), p.name)
        self.assertEqual(bad, [], f"lab_sections 里导入了 lab_check：{bad}")
        # 合成红样本：只在函数体里导入的也要抓到（只查顶层的守卫会漏）
        self.assertTrue(lab_check_imports("def f():\n    import lab_check\n"))
        self.assertTrue(lab_check_imports("def f():\n    from lab_check import RED\n"))
        self.assertTrue(lab_check_imports("import importlib\ndef f():\n    importlib.import_module('lab_check')\n"))
        self.assertTrue(lab_check_imports("def f():\n    __import__('lab_check')\n"))
        self.assertFalse(lab_check_imports("import lab_sections\nfrom _metrics import rel_lum8\n"))

    def test_3_sorted_by_num_isolated(self):
        with tempfile.TemporaryDirectory() as td:
            try:
                m = _load_fake_secs(Path(td))
                got = m.sections(lab_check)
                self.assertEqual([g.KEY for g in got], ["D98", "D99"])
                self.assertTrue(all(getattr(g, "FAKE", False) is True for g in got))
                self.assertTrue(all(g.__name__.startswith("_fake_secs.") for g in got))
            finally:
                _drop_fake()

    def test_4_args_registered_once(self):
        mods = list(lab_sections.sections(lab_check))
        with tempfile.TemporaryDirectory() as td:
            try:
                mods += _load_fake_secs(Path(td)).sections(lab_check)
                ap = argparse.ArgumentParser()
                owners: dict = {}
                for m in mods:
                    before = set(ap._option_string_actions)
                    m.add_args(ap)
                    for opt in set(ap._option_string_actions) - before:
                        self.assertNotIn(opt, owners)
                        owners[opt] = m.__name__
                for opt, act in ap._option_string_actions.items():
                    if opt in owners:
                        self.assertEqual(sum(1 for a in ap._actions if opt in a.option_strings), 1, opt)
                fake9 = next(m for m in mods if m.__name__ == "_fake_secs.d98")
                args = ap.parse_args(["--skip-d98"])
                self.assertIs(fake9.skip(args), True)
                self.assertIs(fake9.only(args), False)
            finally:
                _drop_fake()

    def test_5_dispatch_position_ast(self):
        src = inspect.getsource(lab_check)
        self.assertEqual(dispatch_errors(src), [])
        lines = src.splitlines(keepends=True)
        # 合成红样本 a：skip 循环缩进进 if not args.skip_d8: 块
        i = next(k for k, l in enumerate(lines) if l.startswith("        for _sec in lab_sections.sections(") and "skip" in "".join(lines[k:k + 3]))
        bad_a = lines[:i] + ["    " + l for l in lines[i:i + 3]] + lines[i + 3:]
        self.assertTrue(dispatch_errors("".join(bad_a)))
        # 合成红样本 b：only 循环写进 if args.only_d8: 块的 return out 之后
        j = next(k for k, l in enumerate(lines) if l.startswith("        for _sec in lab_sections.sections(") and "only" in "".join(lines[k:k + 3]))
        bad_b = lines[:j - 1] + ["    " + l for l in lines[j:j + 5]] + lines[j + 5:]
        self.assertTrue(dispatch_errors("".join(bad_b)))


from PIL import Image, ImageDraw  # noqa: E402

from lab_sections import common as fc  # noqa: E402


def _blank(w=200, h=200, c=(10, 12, 16)):
    return Image.new("RGB", (w, h), c)


class FluidCommonTest(unittest.TestCase):
    """common.py 每个量法的合成样本（好样本判 PASS、坏样本判 FAIL）。"""

    def test_block_oscillation_thin_line_12hz(self):
        frames = []
        for k in range(60):
            im = _blank()
            if (k // 2.5) % 2 == 0:  # 60 fps 下 12 Hz：每 2.5 帧换一次
                ImageDraw.Draw(im).rectangle([20, 99, 180, 100], fill=(255, 255, 255))
            frames.append(im)
        r = fc.block_oscillation_count(frames, [20, 90, 180, 110])
        self.assertGreater(r["maxPerSec"], 3, r)
        self.assertFalse(r["ok"])
        calm = [_blank() for _ in range(60)]
        self.assertTrue(fc.block_oscillation_count(calm, [20, 90, 180, 110])["ok"])

    def _square_wave(self, hz, seconds=2.0, fps=60, box=(60, 60, 84, 84)):
        frames = []
        for k in range(int(seconds * fps)):
            im = _blank()
            if int(k * 2 * hz / fps) % 2 == 0:  # 方波：每 fps / (2·hz) 帧换一次
                ImageDraw.Draw(im).rectangle([box[0], box[1], box[2] - 1, box[3] - 1], fill=(255, 255, 255))
            frames.append(im)
        return fc.block_oscillation_count(frames, list(box))

    def test_block_oscillation_square_5hz_2hz(self):
        # §13 写死：5 Hz 与 2 Hz 方波数出 5 与 2（两秒片段，首尾半周期让读数落在 ±0.5 之内）
        r5, r2 = self._square_wave(5), self._square_wave(2)
        self.assertAlmostEqual(r5["maxPerSec"], 5, delta=0.5, msg=str(r5))
        self.assertAlmostEqual(r2["maxPerSec"], 2, delta=0.5, msg=str(r2))
        self.assertFalse(r5["ok"])
        self.assertTrue(r2["ok"])

    def test_block_oscillation_block_size_locked_24(self):
        # 块尺寸写死 24 px（v1.3）：一排 8 个 24 px 方块、相邻反相 5 Hz 闪——按 24 px 分块每块正好一个方块，数得出 5 次 / 秒；
        # 块改成 32 或 48 px 时每块都跨进相邻的反相方块，块内 q95 总有亮的，振荡被抹掉（第 2 次返修：原单测在 24 → 32 / 48 的变异下仍全绿）
        self.assertEqual(inspect.signature(fc.block_oscillation_count).parameters["block"].default, 24)
        box = [68, 68, 244, 76]  # 外扩 pad 8 后分块区 = [60, 252) × [60, 84)：宽 192 = 8 × 24 = 6 × 32 = 4 × 48
        frames = []
        for k in range(120):
            im = _blank(300, 200)
            d = ImageDraw.Draw(im)
            phase = int(k * 10 / 60) % 2
            for i in range(8):
                if i % 2 == phase:
                    d.rectangle([60 + 24 * i, 60, 83 + 24 * i, 83], fill=(255, 255, 255))
            frames.append(im)
        r = fc.block_oscillation_count(frames, box)
        self.assertAlmostEqual(r["maxPerSec"], 5, delta=0.5, msg=str(r))
        self.assertFalse(r["ok"])
        self.assertEqual((r["block"][0] - 60) % 24, 0)
        for wrong in (32, 48):
            rw = fc.block_oscillation_count(frames, box, block=wrong)
            self.assertLess(rw["maxPerSec"], 3, f"block {wrong} 应把相邻反相的方块合进同一块、抹掉振荡：{rw}")

    def test_mirror_correlation(self):
        sym = _blank()
        d = ImageDraw.Draw(sym)
        for x in range(0, 100, 7):
            d.rectangle([x, 30 + x // 2, x + 3, 150], fill=(200, 150, 90))
            d.rectangle([199 - x - 3, 30 + x // 2, 199 - x, 150], fill=(200, 150, 90))
        self.assertFalse(fc.mirror_correlation(sym, [0, 0, 200, 200])["ok"])
        asym = _blank()
        d = ImageDraw.Draw(asym)
        for k in range(40):
            x, y = (k * 53) % 190, (k * 31) % 190
            d.rectangle([x, y, x + 6, y + 4], fill=(220, 160, 80))
        self.assertTrue(fc.mirror_correlation(asym, [0, 0, 200, 200])["ok"])

    def _fire(self, white_frac=0.06):
        clean = _blank(120, 200, (8, 8, 10))
        im = clean.copy()
        d = ImageDraw.Draw(im)
        # 底部最热、往上变暗，底部一小块奶白
        for y in range(40, 180):
            t = (y - 40) / 140
            c = (int(120 + 110 * t), int(30 + 90 * t), int(5 + 20 * t))
            d.line([40, y, 80, y], fill=c)
        n = int(white_frac * 140)
        if n > 0:
            d.rectangle([40, 180 - n, 80, 179], fill=(246, 237, 222))
        return im, clean

    def test_hot_fire_readings(self):
        im, clean = self._fire(0.06)
        r = fc.hot_fire_readings(im, clean)
        self.assertTrue(r["zoneOrder"], r)
        self.assertTrue(2 <= r["whitePct"] <= 12, r)
        self.assertTrue(r["ok"], r)
        dull, clean = self._fire(0.0)
        self.assertFalse(fc.hot_fire_readings(dull, clean)["ok"])

    def test_detail_metric_ragged_beats_smooth(self):
        clean = _blank(160, 200, (0, 0, 0))
        smooth = clean.copy()
        ImageDraw.Draw(smooth).ellipse([40, 20, 120, 180], fill=(230, 140, 40))
        rag = clean.copy()
        d = ImageDraw.Draw(rag)
        d.ellipse([40, 20, 120, 180], fill=(230, 140, 40))
        for k in range(60):
            x, y = 40 + (k * 37) % 80, 20 + (k * 23) % 160
            d.rectangle([x, y, x + 3, y + 3], fill=(0, 0, 0) if k % 2 else (255, 220, 120))
        a, b = fc.detail_metric(smooth, clean), fc.detail_metric(rag, clean)
        self.assertEqual(a["normSize"][1], 256)
        self.assertGreater(b["isoperimetric"], a["isoperimetric"])
        self.assertGreater(b["hfRatio"], a["hfRatio"])

    QUAD = [[20, 180], [180, 180], [180, 20], [20, 20]]

    def test_exit_cut_side(self):
        clean = _blank()
        straight = clean.copy()
        ImageDraw.Draw(straight).rectangle([40, 40, 171, 170], fill=(200, 200, 200))
        self.assertFalse(fc.exit_cut_metrics(straight, clean, self.QUAD, "right")["ok"])
        rag = clean.copy()
        d = ImageDraw.Draw(rag)
        for y in range(40, 171):
            x1 = 158 + (y * 7) % 20  # 碎边：交点在带里均匀散开
            d.line([40, y, x1, y], fill=(200, 200, 200))
        self.assertTrue(fc.exit_cut_metrics(rag, clean, self.QUAD, "right")["ok"])

    def test_exit_cut_ignores_smoke_outside_quad(self):
        # 只在面片屏幕四边形之内取窗（v1.4 写死）：斜四边形的外接框里、四边形外放一大团烟，读数不变
        quad = [[30, 180], [170, 180], [185, 20], [45, 20]]  # 向右上斜的平行四边形
        clean = _blank()
        rag = clean.copy()
        d = ImageDraw.Draw(rag)
        for y in range(30, 171):
            x1 = 150 + (y * 7) % 20 + int((180 - y) * 15 / 160)
            d.line([50, y, x1, y], fill=(200, 200, 200))
        base_r = fc.exit_cut_metrics(rag, clean, quad, "right")
        base_t = fc.exit_cut_metrics(rag, clean, quad, "top")
        blob = rag.copy()
        db = ImageDraw.Draw(blob)
        db.polygon([(175, 180), (199, 180), (199, 60), (186, 60)], fill=(220, 220, 220))  # 右下：外接框内、四边形外（离边 ≥ 4 px，避开边上像素）
        db.rectangle([0, 0, 199, 16], fill=(220, 220, 220))  # 面片上沿以上整条
        db.polygon([(0, 20), (40, 20), (25, 180), (0, 180)], fill=(220, 220, 220))  # 左侧外面
        self.assertEqual(fc.exit_cut_metrics(blob, clean, quad, "right"), base_r)
        self.assertEqual(fc.exit_cut_metrics(blob, clean, quad, "top"), base_t)
        # 对照：同一团烟画进四边形里面（右出口带内一块竖直直边），读数必须变
        inner = rag.copy()
        ImageDraw.Draw(inner).rectangle([150, 40, 178, 160], fill=(220, 220, 220))
        self.assertNotEqual(fc.exit_cut_metrics(inner, clean, quad, "right"), base_r)

    def test_exit_cut_top(self):
        clean = _blank()
        flat = clean.copy()
        ImageDraw.Draw(flat).rectangle([40, 25, 160, 170], fill=(150, 150, 150))
        self.assertFalse(fc.exit_cut_metrics(flat, clean, self.QUAD, "top")["ok"])
        rag = clean.copy()
        d = ImageDraw.Draw(rag)
        for x in range(40, 161):
            top = 25 + int(40 * (0.5 + 0.5 * math.sin(x * 0.21) * math.sin(x * 0.07)))
            d.line([x, top, x, 170], fill=(150, 150, 150))
        self.assertTrue(fc.exit_cut_metrics(rag, clean, self.QUAD, "top")["ok"])

    def _reach(self, smoke_m, fire_m, ragged=True, ppm=200):
        clean = _blank(400, 200)
        fluid = clean.copy()
        fire = clean.copy()
        df, dfi = ImageDraw.Draw(fluid), ImageDraw.Draw(fire)
        x0 = 100
        for y in range(70, 131):
            ext = smoke_m * ppm + (int(20 * math.sin(y * 0.5) * math.cos(y * 0.13)) if ragged else 0)
            if ragged and abs(y - 100) <= 1:
                ext = smoke_m * ppm
            df.line([x0, y, x0 + ext, y], fill=(160, 160, 160))
            dfi.line([x0, y, x0 + fire_m * ppm, y], fill=(250, 160, 40))
        return fc.forward_reach(fluid, fire, clean, (x0, 100), (1, 0), ppm)

    def test_forward_reach(self):
        self.assertFalse(self._reach(0.2, 0.2)["ok_alpha"])
        good = self._reach(0.4, 0.3)
        self.assertTrue(good["ok_alpha"] and good["ok_fire"], good)
        cut = self._reach(0.4, 0.3, ragged=False)
        self.assertTrue(cut["straightCut"])
        self.assertFalse(cut["ok_alpha"])
        smoke_only = self._reach(0.4, 0.1)
        self.assertTrue(smoke_only["ok_alpha"])
        self.assertFalse(smoke_only["ok_fire"])

    def _handoff(self, relay_gain=1.0, bulge=1.0):
        ppm = 200
        clean = _blank(300, 100, (0, 0, 0))
        fluid, relay = clean.copy(), clean.copy()
        # 带内沿 x=150、面片边 x=190：流体 α 从 0.5 线性降到 0（侵蚀），接力烟团在面片外接上
        for x in range(100, 191):
            a = 0.5 if x <= 150 else 0.5 * (190 - x) / 40
            v = int(255 * a)
            ImageDraw.Draw(fluid).line([x, 40, x, 60], fill=(v, v, v))
        for x in range(100, 260):
            base = fluid.getpixel((x, 50))[0] / 255 if x <= 190 else 0
            fill_in = 0.5 * relay_gain * (min(1, (x - 150) / 40) if 150 < x <= 190 else (1 if x > 190 else 0))
            a = base + fill_in * (0.5 / max(0.5, 1e-6)) * (1 - (base / 0.5 if x <= 190 else 0))
            if 160 <= x <= 185:
                a *= bulge
            a = min(1.0, a)
            v = int(255 * a)
            ImageDraw.Draw(relay).line([x, 40, x, 60], fill=(v, v, v))
        exits = [{"inner": [150, 50], "edge": [190, 50], "dir": [1, 0]}]
        return fc.handoff_continuity(fluid, relay, clean, exits, ppm)

    def test_handoff_continuity(self):
        self.assertTrue(self._handoff()["ok"], self._handoff())
        self.assertFalse(self._handoff(relay_gain=0.0)["ok"])
        self.assertFalse(self._handoff(relay_gain=3.0)["ok"])
        self.assertFalse(self._handoff(bulge=1.5)["ok"])

    def test_handoff_continuity_inner_valley_median_base(self):
        # 拍板 2：inner 处单像素湍流烟谷不得触发假鼓包（分母取内侧 0.05 m 窗口中位数，真鼓包 1.5× 仍须判 FAIL）
        ppm = 200
        clean = _blank(300, 100, (0, 0, 0))
        fluid, relay = clean.copy(), clean.copy()
        for x in range(100, 191):
            a = 0.5 if x <= 150 else 0.5 * (190 - x) / 40
            v = int(255 * a)
            ImageDraw.Draw(fluid).line([x, 40, x, 60], fill=(v, v, v))
        for x in range(100, 260):
            base = fluid.getpixel((x, 50))[0] / 255 if x <= 190 else 0
            fill_in = 0.5 * (min(1, (x - 150) / 40) if 150 < x <= 190 else (1 if x > 190 else 0))
            a = min(1.0, base + fill_in * (1 - (base / 0.5 if x <= 190 else 0)))
            v = int(255 * a)
            ImageDraw.Draw(relay).line([x, 40, x, 60], fill=(v, v, v))
        # 在 inner=(150,50) 处打一个单像素湍流低谷（0.05），内侧 0.05 m (10 px) 中位数仍为 0.50
        fluid.putpixel((150, 50), (13, 13, 13))
        relay.putpixel((150, 50), (13, 13, 13))
        exits = [{"inner": [150, 50], "edge": [190, 50], "dir": [1, 0]}]
        r = fc.handoff_continuity(fluid, relay, clean, exits, ppm)
        self.assertTrue(r["ok"], r)
        self.assertLessEqual(r["maxBulge"], 1.2, r)
        # 仍有真实鼓包（1.5× 内侧中位数）时必须继续判 FAIL
        bulged = relay.copy()
        for x in range(160, 186):
            ImageDraw.Draw(bulged).line([x, 40, x, 60], fill=(191, 191, 191))
        rb = fc.handoff_continuity(fluid, bulged, clean, exits, ppm)
        self.assertFalse(rb["ok"], rb)
        self.assertGreater(rb["maxBulge"], 1.2, rb)

    def test_flame_axis_rows_lean_with_fuel_bed(self):
        for deg in (0, 15, 30):
            clean = _blank(400, 300, (0, 0, 0))
            im = clean.copy()
            d = ImageDraw.Draw(im)
            t = math.tan(math.radians(deg))
            for y in range(60, 220):
                h = 220 - y
                cx = 200 + h * t
                d.line([cx - 20, y, cx + 20, y], fill=(250, 170, 60))
            d.rectangle([140, 220, 260, 250], fill=(250, 170, 60))  # 宽 3 倍的燃料床
            r = fc.flame_axis(im, clean, base_y=215)
            self.assertAlmostEqual(r["rows_lean_deg"], deg, delta=2, msg=str(r))

    def test_flame_axis_main_axis_tilt(self):
        # 主轴倾角：已知倾角的细长合成火形（没有燃料床）读回 ±2°（向右倾为正）
        for deg in (-20, 0, 12, 25):
            clean = _blank(400, 300, (0, 0, 0))
            im = clean.copy()
            d = ImageDraw.Draw(im)
            t = math.tan(math.radians(deg))
            for y in range(40, 260):
                cx = 200 + (150 - y) * t
                d.line([cx - 12, y, cx + 12, y], fill=(250, 170, 60))
            r = fc.flame_axis(im, clean)
            self.assertAlmostEqual(r["axisTiltDeg"], deg, delta=2, msg=str(r))

    def test_ring_slice_angle(self):
        self.assertAlmostEqual(fc.ring_slice_angle([0, 1, 0], [0, 0, 1]), 90, places=6)
        self.assertAlmostEqual(fc.ring_slice_angle([0, 0, 1], [0, 0, -1]), 0, places=6)
        self.assertAlmostEqual(fc.ring_slice_angle([0, math.sin(0.3), math.cos(0.3)], [0, 0, 1]), math.degrees(0.3), places=6)

    def test_quads_overlap(self):
        a = [[0, 0], [10, 0], [10, 10], [0, 10]]
        self.assertFalse(fc.quads_overlap(a, [[20, 0], [30, 0], [30, 10], [20, 10]], [100, 100])["intersects"])  # 相离
        self.assertFalse(fc.quads_overlap(a, [[10, 0], [20, 0], [20, 10], [10, 10]], [100, 100])["intersects"])  # 相切
        inc = fc.quads_overlap(a, [[2, 2], [5, 2], [5, 5], [2, 5]], [100, 100])  # 包含
        self.assertTrue(inc["intersects"])
        self.assertAlmostEqual(inc["frac"], 1.0, places=6)
        part = fc.quads_overlap(a, [[5, 5], [15, 5], [15, 15], [5, 15]], [100, 100])  # 部分相交
        self.assertTrue(part["intersects"])
        self.assertAlmostEqual(part["area"], 25, places=3)

    def test_recycle_vs_clean(self):
        clean = _blank()
        self.assertTrue(fc.recycle_vs_clean(clean.copy(), clean)["ok"])
        dirty = clean.copy()
        ImageDraw.Draw(dirty).rectangle([50, 50, 70, 70], fill=(90, 90, 90))
        self.assertFalse(fc.recycle_vs_clean(dirty, clean)["ok"])

    def test_fluid_meta(self):
        good = {"sims": [{"passesPerStep": 27, "allocatedKB": 2213, "granted": True}, {"passesPerStep": 20, "allocatedKB": 900, "granted": True}]}
        self.assertTrue(fc.fluid_meta(good, "high")["ok"])
        self.assertFalse(fc.fluid_meta(good, "med")["ok"])
        fat = {"sims": [{"passesPerStep": 20, "allocatedKB": 3600}]}
        self.assertFalse(fc.fluid_meta(fat, "high")["ok"])

    def test_ref_side_by_side(self):
        with tempfile.TemporaryDirectory() as td:
            r = fc.ref_side_by_side([_blank(100, 50)], _blank(80, 80), Path(td) / "s.png", height=40)
            self.assertTrue(Path(r["path"]).exists())
            self.assertEqual(r["size"][1], 40)

    def test_d9_torch_forward_tilt_no_false_flip(self):
        # P1-3 反例：轴倾 -1°、质心前移仅 0.06 m（+x 方向）不得翻向返回 179° 误过 30°
        from lab_sections import d9 as d9sec
        ax = {"axisTiltDeg": -1.0, "centroid": [106.0, 80.0]}
        td, sh = d9sec._torch_forward_tilt_deg(ax, 100.0, 100.0, +1.0, head_y=120.0)
        self.assertLess(td, 30.0, f"不得仅凭 6 cm 偏移把 -1° 翻向误判为 {td}°")
        self.assertAlmostEqual(sh, 0.06, places=3)

    def test_d9_seam_threshold_no_02_floor(self):
        # P1-7 反例：去掉 0.2 保底后，p95=0.0462 时 0.10 > 0.0693 必须判 FAIL
        from lab_sections import d9 as d9sec
        self.assertFalse(d9sec._seam_ok(0.10, 0.04, 0.0462))
        self.assertTrue(d9sec._seam_ok(0.05, 0.04, 0.0462))


def _is_clear_call(node: ast.AST) -> bool:
    if not isinstance(node, ast.Call):
        return False
    func = node.func
    if isinstance(func, ast.Name) and func.id == "clear_captures":
        return True
    return isinstance(func, ast.Attribute) and func.attr == "clear_captures"


def _direct_clear_calls(fn: ast.FunctionDef) -> list[ast.Call]:
    """只数函数体里的直接调用，不进入嵌套函数。"""
    found: list[ast.Call] = []

    def walk(node: ast.AST) -> None:
        for child in ast.iter_child_nodes(node):
            if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                continue
            if _is_clear_call(child):
                found.append(child)
            walk(child)

    walk(fn)
    return found


def _node_run_storage(script: str, prefix: str, store: dict) -> tuple[int, dict]:
    """用 Node 真跑 page.evaluate 拿到的脚本，避免测试自己删键。"""
    import json

    payload = json.dumps({"script": script, "prefix": prefix, "store": store}, ensure_ascii=False)
    js = (
        "const fs=require('fs');"
        "const input=JSON.parse(fs.readFileSync(0,'utf8'));"
        "const store=Object.create({removeItem(k){delete this[k];}});"
        "for (const [k,v] of Object.entries(input.store)) store[k]=v;"
        "globalThis.localStorage=store;"
        "const fn=(0,eval)('('+input.script+')');"
        "const n=fn(input.prefix);"
        "const left={};"
        "for (const k of Object.keys(store)) left[k]=store[k];"
        "process.stdout.write(JSON.stringify({n:n,left:left}));"
    )
    proc = subprocess.run(["node", "-e", js], input=payload, capture_output=True, text=True, timeout=30)
    if proc.returncode != 0:
        raise RuntimeError(proc.stderr or proc.stdout)
    out = json.loads(proc.stdout)
    return int(out["n"]), out["left"]


class ClearCapturesTest(unittest.TestCase):
    """全量 D1–D13 共用一个 origin 时，节初与节末必须清掉 vfxlab:cap:*。"""

    def test_export_signature(self):
        fn = getattr(fc, "clear_captures", None)
        self.assertTrue(callable(fn), "lab_sections.common 未导出 clear_captures")
        sig = inspect.signature(fn)
        self.assertEqual(list(sig.parameters), ["page", "prefix"])
        self.assertEqual(sig.parameters["prefix"].default, "vfxlab:cap:")

    def test_drops_cap_keys_keeps_others(self):
        fn = getattr(fc, "clear_captures", None)
        self.assertTrue(callable(fn), "lab_sections.common 未导出 clear_captures")
        store = {
            "vfxlab:cap:d8": "a",
            "vfxlab:cap:d9": "b",
            "vfxlab:note": "keep",
            "other": "keep2",
        }

        class Page:
            def evaluate(self, script, prefix):
                n, left = _node_run_storage(script, prefix, store)
                self.script = script
                self.prefix = prefix
                self.left = left
                return n

        page = Page()
        n = fn(page)
        self.assertEqual(page.prefix, "vfxlab:cap:")
        self.assertIn("localStorage.removeItem", page.script)
        self.assertIn("startsWith", page.script)
        self.assertEqual(n, 2)
        self.assertEqual(set(page.left), {"vfxlab:note", "other"})

    def test_security_error_returns_zero(self):
        fn = getattr(fc, "clear_captures", None)
        self.assertTrue(callable(fn), "lab_sections.common 未导出 clear_captures")

        class Page:
            def evaluate(self, script, prefix):
                raise RuntimeError("SecurityError: Failed to read the 'localStorage' property from 'Window'")

        self.assertEqual(fn(Page()), 0)

    def test_d9_through_d13_clear_outside_parity(self):
        secs = Path(__file__).resolve().parent / "lab_sections"
        for name in ("d9.py", "d10.py", "d11.py", "d12.py", "d13.py"):
            tree = ast.parse((secs / name).read_text(encoding="utf-8"))
            calls = [node for node in ast.walk(tree) if _is_clear_call(node)]
            self.assertGreaterEqual(len(calls), 2, f"{name} 应在节初与节末调用 clear_captures，实际 {len(calls)}")
            for node in ast.walk(tree):
                if isinstance(node, ast.FunctionDef) and node.name.startswith("parity"):
                    direct = _direct_clear_calls(node)
                    self.assertEqual(direct, [], f"{name}:{node.name} 不得在配对比较前调用 clear_captures")
