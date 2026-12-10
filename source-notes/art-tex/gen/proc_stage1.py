import glob, os
from PIL import Image, ImageChops, ImageFilter, ImageOps

GEN = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW, PROC, SH = (os.path.join(GEN, d) for d in ("raw", "proc", "sheets"))
os.makedirs(PROC, exist_ok=True)


def base(f):
    return os.path.basename(f).rsplit("_", 1)[0]


def seamless(im):
    """Cross-blend with a half-offset copy; weight favors original in the center, offset copy at edges."""
    w, h = im.size
    off = ImageChops.offset(im, w // 2, h // 2)
    m = Image.new("L", (w, h))
    px = m.load()
    for y in range(h):
        dy = min(y, h - 1 - y) / (h / 2)
        for x in range(w):
            dx = min(x, w - 1 - x) / (w / 2)
            t = min(dx, dy) * 2.2  # 0 at edge -> 1 by ~45% inward
            px[x, y] = int(255 * max(0.0, min(1.0, t)))
    return Image.composite(im, off, m)


def crop_sq(im, alpha, margin=0.06, thr=8):
    bb = alpha.point(lambda v: 255 if v > thr else 0).getbbox()
    if not bb:
        return im
    cx, cy = (bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2
    s = max(bb[2] - bb[0], bb[3] - bb[1]) * (1 + 2 * margin)
    box = tuple(int(round(v)) for v in (cx - s / 2, cy - s / 2, cx + s / 2, cy + s / 2))
    canvas = Image.new(im.mode, (box[2] - box[0], box[3] - box[1]), (0,) * len(im.getbands()))
    canvas.paste(im.crop((max(box[0], 0), max(box[1], 0), min(box[2], im.width), min(box[3], im.height))),
                 (max(-box[0], 0), max(-box[1], 0)))
    return canvas


def black_to_premul(f, size=512, desat=False, floor=6):
    rgb = Image.open(f).convert("RGB")
    if desat:
        g = ImageOps.grayscale(rgb)
        rgb = Image.merge("RGB", (g, g, g))
    r, g, b = rgb.split()
    a = ImageChops.lighter(ImageChops.lighter(r, g), b)
    lut = [0 if v <= floor else min(255, int((v - floor) * 255 / (255 - floor))) for v in range(256)]
    a = a.point(lut)
    # premultiplied: on black bg the RGB already equals color*alpha; clamp RGB<=A and zero the noise floor
    rgb = Image.merge("RGB", [ImageChops.darker(c.point(lut), a) for c in rgb.split()])
    im = Image.merge("RGBA", (*rgb.split(), a))
    im = crop_sq(im, a).resize((size, size), Image.LANCZOS)
    return im


def transparent(f, size=512, desat=False):
    im = Image.open(f).convert("RGBA")
    if desat:
        g = ImageOps.grayscale(im.convert("RGB"))
        im = Image.merge("RGBA", (g, g, g, im.getchannel("A")))
    return crop_sq(im, im.getchannel("A")).resize((size, size), Image.LANCZOS)


def white_to_decal(f, size=512):
    rgb = Image.open(f).convert("RGB")
    lum = ImageOps.grayscale(rgb)
    a = lum.point(lambda v: min(255, int(max(0, 250 - v) * 255 / 250 * 1.1)))
    # unmix from white: C = (I - (1-a)*255)/a
    chans = []
    for c in rgb.split():
        cp, ap = c.load(), a.load()
        out = Image.new("L", c.size)
        op = out.load()
        for y in range(c.height):
            for x in range(c.width):
                al = ap[x, y] / 255
                op[x, y] = 0 if al < 0.02 else int(max(0, min(255, (cp[x, y] - (1 - al) * 255) / al)))
        chans.append(out)
    im = Image.merge("RGBA", (*chans, a))
    return crop_sq(im, a, margin=0.03).resize((size, size), Image.LANCZOS)


def save(im, name):
    im.save(os.path.join(PROC, name + ".png"))


if __name__ == "__main__":
    for f in sorted(glob.glob(RAW + "/c1_tile_*")) + [RAW + "/t00_test_0.jpg"]:
        im = Image.open(f)
        im = im.convert("RGB") if base(f) == "c1_tile_04" else im.convert("L")
        save(seamless(im).resize((512, 512), Image.LANCZOS), base(f).replace("t00_test", "c1_tile_t00") + "_seamless")
    save(seamless(Image.open(RAW + "/c5_scorch_05_0.jpg").convert("RGB")).resize((512, 512), Image.LANCZOS), "c5_scorch_05_seamless")
    for pat, sz, ds in (("c2_smoke", 512, False), ("c3_fire", 512, False), ("c4_ember", 256, False), ("c6_dust", 512, True)):
        for f in sorted(glob.glob(RAW + f"/{pat}_*")):
            save(black_to_premul(f, sz, ds), base(f) + "_premul")
    for pat, ds in (("c2t_smoke", False), ("c6t_dust", True), ("c5t_scorch", False)):
        for f in sorted(glob.glob(RAW + f"/{pat}_*")):
            save(transparent(f, 512, ds), base(f) + "_straight")
    for i in range(5):
        save(white_to_decal(RAW + f"/c5_scorch_{i:02d}_0.jpg"), f"c5_scorch_{i:02d}_decal_straight")
    for a in ("00", "01"):  # atlas: 2048 -> 1024 (256px cells), premultiplied from black
        f = RAW + f"/c7_atlas_{a}_0.jpg"
        rgb = Image.open(f).convert("RGB")
        r, g, b = rgb.split()
        al = ImageChops.lighter(ImageChops.lighter(r, g), b).point(lambda v: 0 if v <= 6 else min(255, int((v - 6) * 255 / 249)))
        Image.merge("RGBA", (*rgb.split(), al)).resize((1024, 1024), Image.LANCZOS).save(os.path.join(PROC, f"c7_atlas_{a}_4x4_premul.png"))
    print(len(os.listdir(PROC)), "files")
