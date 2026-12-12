// X01 —— 低分辨率渲染加整数放大（pixelationPass，pixelSize 4）+ 像素格对齐相机，接法 c 的管线（D7「像素冲刺斩」用）
//
// 出处：three r187 examples/jsm/tsl/display/PixelationPassNode.js（MIT）—— 场景渲到 1 / pixelSize 的目标（最近邻），放大时按深度边压暗、
// 法线边提亮；G1 §1.5（codex prompt.js:76-118 的 three.js 落地：低分辨率 RT + 最近邻放大、关抗锯齿）；设计书 §3.2 D7 行、§5.1
// （pixelationPass 计 0 个后处理 pass：它替代场景 pass）。
//
// 为什么不写进 post.js 的 pixel 开关：任务约定这一轮不改共享引擎模块（post.js 的 pixel 仍是「P2c 实现」），所以这里是一个和 post.js
// buildPipeline 同形状的独立工厂 —— Director.usePipeline、VfxMeter.setSource、实验室的预算导出读的字段（scenePass / mrt / colorNode /
// maskNode / passCount / options / _bindDim / render / dispose）都有。以后并进 post.js 时，把这个文件的正文搬进 pixel 分支即可。
//
// 场景 pass 的 MRT：output（颜色）+ normal（PixelationPassNode 自己要的）+ vfxMask（特效材质写 1，读数只统计特效像素）。
// 没有 emissive：D7 不开 bloom（设计书 §3.2 D7 行：不开全屏 bloom），发光在特效材质里按色阶画（X03 / X05）。
// 法线边缺省关（normalEdge 0）：特效材质也写 normal 附件（跟着材质的加法混合），开了会在特效轮廓上多描一圈亮边。
//
// 像素格对齐（相机平移时像素不游动）：每次 render() 先把相机沿自己的右 / 上轴吸到「焦平面上一个低分辨率像素」的整数倍（pixel-core.js
// snapOffset / pixelWorldSize），格距按 options.focusDistance（米；缺省取第一次渲染时相机到 options.focus 的距离，按 1 cm 取整）定下后不变，格子原点钉在 options.origin（缺省世界原点）—— 都不随渲染历史变，同一时刻的画面可重放。焦平面附近的静止物体在相机平移时整格移动、轮廓不闪；
// 离焦平面远的地方仍有视差（透视相机做不到全屏零游动），lab_check 量的是焦平面一带（木桩、角色）。吸附只改相机位置，不改朝向；
// 实验室每帧渲染前由 hitfeel.apply 从基准姿态重写相机，所以这里不还原。
//
// 只用裸模块名 import（three/webgpu、three/tsl、three/addons/…）。
import { RenderPipeline, BlendMode, AdditiveBlending, Vector2, Vector3 } from 'three/webgpu';
import { mrt, output, normalView, float, vec4, uniform } from 'three/tsl';
import { pixelationPass } from 'three/addons/tsl/display/PixelationPassNode.js';
import { DIM_MAX, isDimReader } from '../director-core.js';
import { PIXEL_STYLE, pixelWorldSize, snapOffset } from './pixel-core.js';

export { PIXEL_STYLE };

const _size = new Vector2();
const _right = new Vector3();
const _up = new Vector3();
const _d = new Vector3();

/**
 * @param {import('three/webgpu').WebGPURenderer} renderer
 * @param {import('three/webgpu').Scene} scene
 * @param {import('three/webgpu').PerspectiveCamera} camera
 * @param {{ pixelSize?: number, depthEdge?: number, normalEdge?: number, vfxMask?: boolean, snap?: boolean, focus?: Vector3, focusDistance?: number, origin?: Vector3 }} options
 */
