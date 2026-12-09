// distortion.js —— 屏幕扰动通道（P2C-ENG-1 E3；设计书 P04 冲击波 + 热浪）
//
// 只在接法 c 生效：buildPipeline( …, { distortion: true } ) 给场景 pass 加一路 distortion 附件（加法混合、清 0），
// 合成时按它偏移采样场景颜色（偏移长度夹到 DISTORTION_MAX_PX720 / 720 屏高 × distortionGain：减动、low 档时上限一起缩）。接法 a / b 没有这一路，Director 不画扰动网格。
// 扰动网格的材质：颜色输出 0（加法混合，不改画面），MRT 只写 distortion = 采样偏移（屏高单位，x 向右、y 向上）。
//   shockwaveMaterial()  圆环冲击波：uniforms.progress（环半径，0..1 面片半径）、uniforms.amp（偏移幅度，屏高单位）
//   heatHazeMaterial()   滚动噪声热浪：uniforms.time（模拟时间，配方自己累加，不用墙钟）、uniforms.amp
// 两个都乘共享的 distortionGain（Director 按档与安全设置写：low 档 0、减动 DISTORTION_REDUCED_GAIN）。
// 网格用 VFXInstance.addDistortion(mesh) 登记，showDistortion(mesh, on) 开关。
import { MeshBasicNodeMaterial, AdditiveBlending, DoubleSide } from 'three/webgpu';
import { uniform, uv, vec2, vec3, vec4, float, smoothstep, abs, mrt, max } from 'three/tsl';
import { fbm01 } from './fx-nodes.js';

/** 扰动偏移上限：720p 下 30 像素（G6 §4.3）。暂定，首批特效出图后校准。 */
export const DISTORTION_MAX_PX720 = 30;
/** 减动模式下的扰动倍率（「弱化或关闭」取弱化）。暂定。 */
export const DISTORTION_REDUCED_GAIN = 0.35;
/** 屏高单位的上限（合成时夹偏移长度用）。 */
export const DISTORTION_MAX = DISTORTION_MAX_PX720 / 720;

/** 所有扰动材质共用的倍率（Director 写）。 */
export const distortionGain = uniform( 1 );

const distortionNodes = new WeakMap();

/** 把材质设成扰动材质：颜色 0、加法、不写深度；MRT 只写 distortion（offset 是 vec2 节点，屏高单位）。 */
export function markDistortionMaterial( material, offset ) {

	material.colorNode = vec4( 0, 0, 0, 0 );
	material.transparent = true;
	material.depthWrite = false;
	material.blending = AdditiveBlending;
	material.side = DoubleSide;
	material.userData.vfxDistortion = true;
	material.userData.vfxEmissive = 0;
	distortionNodes.set( material, mrt( { distortion: vec4( offset.mul( distortionGain ), 0, 1 ) } ) );
	return material;

}

/** 扰动材质的 MRT 节点（post.js 的 MRT 访问器用）；不是扰动材质时 null。 */
export function distortionMrtOf( material ) {

	return distortionNodes.get( material ) || null;

}

/** 圆环冲击波（面片朝相机）。ring 内外各 thickness 宽，环上把画面往外推（采样点往里取）。 */
export function shockwaveMaterial( { thickness = 0.16 } = {} ) {

	const progress = uniform( 0 ), amp = uniform( 0 );
	const p = uv().mul( 2 ).sub( 1 );
	const r = p.length();
	const ring = float( 1 ).sub( smoothstep( 0, thickness, abs( r.sub( progress ) ) ) ).mul( float( 1 ).sub( smoothstep( 0.92, 1, r ) ) );
	const dir = p.div( max( r, 1e-4 ) );
	const offset = dir.mul( ring ).mul( amp ).negate();
	const material = markDistortionMaterial( new MeshBasicNodeMaterial(), offset );
	return { material, uniforms: { progress, amp } };

}

/** 热浪：滚动分形噪声，边缘淡出。time 用模拟时间。 */
export function heatHazeMaterial( { scale = 5, speed = 0.8 } = {} ) {

	const time = uniform( 0 ), amp = uniform( 0 );
	const q = uv();
	const n1 = fbm01( vec3( q.mul( scale ), time.mul( speed ) ) );
	const n2 = fbm01( vec3( q.mul( scale ).add( 17.3 ), time.mul( speed ).add( 5.1 ) ) );
	const edge = smoothstep( 0, 0.25, q.x ).mul( smoothstep( 0, 0.25, float( 1 ).sub( q.x ) ) ).mul( smoothstep( 0, 0.25, q.y ) ).mul( smoothstep( 0, 0.25, float( 1 ).sub( q.y ) ) );
	const offset = vec2( n1.sub( 0.5 ), n2.sub( 0.5 ) ).mul( 2 ).mul( edge ).mul( amp );
	const material = markDistortionMaterial( new MeshBasicNodeMaterial(), offset );
	return { material, uniforms: { time, amp } };

}
