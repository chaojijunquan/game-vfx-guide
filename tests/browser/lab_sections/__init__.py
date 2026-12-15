"""lab_check 的示范插件节（D9–D13，设计书 FLUID-DESIGN §13）。

导入本包时什么都不发现、不导入任何插件；lab_check 在三处调用 sections(lc) 时才按包名
f"{__name__}.{name}" 导入名字形如 d<数字> 的模块，并按模块的 NUM 排序返回（不按文件名：d10 的文件名排在 d9 前面）。
lc 是已执行完的 lab_check 模块对象（脚本直接运行时是 __main__），只用来校验插件要用的名字存在。
插件与 common.py 文件里任何位置都不许导入 lab_check（test_lab_check.py 用 ast.walk 全树守卫），要用的函数通过 lc 调。
插件接口：KEY、NUM、add_args(ap)、only(args)、skip(args)、
run(lc, lab, page, have, primary, fq, method, results, guarded, args, out)。
第一波写完即冻结。
"""
from __future__ import annotations

import importlib
import pkgutil
import re

# 插件会通过 lc 调用的 lab_check 名字；缺了就抛带名字的错误
REQUIRED_LC_NAMES = ("overdraw_peaks", "_od_row", "RED", "check", "failed")
_PLUGIN_RE = re.compile(r"^d\d+$")
_HOOKS = ("KEY", "NUM", "add_args", "only", "skip", "run")


def sections(lc) -> list:
    """列出并导入本包里的 d<数字> 插件模块，按 NUM 升序返回。"""
    missing = [n for n in REQUIRED_LC_NAMES if not hasattr(lc, n)]
    if missing:
        raise AttributeError(f"lab_sections：lc 上缺少插件要用的名字：{', '.join(missing)}")
    mods = []
    for info in pkgutil.iter_modules(__path__):
        if not _PLUGIN_RE.match(info.name):
            continue
        m = importlib.import_module(f"{__name__}.{info.name}")
        lack = [h for h in _HOOKS if not hasattr(m, h)]
        if lack:
            raise AttributeError(f"lab_sections.{info.name} 缺少插件接口：{', '.join(lack)}")
        mods.append(m)
    mods.sort(key=lambda m: m.NUM)
    return mods
