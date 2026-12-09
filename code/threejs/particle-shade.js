// particle-shade.js —— quarks 粒子的自定义着色节点（P2C-ENG-1 E1，K01 路线：不改 vendor）
//
// 用法（配方）：K01 的 rateSystem / burstSystem 选项里给 shade 规格（字段见 shade-core.js normalizeShade）：
//   rateSystem( { material: additiveMaterial( null ), shade: { shape: 'softDot', ramp: [ [ 0, 0xfff2c0 ], [ 0.4, 0xff9a30 ], [ 1, 0x401008 ] ],
//                 erode: { from: 0.3, edge: 0.06 }, hdr: [ [ 0, 3 ], [ 0.3, 1.2 ] ] }, ... } )
// K01 给这个系统挂 ShadeBehavior（uvTile = 种子档 + 寿命比例）、给源材质一个随规格变的 type（不同规格不合批），
// VFXDirector 每帧同步批材质时把 colorNode 换成这里建的节点（quarks 重建材质后会自动重挂）。
//
// 节点顺序（与 quarks 默认图一致的部分照抄它的约定）：
//   1. 粒子颜色（quarks 写的显示值）× 贴图（tiles 时按寿命取帧），再按渲染器输出色彩空间解码成线性（quarks webgl-compatible 模式）
//   2. × ramp(寿命)（线性）· alpha × shape(uv) · 噪声侵蚀（阈值随寿命 from → to，前沿加 edgeColor × edgeHdr）· rgb × hdr(寿命) · alpha × alpha
//   3. node 回调（可选，拿到上面全部中间量，返回 vec4 或 { rgb, a }）
//   4. 软粒子淡出（材质开了软粒子时；读 Director 的共用深度贴图，淡出参数用 quarks 材质上的 softNearFade / softInvFadeDistance，
//      所以 Director 按档开关软粒子照常生效）
// 选择性 bloom（接法 c 的 emissive MRT）读的是材质最终输出，所以 hdr > 1 的部分照样进 bloom；档位乘子只管发射数，不受影响。
import {
	attribute, uv, vec2, vec3, vec4, float, floor, fract, texture, screenUV, materialReference, Fn, sRGBTransferEOTF, color, mix, clamp,
	smoothstep, step, abs, max, pow, perspectiveDepthToViewZ, orthographicDepthToViewZ, cameraNear, cameraFar, positionView
} from 'three/tsl';
import { LinearSRGBColorSpace } from 'three/webgpu';
import { colorRamp, fbm01, erode, erodeEdge } from './fx-nodes.js';
import { SHADE_SEED_SLOTS } from './shade-core.js';

export { normalizeShade, ShadeBehavior, RENDER_ORDER, SHADE_SHAPES } from './shade-core.js';

function displayToLinear( rgb, fast ) {

	return Fn( ( builder ) => {

		if ( builder.renderer.outputColorSpace === LinearSRGBColorSpace ) return rgb;
		if ( fast ) return rgb.mul( rgb.mul( rgb.mul( 0.305306011 ).add( 0.682171111 ) ).add( 0.012522878 ) );
		return sRGBTransferEOTF( rgb );

	} )();

}

/** [[t, v], ...] → 随 x 分段线性的 float 节点；数直接返回常量。 */
function scalarKeys( keys, x ) {

	if ( typeof keys === 'number' ) return float( keys );
	let out = float( keys[ 0 ][ 1 ] );
	for ( let i = 1; i < keys.length; i ++ ) {

		const t0 = keys[ i - 1 ][ 0 ], t1 = keys[ i ][ 0 ];
		out = mix( out, float( keys[ i ][ 1 ] ), clamp( x.sub( t0 ).div( Math.max( 1e-6, t1 - t0 ) ), 0, 1 ) );

	}

	return out;

}

/** 解析形状（quad uv 0..1 → 0..1 遮罩）。spark 沿 uv.x 拉长（拉伸面片的 x 是速度方向）。 */
export function shapeMask( name, uvNode = uv() ) {

	const p = uvNode.mul( 2 ).sub( 1 );
	const r = p.length();
	switch ( name ) {

		case 'softDot': return pow( float( 1 ).sub( smoothstep( 0, 1, r ) ), 2 );
		case 'ring': return float( 1 ).sub( smoothstep( 0, 0.16, abs( r.sub( 0.62 ) ) ) ).mul( float( 1 ).sub( smoothstep( 0.9, 1, r ) ) );
		case 'star': {

			const arms = float( 0.04 ).div( abs( p.x.mul( p.y ) ).mul( 10 ).add( 0.04 ) );
			return clamp( arms.mul( float( 1 ).sub( r ) ).add( pow( max( float( 0 ), float( 1 ).sub( r.mul( 2.2 ) ) ), 2 ) ), 0, 1 );

		}

		case 'spark': return pow( max( float( 0 ), float( 1 ).sub( vec2( p.x.mul( 0.9 ), p.y.mul( 3.5 ) ).length() ) ), 1.5 );
		default: throw new Error( '未知形状：' + name );

	}

}

function sceneViewDepth( depthTexture ) {

	return Fn( ( builder ) => {

		const d = texture( depthTexture, screenUV ).x;
		const viewZ = builder.camera && builder.camera.isOrthographicCamera
			? orthographicDepthToViewZ( d, cameraNear, cameraFar )
			: perspectiveDepthToViewZ( d, cameraNear, cameraFar );
		return viewZ.negate();

	} )();

}