export function buildPixelPipeline( renderer, scene, camera, options = {} ) {

	const opts = Object.assign( { pixelSize: PIXEL_STYLE.pixelSize, depthEdge: PIXEL_STYLE.depthEdge, normalEdge: PIXEL_STYLE.normalEdge, vfxMask: true, snap: true, focus: null, focusDistance: 0, origin: null }, options );
	if ( ! ( Number.isInteger( opts.pixelSize ) && opts.pixelSize >= 1 ) ) throw new RangeError( `X01：pixelSize 要是 >= 1 的整数（收到 ${opts.pixelSize}）` );
	const scenePass = pixelationPass( scene, camera, opts.pixelSize, opts.normalEdge, opts.depthEdge );
	const outputs = { output, normal: normalView };
	if ( opts.vfxMask ) outputs.vfxMask = float( 0 );
	const sceneMrt = mrt( outputs );
	if ( opts.vfxMask ) sceneMrt.setBlendMode( 'vfxMask', new BlendMode( AdditiveBlending ) ).setClearColor( 'vfxMask', 0x000000, 0 );
	scenePass.setMRT( sceneMrt );

	const color = scenePass; // PixelationPassNode 本身就是放大后的颜色（深度边压暗已乘上）
	const maskNode = opts.vfxMask ? scenePass.getTextureNode( 'vfxMask' ).r.min( 1 ) : float( 0 );
	// 场景压暗：与 post.js 同一个口径（全局显示值由 Director 持有；特效像素不压）
	const dimU = uniform( 0 );
	let dimRead = null;
	const keep = float( 1 ).sub( dimU.clamp( 0, DIM_MAX ).mul( float( 1 ).sub( maskNode ) ) );
	const finalColor = vec4( color.rgb.mul( keep ), color.a );
	const pipeline = new RenderPipeline( renderer );
	pipeline.outputNode = finalColor;
	// 格距在第一次渲染（或低分辨率尺寸 / 视角变了）时定下来、原点固定，之后不随相机走：格距若跟着每帧的焦点距离变，
	// 离原点远时 round(a / s) 的那一格会被千分之一的格距变化推过半格（实测平移时轮廓照样游动）
	const snapState = { lastOffset: [ 0, 0 ], pixel: 0, lowHeight: 0, fov: 0, origin: new Vector3() };

	function snapCamera() {

		renderer.getDrawingBufferSize( _size );
		const lowH = Math.floor( _size.y / opts.pixelSize );
		if ( lowH !== snapState.lowHeight || camera.fov !== snapState.fov ) {

			const dist = opts.focusDistance > 0 ? opts.focusDistance : opts.focus ? Math.round( camera.position.distanceTo( opts.focus ) * 100 ) / 100 : 10;
			snapState.pixel = pixelWorldSize( dist, camera.fov, lowH );
			snapState.lowHeight = lowH;
			snapState.fov = camera.fov;
			if ( opts.origin ) snapState.origin.copy( opts.origin ); else snapState.origin.set( 0, 0, 0 );

		}

		const s = snapState.pixel;
		_right.set( 1, 0, 0 ).applyQuaternion( camera.quaternion );
		_up.set( 0, 1, 0 ).applyQuaternion( camera.quaternion );
		_d.subVectors( camera.position, snapState.origin );
		const dx = snapOffset( _d.dot( _right ), s ), dy = snapOffset( _d.dot( _up ), s );
		camera.position.addScaledVector( _right, dx ).addScaledVector( _up, dy );
		camera.updateMatrixWorld( true );
		snapState.lastOffset[ 0 ] = dx;
		snapState.lastOffset[ 1 ] = dy;

	}

	return {
		pipeline, scenePass, bloomNode: null, colorNode: finalColor, maskNode, passCount: 0,
		mrt: !! opts.vfxMask, // 有 vfxMask 附件时 Director 才给特效材质挂 vfxMrtNode
		distortion: false, vignette: null, screenWave: false,
		options: Object.freeze( { bloom: false, vfxMask: !! opts.vfxMask, pixel: true, pixelSize: opts.pixelSize, depthEdge: opts.depthEdge, normalEdge: opts.normalEdge, snap: !! opts.snap } ),
		/** 上一次 render() 的像素格对齐：相机偏移（米，沿右 / 上）、焦平面像素尺寸、低分辨率高。 */
		get snap() {

			return { offset: snapState.lastOffset.slice(), pixel: snapState.pixel, lowHeight: snapState.lowHeight, on: !! opts.snap };

		},
		get sceneDim() {

			return dimU.value;

		},
		_bindDim( fn ) {

			if ( ! isDimReader( fn ) ) throw new TypeError( '_bindDim 只接受 Director 的压暗读值函数（DimRamp.issueReader 发的）' );
			dimRead = fn;

		},
		get screenWaveAmps() {

			return [];

		},
		get chroma() {

			return 0;

		},
		render: () => {

			dimU.value = dimRead ? Math.min( DIM_MAX, Math.max( 0, Number( dimRead() ) || 0 ) ) : 0;
			if ( opts.snap ) snapCamera();
			return pipeline.render();

		},
		dispose: () => {

			pipeline.dispose();
			if ( scenePass.dispose ) scenePass.dispose();

		}
	};

}
