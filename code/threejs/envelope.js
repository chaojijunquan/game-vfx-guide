// envelope.js —— 分层时间曲线与色标渐变（纯函数，不依赖 three，可在 Node 里测）
//
// 一个配方由多层组成（核心 / 辉光 / 火花 / 烟 / 扭曲 / 光源 / 贴花），每层有自己的起止时刻和时间曲线，
// 层与层错峰：核心最先最短，辉光稍长，烟最晚最长（G2 §2.3 分层规律）。envelope() 用一组声明式参数描述一层：
//   delay   该层相对特效开始的延迟（秒）
//   attack  起势时长；0 = 一到 delay 就是峰值
//   hold    峰值保持时长
//   release 衰减时长；Infinity = 常亮层（由配方自己关）
//   peak    峰值（HDR 层可以 > 1）
//   attackEase / releaseEase  缓动名（见 EASE）或函数 x → y（0..1）
// ramp() / rampColor() 是 JS 侧的色标渐变，给每帧要更新的 uniform 用；着色器里的渐变见 fx-nodes.js 的 colorRamp。
// keyframes([[t, v, 插值?], …]) / colorKeys / sampleKeys（P2C-ENG-1 E5）：任意关键帧曲线，插值见 INTERP
// （linear / step / smooth / outBack / bell）；写在某个关键帧上的插值管「从它到下一个关键帧」那一段，opts.interp 是缺省值。

export const EASE = Object.freeze( {
	linear: ( x ) => x,
	inQuad: ( x ) => x * x,
	outQuad: ( x ) => 1 - ( 1 - x ) * ( 1 - x ),
	inCubic: ( x ) => x * x * x,
	outCubic: ( x ) => 1 - Math.pow( 1 - x, 3 ),
	outExpo: ( x ) => ( x >= 1 ? 1 : 1 - Math.pow( 2, - 10 * x ) ),
	inExpo: ( x ) => ( x <= 0 ? 0 : Math.pow( 2, 10 * x - 10 ) ),
	smooth: ( x ) => x * x * ( 3 - 2 * x )
} );

function easeFn( e ) {

	if ( e === undefined || e === null ) return EASE.linear;
	if ( typeof e === 'function' ) return e;
	const f = EASE[ e ];
	if ( ! f ) throw new Error( `未知缓动：${e}` );
	return f;

}

const clamp01 = ( x ) => ( x < 0 ? 0 : x > 1 ? 1 : x );

/** 一层在时刻 t（秒，相对特效开始）的强度。 */
export function envelope( t, { delay = 0, attack = 0, hold = 0, release = 0, peak = 1, attackEase, releaseEase } = {} ) {

	const fa = easeFn( attackEase );
	const fr = easeFn( releaseEase );
	const x = t - delay;
	if ( x < 0 ) return 0;
	if ( x < attack ) return peak * fa( clamp01( x / attack ) );
	const y = x - attack;
	if ( y <= hold ) return peak;
	if ( release === Infinity ) return peak;
	const z = y - hold;
	if ( z >= release ) return 0;
	return peak * ( 1 - fr( clamp01( z / release ) ) );

}

/** 层的起止时刻：{ start, end, active(t) }。release = Infinity 时 end = Infinity。 */
export function layerSpan( { delay = 0, attack = 0, hold = 0, release = 0 } = {} ) {

	const start = delay;
	const end = delay + attack + hold + release;
	return { start, end, active: ( t ) => t >= start && t < end };

}

function lerpValue( a, b, k ) {

	if ( Array.isArray( a ) ) return a.map( ( v, i ) => v + ( b[ i ] - v ) * k );
	return a + ( b - a ) * k;

}

/** 分段线性：stops = [[x, value], ...]，x 递增；value 可以是数或等长数组。端点外夹住。 */
export function ramp( stops, x ) {

	for ( let i = 1; i < stops.length; i ++ ) {

		if ( stops[ i ][ 0 ] < stops[ i - 1 ][ 0 ] ) throw new Error( 'ramp 色标的 x 必须递增' );

	}

	if ( x <= stops[ 0 ][ 0 ] ) return lerpValue( stops[ 0 ][ 1 ], stops[ 0 ][ 1 ], 0 );
	const last = stops[ stops.length - 1 ];
	if ( x >= last[ 0 ] ) return lerpValue( last[ 1 ], last[ 1 ], 0 );
	for ( let i = 1; i < stops.length; i ++ ) {

		const [ x1, v1 ] = stops[ i ];
		if ( x <= x1 ) {

			const [ x0, v0 ] = stops[ i - 1 ];
			const k = x1 > x0 ? ( x - x0 ) / ( x1 - x0 ) : 1;
			return lerpValue( v0, v1, k );

		}

	}

	return lerpValue( last[ 1 ], last[ 1 ], 0 );

}

const srgbToLinear = ( c ) => ( c <= 0.04045 ? c / 12.92 : Math.pow( ( c + 0.055 ) / 1.055, 2.4 ) );
const linearCache = new Map();

function hexToLinear( hex ) {

	let v = linearCache.get( hex );
	if ( ! v ) {

		v = [ ( hex >> 16 ) & 255, ( hex >> 8 ) & 255, hex & 255 ].map( ( c ) => srgbToLinear( c / 255 ) );
		linearCache.set( hex, v );

	}

	return v;

}

const linearStops = new WeakMap();

