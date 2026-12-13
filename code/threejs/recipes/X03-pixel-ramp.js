// X03 / X05 —— 像素风的「亮度 → 色阶 + Bayer 抖动」TSL 写法（D7「像素冲刺斩」的刀光、残影、火花共用）
//
// X03：lv = floor(l·n + (bayer − 0.5)·dither)（codex pxfx.js:468-479 的公式，自写成 TSL）；bayer 按当前渲染目标的像素坐标取 4×4 阈值 ——
//      像素管线（X01）里是低分辨率像素，像素 off 时是屏幕像素（同一套抖动，格子更细）。lv < 0 的片元不画（输出 0，不 discard：
//      overdraw 诊断照常换输出；预乘混合下 0 = 完全透明）。
// X05：色阶用 pixel-core.js glowRamp（6 档，暗部偏冷、亮部偏暖，没有近黑档），只选色不混色（像素画在档之间不渐变）。
// 色阶的 uniform 每个材质自己建（不共用模块级 uniform）。
import { Color } from 'three/webgpu';
import { uniform, screenCoordinate, floor, mod, float, select } from 'three/tsl';

/** 当前片元的 4×4 Bayer 阈值（(v + 0.5) / 16）：b4 = 4·b2(x & 1, y & 1) + b2((x >> 1) & 1, (y >> 1) & 1)，b2(x, y) = 2x + 3y − 4xy。 */
export function bayerNode() {

	const p = floor( screenCoordinate.xy );
	const b2 = ( x, y ) => x.mul( 2 ).add( y.mul( 3 ) ).sub( x.mul( y ).mul( 4 ) );
	const x0 = mod( p.x, 2 ), y0 = mod( p.y, 2 );
	const x1 = mod( floor( p.x.mul( 0.5 ) ), 2 ), y1 = mod( floor( p.y.mul( 0.5 ) ), 2 );
	return b2( x0, y0 ).mul( 4 ).add( b2( x1, y1 ) ).add( 0.5 ).div( 16 );

}

/** 一条色阶的 uniform（sRGB 十六进制 → 线性 Color）。每个材质自己调一次。 */
export function rampUniforms( hexes ) {

	return hexes.map( ( h ) => uniform( new Color( h ) ) );

}

/**
 * X03：亮度 l（节点，0..1）→ { color（选出的那一档，线性）, on（0 / 1：这一片元画不画）, level（档位，-1..n−1） }。
 * dither：抖动强度（节点或数）；bayer：bayerNode() 的结果（同一个材质里几处共用一次）。
 */
export function rampPick( l, ramp, { dither = 0.55, bayer = bayerNode() } = {} ) {

	const n = ramp.length;
	const lv = floor( l.mul( n ).add( bayer.sub( 0.5 ).mul( dither ) ) ).min( n - 1 );
	let color = ramp[ 0 ];
	for ( let i = 1; i < n; i ++ ) color = select( lv.greaterThanEqual( i ), ramp[ i ], color );
	const on = select( l.greaterThan( 0 ).and( lv.greaterThanEqual( 0 ) ), float( 1 ), float( 0 ) );
	return { color, on, level: lv };

}