/**
 * 建自定义着色的 colorNode。spec 是 normalizeShade 的结果；
 * opts = { map, soft, depthTexture, fastColorDecode, premultiplied }（Director 按批材质填）。返回 vec4 节点（线性 rgb、alpha）。
 * 形状、侵蚀、alpha 倍率合成一个裁切量 cut：
 *   - 都乘进 a；
 *   - 预乘材质（One / OneMinusSrcAlpha，rgb 直接加到画面上、不乘 a）：rgb 也乘 cut，否则被裁掉的地方是亮方块（返修 5）；
 *   - 加法材质（SrcAlpha / One）：混合时已乘 a，rgb 不再乘（不改原来的观感），只在最终输出（回调、软粒子之后）a = 0 处把 rgb 清零，免得污染 vfxMask 与 bloom；
 *   - 侵蚀亮边只在粒子的形状 / 贴图范围内（cover），不出方块的角。
 */
export function shadeColorNode( spec, { map = null, soft = false, depthTexture = null, fastColorDecode = false, premultiplied = false } = {} ) {

	const packed = attribute( 'uvTile', 'float' );
	const seed = floor( packed ).div( SHADE_SEED_SLOTS );
	const age = clamp( fract( packed ), 0, 1 );
	const quadUV = uv();
	let tileUV = quadUV;
	if ( spec.tiles ) {

		const { cols, rows, frames, random, loops } = spec.tiles;
		const start = random ? floor( seed.mul( frames ) ) : float( 0 );
		const frame = floor( start.add( age.mul( frames * loops ) ) ).mod( frames );
		const col = frame.mod( cols ), row = float( rows - 1 ).sub( floor( frame.div( cols ) ) );
		tileUV = quadUV.add( vec2( col, row ) ).div( vec2( cols, rows ) );

	}

	const pcolor = attribute( 'color', 'vec4' );
	let display = pcolor.rgb;
	let a = pcolor.a;
	let tex = null;
	if ( map && spec.useMap ) {

		tex = texture( map, tileUV );
		display = display.mul( tex.rgb );
		a = a.mul( tex.a );

	}

	const linColor = displayToLinear( pcolor.rgb, fastColorDecode );
	let rgb = displayToLinear( display, fastColorDecode );
	if ( spec.ramp ) rgb = rgb.mul( colorRamp( age, spec.ramp ) );
	let cut = float( 1 ), cover = tex ? tex.a : float( 1 );
	if ( spec.shape ) {

		const sm = shapeMask( spec.shape, quadUV );
		cut = cut.mul( sm );
		cover = cover.mul( sm );

	}

	let edgeRgb = null;
	if ( spec.erode ) {

		const e = spec.erode;
		const n = fbm01( vec3( quadUV.mul( e.scale ), seed.mul( 37.0 ) ) );
		const progress = mix( float( e.from ), float( e.to ), age );
		cut = cut.mul( erode( n, progress, e.soft ) );
		if ( e.edge > 0 ) edgeRgb = color( e.edgeColor ).mul( e.edgeHdr ).mul( erodeEdge( n, progress, e.edge, e.soft * 0.5 ) ).mul( cover );

	}

	if ( spec.alpha !== 1 ) cut = cut.mul( spec.alpha );
	a = a.mul( cut );
	if ( premultiplied ) rgb = rgb.mul( cut );
	if ( edgeRgb ) rgb = rgb.add( edgeRgb );
	rgb = rgb.mul( scalarKeys( spec.hdr, age ) );
	if ( spec.node ) {

		const r = spec.node( { age, seed, uv: quadUV, tileUV, color: vec4( linColor, pcolor.a ), tex, rgb, a } );
		if ( r && r.isNode ) {

			rgb = r.rgb;
			a = r.a;

		} else if ( r ) {

			if ( r.rgb ) rgb = r.rgb;
			if ( r.a !== undefined ) a = typeof r.a === 'number' ? float( r.a ) : r.a;

		}

	}

	let out = vec4( rgb, a );
	if ( soft && depthTexture ) {

		const near = materialReference( 'softNearFade', 'float' );
		const inv = materialReference( 'softInvFadeDistance', 'float' );
		out = out.mul( inv.mul( sceneViewDepth( depthTexture ).sub( near ).sub( positionView.z.negate() ) ).saturate() );

	}

	// 最终输出阶段（自定义回调、软粒子之后）：加法材质按最终 alpha 清 rgb —— alpha 为 0 时看不见，也不能写进 vfxMask / 辉光。
	// 预乘材质不清：预乘下 alpha = 0、rgb > 0 是纯加法的光，看得见，算特效像素
	if ( ! premultiplied ) out = vec4( out.rgb.mul( step( 1e-3, out.a ) ), out.a );

	return out;

}

/** 每粒子随机 0..1 的辅助（回调里用：inputs.seed 已经是 0..1；需要第二个独立随机数时 hash 一下）。 */
export function seedHash( seed, k = 1 ) {

	return fract( seed.mul( 127.1 * k ).add( 0.31 * k ).sin().mul( 43758.5453 ) );

}

