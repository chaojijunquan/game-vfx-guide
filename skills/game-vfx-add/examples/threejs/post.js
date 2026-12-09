// post.js —— 开关式后处理工厂 buildPipeline（WebGPURenderer + TSL 的 RenderPipeline）
//
// 场景 pass 用 MRT 输出三路：
//   output   —— 正常颜色
//   emissive —— 只有特效材质写入（vfxMrtNode），选择性 bloom（P01S）的输入；阈值 >= 0.6（设计书 §1.2 第 3 步 ④）
//   vfxMask  —— 特效材质写 1、其余写 0，实验室读数用来只统计特效像素（冒烟 S12：按材质写 MRT 可行，quarks 批也接得上）
// 附件的混合：emissive 跟随材质混合（加法火焰累加、预乘烟会遮住背后的辉光）；vfxMask 一律加法（> 0 即特效像素）。
//
// 三种接法（p2-notes §6 有最小示例，tests/browser/engine_check.py 两种后端都验）：
//   a 游戏直接 renderer.render(scene, camera)，没有后处理 —— 特效材质不挂 MRT（Director 默认），完整可见，只是没有选择性 bloom
//   b 游戏自己的后处理链（不认识本引擎的 MRT）—— 同 a，特效材质不挂 MRT
//   c 用本文件的 buildPipeline —— 之后调 director.usePipeline(pipe)，Director 才给特效材质挂 vfxMrtNode
// 材质挂了 mrtNode 却画到没有 MRT 的目标（画布）上会出错：WebGPU 报 WGSL「struct OutputType has no members」，
// WebGL2 报 GL_INVALID_OPERATION（draw buffers 缺输出），特效整个不见。所以 MRT 只在接法 c 打开。
//
// 开关编号对应设计书 §3.1：bloom = P01S、shockwave = P04、ca = P02、pixel = P06、retro = P13、outline = P05、afterImage = P09。
// 本步（P2b）只做实了 D1 用到的 bloom 与 vfxMask；其余开关接口已留好，打开会直接抛错并写明「P2c 实现」，不会静默忽略。
//
// 只用裸模块名 import（three/webgpu、three/tsl、three/addons/…），由 importmap 或打包器解析。
import { RenderPipeline, BlendMode, MaterialBlending, AdditiveBlending } from 'three/webgpu';
import { pass, mrt, output, float, vec4, max, select, luminance, step } from 'three/tsl';
import { bloom as bloomNodeFn } from 'three/addons/tsl/display/BloomNode.js';

export const BLOOM_MIN_THRESHOLD = 0.6;
export const BLOOM_DEFAULTS = Object.freeze( { strength: 0.6, radius: 0.3, threshold: 0.7, resolutionScale: 1 } );
// 辉光贡献超过这个亮度的像素也算特效像素（bloom 光晕在 vfxMask 之外，自定；与 meters.js LAB_CONSTANTS.bloom_mask_lum 一致）
export const BLOOM_MASK_LUM = 0.05;

const TODO_P2C = {
	shockwave: 'P04 屏幕冲击波（D5）',
	ca: 'P02 色差脉冲（D2）',
	pixel: 'P06 像素化管线（D7）',
	retro: 'P13 retroPass（S9 对照，?retro=1）',
	outline: 'P05 后处理描边（D8）',
	afterImage: 'P09 残影'
};

/**
 * @param {import('three/webgpu').WebGPURenderer} renderer
 * @param {import('three/webgpu').Scene} scene
 * @param {import('three/webgpu').Camera} camera
 * @param {{ bloom?: false|{strength?:number,radius?:number,threshold?:number,resolutionScale?:number},
 *           vfxMask?: boolean, shockwave?: boolean, ca?: boolean, pixel?: boolean, retro?: boolean,
 *           outline?: boolean, afterImage?: boolean }} options
 * @returns {{ pipeline: RenderPipeline, scenePass: any, bloomNode: any, colorNode: any, maskNode: any,
 *             passCount: number, mrt: boolean, options: object, render: () => void, dispose: () => void }}
 */
