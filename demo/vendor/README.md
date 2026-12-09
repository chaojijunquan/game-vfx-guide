# demo/vendor：实验室用的第三方库（离线、版本锁死）

实验室和冒烟页（`source-notes/smoke/`）都用 importmap 从这里加载，不依赖 CDN。每个库一个目录，目录里带该库原始的 LICENSE。
除 `three/examples/jsm/tsl/utils/SoftParticles.js` 打过一个补丁（见 [PATCHES.md](PATCHES.md)）外，所有文件与 npm 包里的原文件逐字节相同（2026-12-08 用 `cmp` 逐个核对）。

## 来源与校验

下载方式：在临时空目录里 `npm pack <包>@<版本>` 取 tarball 后解压，只拷下面列出的文件；没有执行 `npm install`，也没有运行包里的任何脚本。

| 库 | 版本 | 协议 | tarball sha1（下载文件实算） | `npm view <包>@<版本> dist.shasum` | 一致 |
|---|---|---|---|---|---|
| three | 0.187.0（r187） | MIT（`Copyright © 2010-2026 three.js authors`） | `face29ee2de9bcc31a1b573a76f224e35e0b2894` | `face29ee2de9bcc31a1b573a76f224e35e0b2894` | 是 |
| three.quarks | 0.18.0 | MIT（`Copyright (c) 2019 Forrest Sun`） | `013db4371e8a41bdaf51c0724bf76a42f7be5107` | `013db4371e8a41bdaf51c0724bf76a42f7be5107` | 是 |
| quarks.core | 0.18.0 | MIT（`Copyright (c) 2019 Forrest Sun`） | `6cd121d043f19bb7e52efb937f349f87d15975c1` | `6cd121d043f19bb7e52efb937f349f87d15975c1` | 是 |

npm 记录的 integrity：three `sha512-Qiu7R+Cmh8CstZsY1uJOSWnVlfo7ZtNLV7mF8Jltk3LB3AtDu9cRZlcnRKkAk8Y4z6KKw35z7Y7Urd7jWY8etA==`；three.quarks `sha512-Pp7TUHyIA6esrV/YVDma5dLn1lfGNd8rGW2usk9lRNZ7kRTT9aUlfVulwYhlHwHgwEWNL3ONQULK5XeMfTthHA==`；quarks.core `sha512-DxhGxsGLykIffHy74YZjcQOVRk09eB/1o+9DPiQveyAonpwIzpUu80EtwfZTjBVf9DvM0f8qLSXAjRqXKJ9IIQ==`。

## 拷了哪些文件（32 个，共 4 399 015 字节）

**three/**（27 个，4 050 118 字节），保持 npm 包里的目录结构，示例文件之间的相对 import 不用改：

- `LICENSE`
- `build/three.webgpu.js`、`build/three.tsl.js`、`build/three.core.js`（`three.webgpu.js` 从 `./three.core.js`、`./three.tsl.js` 导入，三个要一起放）
- `examples/jsm/tsl/display/`：`BloomNode.js`、`ChromaticAberrationNode.js`、`RGBShiftNode.js`、`OutlineNode.js`、`PixelationPassNode.js`、`SobelOperatorNode.js`、`AfterImageNode.js`、`MotionBlur.js`、`GodraysNode.js`、`radialBlur.js`、`CRT.js`、`FilmNode.js`、`RetroPassNode.js`、`LensflareNode.js`、`TransitionNode.js`、`GaussianBlurNode.js`（自写辉光、热浪类配方常用的模糊，单列进来）、`Shape.js`（被 `CRT.js` 引用）
- `examples/jsm/tsl/math/Bayer.js`（P18 的 `bayerDither`）
- `examples/jsm/tsl/utils/SoftParticles.js`（**已打补丁**）
- `examples/jsm/lines/webgpu/Line2.js`、`examples/jsm/lines/webgpu/LineSegments2.js`、`examples/jsm/lines/LineGeometry.js`、`examples/jsm/lines/LineSegmentsGeometry.js`

选取依据：施工设计书的后处理配方 P01–P18、拖尾 T2、软粒子 R4，再按 import 关系补齐依赖（相对 import 全部可解析；其余只依赖 `three/webgpu`、`three/tsl`）。
和 ADR-001 §6 的清单相比只多不少：ADR 写的 `examples/jsm/tsl/display/*.js` 与 `examples/jsm/lines/webgpu/*.js` 都在 r187 包里；ADR 没点名的 `SoftParticles.js` 实际路径是 `examples/jsm/tsl/utils/`，`bayerDither` 在 `examples/jsm/tsl/math/Bayer.js`。

**three.quarks/**（3 个，161 922 字节）：`LICENSE`、`dist/three.quarks.esm.js`（WebGL 基础包，webgpu 入口要从它导入）、`dist/three.quarks.webgpu.esm.js`。
没有拷 three.quarks 示例里的贴图（`cfxr *.png` 疑似商业资源 Cartoon FX Remaster，协议不明）；冒烟页的粒子贴图是程序生成的径向渐变。

**quarks.core/**（2 个，186 975 字节）：`LICENSE`、`dist/quarks.core.esm.js`（`three.quarks.esm.js` 里 `export * from 'quarks.core'`）。

## importmap（相对实验室页面 `demo/vfx-lab.html`）

```html
<script type="importmap">
{
  "imports": {
    "three": "./vendor/three/build/three.webgpu.js",
    "three/webgpu": "./vendor/three/build/three.webgpu.js",
    "three/tsl": "./vendor/three/build/three.tsl.js",
    "three/addons/": "./vendor/three/examples/jsm/",
    "three.quarks": "./vendor/three.quarks/dist/three.quarks.esm.js",
    "three.quarks/webgpu": "./vendor/three.quarks/dist/three.quarks.webgpu.esm.js",
    "quarks.core": "./vendor/quarks.core/dist/quarks.core.esm.js"
  }
}
</script>
```

冒烟页在 `source-notes/smoke/`，路径前缀换成 `../../demo/vendor/`。`"three"` 指向 `three.webgpu.js` 时 three.quarks 基础包能正常加载（冒烟 S4 实测）。

## 升级

换版本时：重新 `npm pack`、核对 `dist.shasum`、按上面的清单重拷，再看 [PATCHES.md](PATCHES.md) 里每个补丁是否还需要；跑一遍 `source-notes/smoke/` 的冒烟页，并更新本文件和 `source-notes/smoke-report.md`。