/** 色标渐变：stops = [[x, 0xRRGGBB(sRGB)], ...]，在线性空间插值，结果写进 out = [r, g, b] 并返回。 */
export function rampColor( stops, x, out = [ 0, 0, 0 ] ) {

	let lin = linearStops.get( stops );
	if ( ! lin ) {

		lin = stops.map( ( [ sx, hex ] ) => [ sx, hexToLinear( hex ) ] );
		linearStops.set( stops, lin );

	}

	const c = ramp( lin, x );
	out[ 0 ] = c[ 0 ];
	out[ 1 ] = c[ 1 ];
	out[ 2 ] = c[ 2 ];
	return out;

}

// ---------------------------------------------------------------------------
// 关键帧曲线（G6 §8.3 第 2 条：ramp() 只有分段线性，「闪」要分段常数、弹出要过冲、透明度要钟形）
// ---------------------------------------------------------------------------

const BACK_C1 = 1.70158; // outBack 的常用过冲系数（Penner），峰值约 +10%

/**
 * 段内插值方式：x 是段内进度 0..1，返回从 v0 走到 v1 的比例（bell 例外，见下）。
 *   linear  线性
 *   step    分段常数：段内保持 v0，到下一个关键帧才跳（「闪」、硬切）
 *   smooth  smoothstep
 *   outBack 过冲：先越过 v1 约 10% 再回落，段末正好 v1（弹出、关键帧过冲）
 *   bell    钟形：段内从 v0 升到 v1（段中点）再回到 v0，段末值是 v0（「亮一下」的透明度、亮度）
 */
export const INTERP = Object.freeze( {
	linear: ( x ) => x,
	step: ( x ) => ( x >= 1 ? 1 : 0 ),
	smooth: ( x ) => x * x * ( 3 - 2 * x ),
	outBack: ( x ) => 1 + ( BACK_C1 + 1 ) * Math.pow( x - 1, 3 ) + BACK_C1 * Math.pow( x - 1, 2 ),
	bell: ( x ) => Math.pow( Math.sin( Math.PI * x ), 2 )
} );

function interpFn( e ) {

	if ( e === undefined || e === null ) return INTERP.linear;
	if ( typeof e === 'function' ) return e;
	const f = INTERP[ e ];
	if ( ! f ) throw new Error( `未知插值方式：${e}（可用 ${Object.keys( INTERP ).join( ' / ' )}）` );
	return f;

}

function mixInto( a, b, k, out ) {

	if ( ! Array.isArray( a ) ) return a + ( b - a ) * k;
	const o = out || new Array( a.length );
	for ( let i = 0; i < a.length; i ++ ) o[ i ] = a[ i ] + ( b[ i ] - a[ i ] ) * k;
	return o;

}

function copyValue( v, out ) {

	if ( ! Array.isArray( v ) ) return v;
	const o = out || new Array( v.length );
	for ( let i = 0; i < v.length; i ++ ) o[ i ] = v[ i ];
	return o;

}

/**
 * 编译关键帧曲线。keys = [[t, value, interp?], …]，t 递增；value 是数或等长数组；第 3 项覆写这一段（从该关键帧到下一个）的插值方式。
 * opts.interp：缺省插值方式（名字或函数 x → y），默认 'linear'。
 * 越界钳到端点：t 早于第一个关键帧取首段 x = 0 的值，晚于最后一个取末段 x = 1 的值（bell 末段 x = 1 是 v0，见 INTERP）。
 * 返回 { at(t, out?), start, end, keys }；数组值可传 out 复用，避免每帧分配。
 */
export function keyframes( keys, { interp = 'linear' } = {} ) {

	if ( ! Array.isArray( keys ) || keys.length === 0 ) throw new Error( 'keyframes 至少要 1 个关键帧' );
	for ( let i = 1; i < keys.length; i ++ ) {

		if ( keys[ i ][ 0 ] < keys[ i - 1 ][ 0 ] ) throw new Error( 'keyframes 的 t 必须递增' );

	}

	const fallback = interpFn( interp );
	const segs = keys.map( ( k ) => ( k.length > 2 && k[ 2 ] !== undefined ? interpFn( k[ 2 ] ) : fallback ) );
	const n = keys.length;
	const evalSeg = ( i, x, out ) => mixInto( keys[ i ][ 1 ], keys[ i + 1 ][ 1 ], segs[ i ]( x ), out );

	return {
		keys,
		start: keys[ 0 ][ 0 ],
		end: keys[ n - 1 ][ 0 ],
		at( t, out ) {

			if ( n === 1 ) return copyValue( keys[ 0 ][ 1 ], out );
			if ( t <= keys[ 0 ][ 0 ] ) return evalSeg( 0, 0, out );
			if ( t >= keys[ n - 1 ][ 0 ] ) return evalSeg( n - 2, 1, out );
			for ( let i = 1; i < n; i ++ ) {

				const t1 = keys[ i ][ 0 ];
				if ( t < t1 ) {

					const t0 = keys[ i - 1 ][ 0 ];
					return evalSeg( i - 1, t1 > t0 ? ( t - t0 ) / ( t1 - t0 ) : 1, out );

				}

			}

			return evalSeg( n - 2, 1, out );

		}
	};

}

/** 不编译、直接取一次值（调试、少量调用用；每帧调用请先 keyframes() 编译）。 */
export function sampleKeys( keys, t, opts ) {

	return keyframes( keys, opts ).at( t );

}

/** 颜色关键帧：[[t, 0xRRGGBB(sRGB), interp?], …] → 在线性空间插值的曲线，at(t, out?) 返回 [r, g, b]（线性）。 */
export function colorKeys( stops, opts ) {

	return keyframes( stops.map( ( s ) => ( s.length > 2 ? [ s[ 0 ], hexToLinear( s[ 1 ] ), s[ 2 ] ] : [ s[ 0 ], hexToLinear( s[ 1 ] ) ] ) ), opts );

}