export function buildPipeline( renderer, scene, camera, options = {} ) {

	const opts = Object.assign( { bloom: false, vfxMask: true, shockwave: false, ca: false, pixel: false, retro: false, outline: false, afterImage: false }, options );
	for ( const key of Object.keys( TODO_P2C ) ) {

		if ( opts[ key ] ) throw new Error( `post.js: ${key}（${TODO_P2C[ key ]}）还没实现，P2c 实现` );

	}

	if ( opts.pixel && opts.retro ) throw new Error( 'post.js: pixel 与 retro 互斥' );

	const bloomOpts = opts.bloom ? Object.assign( {}, BLOOM_DEFAULTS, opts.bloom === true ? {} : opts.bloom ) : null;
	if ( bloomOpts && ! ( bloomOpts.threshold >= BLOOM_MIN_THRESHOLD ) ) {

		throw new RangeError( `post.js: 选择性 bloom 阈值必须 >= ${BLOOM_MIN_THRESHOLD}（收到 ${bloomOpts.threshold}），低阈值等于全屏 bloom（反例 P01）` );

	}

	const scenePass = pass( scene, camera );
	const outputs = { output };
	if ( bloomOpts ) outputs.emissive = vec4( 0, 0, 0, 1 );
	if ( opts.vfxMask ) outputs.vfxMask = float( 0 );
	if ( Object.keys( outputs ).length > 1 ) {

		const sceneMrt = mrt( outputs );
		if ( bloomOpts ) sceneMrt.setBlendMode( 'emissive', new BlendMode( MaterialBlending ) ).setClearColor( 'emissive', 0x000000, 1 );
		if ( opts.vfxMask ) sceneMrt.setBlendMode( 'vfxMask', new BlendMode( AdditiveBlending ) ).setClearColor( 'vfxMask', 0x000000, 0 );
		scenePass.setMRT( sceneMrt );

	}

	const color = scenePass.getTextureNode( 'output' );
	let bloomNode = null;
	let finalColor = color;
	let passCount = 0;
	if ( bloomOpts ) {

		bloomNode = bloomNodeFn( scenePass.getTextureNode( 'emissive' ), bloomOpts.strength, bloomOpts.radius, bloomOpts.threshold );
		bloomNode.setResolutionScale( bloomOpts.resolutionScale );
		finalColor = vec4( color.rgb.add( bloomNode.rgb ), 1 );
		passCount += 1; // bloom 按 1 项计（内部多次全屏绘制不拆开算，设计书 §5.1）

	}

	let maskNode = opts.vfxMask ? scenePass.getTextureNode( 'vfxMask' ).r.min( 1 ) : float( 0 );
	if ( bloomNode ) maskNode = max( maskNode, step( BLOOM_MASK_LUM, luminance( bloomNode.rgb ) ) );

	const pipeline = new RenderPipeline( renderer );
	pipeline.outputNode = finalColor;
	const hasMrt = Object.keys( outputs ).length > 1;

	return {
		pipeline, scenePass, bloomNode, colorNode: finalColor, maskNode, passCount,
		mrt: hasMrt, // director.usePipeline(pipe) 据此决定特效材质要不要挂 MRT
		options: Object.freeze( { ...opts, bloom: bloomOpts } ),
		render: () => pipeline.render(),
		dispose: () => {

			pipeline.dispose();
			if ( bloomNode && bloomNode.dispose ) bloomNode.dispose();
			if ( scenePass.dispose ) scenePass.dispose();

		}
	};

}

const mrtCache = new Map();

/**
 * 特效材质的 MRT：emissive = 输出颜色 × weight（进选择性 bloom），vfxMask = 1（输出有可见贡献的片元）。
 * 同一个 weight 共用一个节点。pass 带 MRT 时，pass 里没有的附件会被忽略（例如 low 档没有 emissive）。
 * 只能用在带 MRT 的 pass 里：画到画布（直接 renderer.render）时会出错，见文件头「三种接法」。挂不挂由 applyVfxMrt 决定。
 */
export function vfxMrtNode( weight = 1 ) {

	const key = Math.round( weight * 1000 );
	let node = mrtCache.get( key );
	if ( ! node ) {

		const visible = max( output.a, max( output.r, max( output.g, output.b ) ) ).greaterThan( 0.02 );
		node = mrt( {
			output,
			emissive: vec4( output.rgb.mul( weight ), output.a ),
			vfxMask: select( visible, float( 1 ), float( 0 ) )
		} );
		mrtCache.set( key, node );

	}

	return node;

}

/** 记下特效材质进 bloom 的倍率（userData.vfxEmissive）；不挂 MRT，挂不挂由 applyVfxMrt 按接法决定。返回材质本身。 */
export function markVfxMaterial( material, weight = 1 ) {

	material.userData.vfxEmissive = weight;
	return material;

}

/** on = true 挂 vfxMrtNode（接法 c），false 摘掉（接法 a / b）。有变化才标 needsUpdate（会重编译该材质）。 */
export function applyVfxMrt( material, on ) {

	const w = material.userData.vfxEmissive !== undefined ? material.userData.vfxEmissive : 1;
	const want = on ? vfxMrtNode( w ) : null;
	if ( ( material.mrtNode || null ) !== want ) {

		material.mrtNode = want;
		material.needsUpdate = true;

	}

	return material;

}
