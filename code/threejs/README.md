# code/threejs —— VFXDirector 参考实现（施工中）

本目录在 **P2** 阶段放入 three.js 版 `VFXDirector` 参考实现：

- 统一入口 `VFXDirector.spawn(id, params)`
- 对象池、低 / 中 / 高三档降级、独立带种子的特效随机数 `rng_vfx`、预算调速器
- 渲染主线：`WebGPURenderer` + TSL（不支持 WebGPU 时自动退回 WebGL2 后端）
- 只依赖 three.js 与 MIT / Zlib 协议的库（选型见 `source-notes/adr-001-threejs-baseline.md`）

## 同步约定

本目录下除本 `README.md` 外的每个文件，都必须与 `skills/game-vfx-add/examples/threejs/` 下的同名文件**逐字节一致**。
`source-notes/verify_repo.py` 的代码同步检查会逐个比对，任何一边多出、缺少或内容漂移都会判 FAIL。
修改时先改 `code/threejs/`，再原样复制到 `examples/threejs/`。
