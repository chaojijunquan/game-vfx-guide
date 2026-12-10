"""图集每条边向内 4 px 那一行 / 列的 alpha 峰值，以及内容的包围盒（占格子的比例）。用法：edge_stats.py <图集 png>..."""
import sys

import numpy as np
from PIL import Image

for path in sys.argv[1:]:
    a = np.asarray(Image.open(path)).astype(np.float64)[..., 3] / 255
    c = a.shape[0] // 8
    f = a.reshape(8, c, 8, c).transpose(0, 2, 1, 3).reshape(64, c, c)
    k = max(1, c // 32)
    m = f > 0.05
    ys = [np.where(x.any(1))[0] for x in m]
    xs = [np.where(x.any(0))[0] for x in m]
    hmax = max((y.max() - y.min() + 1) / c for y in ys if len(y))
    wmax = max((x.max() - x.min() + 1) / c for x in xs if len(x))
    top = min(y.min() for y in ys if len(y)) / c
    bot = 1 - (max(y.max() for y in ys if len(y)) + 1) / c
    print(path.replace(chr(92), "/").split("/")[-1], f"near-edge alpha peak: top {f[:, k].max():.3f} bottom {f[:, -k - 1].max():.3f} left {f[:, :, k].max():.3f} right {f[:, :, -k - 1].max():.3f}",
          f"| bbox(alpha>0.05): height max {hmax:.2f}, width max {wmax:.2f}, min gap top {top:.3f} bottom {bot:.3f}")
