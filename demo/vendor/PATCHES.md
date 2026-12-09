# demo/vendor 补丁记录

vendor 里的第三方文件原则上不改。必须改的，在这里逐条记录：原文件路径、diff、原因、上游的做法、什么时候可以删。

## P-001 three r187 `SoftParticles.js`：按相机类型换算场景深度

- 文件：`three/examples/jsm/tsl/utils/SoftParticles.js`（three@0.187.0，MIT）
- 日期：2026-12-08（P2 冒烟 S5）
- sha256：原版 `858acf10e2324dce9b5b6265e7855ca5edb2c7772a162bbe901321df9d3658dd` → 补丁版 `6f7feddfd9b9b21d9b3d67d50f1f7a6c5a96e5e41d23506c00d8bcade08afb55`

### 原因

r187 原版第 47 行写死 `perspectiveDepthToViewZ( viewportDepth, cameraNear, cameraFar )`，正交相机下场景深度换算错误。
冒烟 S5 实测（两种后端结果一致）：正交相机、间隙 0.05–1.3、distance 1 时，原版 10 块软粒子平面的不透明度全部是 0（整片看不见）；补丁版和透视相机下的读数逐值相同，淡出宽度比 1.000。
透视相机下补丁版与原版逐像素相同（512×288 读回，变化像素 0）。斜俯视（G2）、MOBA（G3）、RTS（G8）常用正交相机，所以必须补。

### 上游做法

three.js `dev` 分支（commit `4ac024e`，2026-12-08）新增了 `depthToViewZ( depth, near, far, camera )`（`src/nodes/display/ViewportDepthNode.js` 第 342 行）：正交相机用 `orthographicDepthToViewZ`，否则开了对数深度缓冲用 `logarithmicDepthToViewZ`，再否则用 `perspectiveDepthToViewZ`；`SoftParticles.js` 改为 `Fn( ( { camera } ) => depthToViewZ( viewportDepth, cameraNear, cameraFar, camera ) )().toConst()`。
r187 没有 `depthToViewZ`，所以补丁在 `Fn` 里按同样的顺序直接选函数（`Fn( ( { camera, renderer } ) => ... )` 的写法 r187 自己的 `src/nodes/accessors/Camera.js` 就在用）。

### diff

```diff
--- a/examples/jsm/tsl/utils/SoftParticles.js
+++ b/examples/jsm/tsl/utils/SoftParticles.js
@@ -1,4 +1,11 @@
-import { Fn, float, positionView, viewportDepthTexture, perspectiveDepthToViewZ, cameraNear, cameraFar } from 'three/tsl';
+import { Fn, float, positionView, viewportDepthTexture, perspectiveDepthToViewZ, orthographicDepthToViewZ, logarithmicDepthToViewZ, cameraNear, cameraFar } from 'three/tsl';
+
+// game-vfx-guide vendor patch (2026-12-08, MIT, see demo/vendor/PATCHES.md):
+// r187 converted the scene depth with perspectiveDepthToViewZ only, so soft particles
+// were wrong under an OrthographicCamera. The depth conversion below picks the function
+// by camera type, following upstream three.js dev `depthToViewZ( depth, near, far, camera )`
+// (src/nodes/display/ViewportDepthNode.js, commit 4ac024e). Delete this patch once the
+// vendored three.js ships `depthToViewZ` and its SoftParticles uses it.
 
 /**
  * @module SoftParticles
@@ -44,7 +51,13 @@
 	// Read the opaque scene depth captured before the particle pass and convert both
 	// the scene depth and the particle's depth to view space, so the gap between them
 	// can be measured in world units.
-	const sceneViewZ = perspectiveDepthToViewZ( viewportDepth, cameraNear, cameraFar ).toConst();
+	const sceneViewZ = Fn( ( { camera, renderer } ) => {
+
+		if ( camera.isOrthographicCamera === true ) return orthographicDepthToViewZ( viewportDepth, cameraNear, cameraFar );
+		if ( renderer.logarithmicDepthBuffer === true ) return logarithmicDepthToViewZ( viewportDepth, cameraNear, cameraFar );
+		return perspectiveDepthToViewZ( viewportDepth, cameraNear, cameraFar );
+
+	} )().toConst();
 	const depthDelta = positionView.z.sub( sceneViewZ ).div( distance ).saturate();
 
 	// Fade out as the particle approaches the scene; stay opaque when well in front of it.
```

### 验证

`source-notes/smoke/s05-soft-particles-ortho.html`，默认（WebGPU）与 `?forceWebGL=1`（WebGL2）都通过，读数见 `source-notes/smoke-report.md` 的 S5。
注意：WebGL2 后端上每次渲染里**第一个**读 `viewportDepthTexture` 的物体读到的不是本次的深度（原版、补丁版都一样，和本补丁无关）；冒烟页用一块不可见的「替死」软粒子让被测平面都不是第一个，`&sacrificial=0` 可复现。

### 什么时候删

vendor 的 three 升级到 `SoftParticles.js` 已经使用 `depthToViewZ` 的版本后，删掉本补丁，重跑 S5 确认。

## 未打的补丁（记一笔，P2 实验室用到时再定）

- `examples/jsm/tsl/display/MotionBlur.js`：r187 的采样分布不对称（G4 §5.1 第 3 条），上游 dev 已改。P10 动态模糊只在 H 档，实验室要用时再按上游替换这一段，并在这里补 P-002。
- `examples/jsm/tsl/display/GodraysNode.js`：平行光阴影的 viewZ 换算在 r187 用了透视公式（G4 §5.1 第 4 条）。P11 需要时同样处理。
