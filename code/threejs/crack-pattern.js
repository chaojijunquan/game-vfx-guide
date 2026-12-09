// crack-pattern.js —— 三层地面贴花（E7，扩展 M15）的纯逻辑：程序化裂纹图案 + 时间曲线（不依赖 three，node 单测直接跑）
//
// 图案（G6 L13 的占位实现，参数可调）：中心放射的 rays 条裂纹 + cells × cells 的 Voronoi 网裂，坐标先用值噪声扭曲 warp。
// 一张 RGBA 图三层共用（同 seed 三层对齐）：
//   R 宽裂纹（暗层：焦黑遮挡）· G 窄裂纹芯（发光层：只在 R 里）· B 浅色碎屑斑点（碎屑层）· A = 255
// 时间曲线：
//   decalMaskRadius(t, life)  径向遮罩半径：前 3 帧（DECAL_CRAWL_S）从 0 爬到 0.95，30% 寿命收到 0.85，结束收到 0.25
//   glowColorAt(f) / glowHdrAt(f)  发光五段冷却（f = t / life）：蓝白 → 黄白 → 橙 → 红橙 → 暗红，60% 之后高光为 0
import { mulberry32 } from './rng.js';
import { keyframes } from './envelope.js';

/** 图案默认参数（G6 L13：13 条射线 + Voronoi，扭曲 0.08）。cells、宽度、碎屑密度是暂定的占位值。 */
export const CRACK_DEFAULTS = Object.freeze( { seed: 1, rays: 13, cells: 6, warp: 0.08, rayWidth: 0.028, cellWidth: 0.022, debris: 0.05 } );
/** 遮罩爬满用的时间（3 帧 @60 Hz）。 */
export const DECAL_CRAWL_S = 3 / 60;
/** 发光冷却色标 [寿命比例, [r, g, b] 线性]（G6 L13）。 */
export const GLOW_STOPS = Object.freeze( [
	[ 0, [ 0.75, 0.85, 1 ] ], [ 0.03, [ 1, 0.85, 0.55 ] ], [ 0.1, [ 1, 0.55, 0.18 ] ], [ 0.3, [ 1, 0.3, 0.05 ] ], [ 0.6, [ 0.5, 0.06, 0.01 ] ]
] );

const MASK_AFTER = keyframes( [ [ 0, 0.95 ], [ 0.3, 0.85 ], [ 1, 0.25 ] ] );
const GLOW_COLOR = keyframes( GLOW_STOPS.map( ( [ t, c ] ) => [ t, c ] ) );
// HDR：3.8（3.5–4）→ 2.3（10%）→ 1.25（30%）→ 0（60%）
const GLOW_HDR = keyframes( [ [ 0, 3.8 ], [ 0.1, 2.3 ], [ 0.3, 1.25 ], [ 0.6, 0 ] ] );

const smooth = ( e0, e1, x ) => {

	const t = Math.min( 1, Math.max( 0, ( x - e0 ) / ( e1 - e0 ) ) );
	return t * t * ( 3 - 2 * t );

};

function valueNoise( rng, cells ) {

	const g = new Float32Array( cells * cells );
	for ( let i = 0; i < g.length; i ++ ) g[ i ] = rng();
	return ( u, v ) => {

		const x = u * cells, y = v * cells;
		const x0 = Math.floor( x ), y0 = Math.floor( y );
		const fx = x - x0, fy = y - y0;
		const sx = fx * fx * ( 3 - 2 * fx ), sy = fy * fy * ( 3 - 2 * fy );
		const at = ( i, j ) => g[ ( ( ( j % cells ) + cells ) % cells ) * cells + ( ( ( i % cells ) + cells ) % cells ) ];
		const a = at( x0, y0 ), b = at( x0 + 1, y0 ), c = at( x0, y0 + 1 ), d = at( x0 + 1, y0 + 1 );
		return a + ( b - a ) * sx + ( c - a ) * sy + ( a - b - c + d ) * sx * sy;

	};

}

/** 生成 size × size 的 RGBA（Uint8Array）裂纹图案。同参数同结果。 */
export function crackPattern( size = 256, opts = {} ) {

	const o = Object.assign( {}, CRACK_DEFAULTS, opts );
	const rng = mulberry32( ( o.seed * 2654435761 ) >>> 0 );
	const nx = valueNoise( rng, 5 ), ny = valueNoise( rng, 5 ), nd = valueNoise( rng, 23 );
	const rays = [];
	for ( let k = 0; k < o.rays; k ++ ) rays.push( { a: ( k + ( rng() - 0.5 ) * 0.6 ) * Math.PI * 2 / o.rays, len: 0.55 + rng() * 0.4 } );
	const pts = [];
	for ( let j = 0; j < o.cells; j ++ ) for ( let i = 0; i < o.cells; i ++ ) pts.push( [ ( i + 0.15 + rng() * 0.7 ) / o.cells * 2 - 1, ( j + 0.15 + rng() * 0.7 ) / o.cells * 2 - 1 ] );
	const out = new Uint8Array( size * size * 4 );
	for ( let y = 0; y < size; y ++ ) {

		for ( let x = 0; x < size; x ++ ) {

			const u = ( x + 0.5 ) / size, v = ( y + 0.5 ) / size;
			let px = u * 2 - 1, py = v * 2 - 1;
			const r0 = Math.hypot( px, py );
			px += ( nx( u, v ) - 0.5 ) * 2 * o.warp;
			py += ( ny( u, v ) - 0.5 ) * 2 * o.warp;
			const r = Math.hypot( px, py );
			const ang = Math.atan2( py, px );
			// 射线：到最近一条射线的垂直距离，宽度随半径收窄，超过各自长度淡出
			let ray = 0;
			for ( const k of rays ) {

				let da = Math.abs( ang - k.a ) % ( Math.PI * 2 );
				if ( da > Math.PI ) da = Math.PI * 2 - da;
				if ( da > Math.PI / 2 ) continue;
				const dist = Math.sin( da ) * r;
				const w = o.rayWidth * ( 1.2 - 0.7 * Math.min( 1, r ) );
				const along = 1 - smooth( k.len * 0.8, k.len, r );
				ray = Math.max( ray, ( 1 - smooth( w * 0.5, w, dist ) ) * along );

			}

			// Voronoi 网裂：F2 - F1 小的地方是边
			let f1 = 9, f2 = 9;
			for ( const [ qx, qy ] of pts ) {

				const d = Math.hypot( px - qx, py - qy );
				if ( d < f1 ) {

					f2 = f1;
					f1 = d;

				} else if ( d < f2 ) f2 = d;

			}

			const cellEdge = ( 1 - smooth( o.cellWidth * 0.5, o.cellWidth, f2 - f1 ) ) * ( 1 - smooth( 0.55, 0.85, r ) );
			const radial = 1 - smooth( 0.9, 1.0, r0 );
			const wide = Math.max( ray, cellEdge * 0.85 ) * radial;
			// 窄芯：同一条裂纹，阈值更紧（只取宽裂纹最中间的一段）
			const core = smooth( 0.75, 0.97, wide ) * radial;
			const speck = nd( u * 3.7, v * 3.7 ) > 1 - o.debris * 2.2 ? ( 1 - smooth( 0.4, 0.95, r0 ) ) : 0;
			const i4 = ( y * size + x ) * 4;
			out[ i4 ] = Math.round( wide * 255 );
			out[ i4 + 1 ] = Math.round( core * 255 );
			out[ i4 + 2 ] = Math.round( speck * 255 );
			out[ i4 + 3 ] = 255;

		}

	}

	return out;

}

/** 径向遮罩半径（0..1，相对贴花半径）：爬 → 收。 */
export function decalMaskRadius( t, life ) {

	if ( t <= 0 ) return 0;
	if ( t < DECAL_CRAWL_S ) return 0.95 * ( t / DECAL_CRAWL_S );
	const f = Math.min( 1, t / life ), fc = Math.min( 0.29, DECAL_CRAWL_S / life );
	// 爬满那一刻是 0.95，之后 0.95 → 0.85（30% 寿命）→ 0.25（结束），分段线性
	if ( f <= 0.3 ) return 0.95 + ( 0.85 - 0.95 ) * ( f - fc ) / ( 0.3 - fc );
	return MASK_AFTER.at( f );

}

/** 发光颜色（线性 rgb）：f = t / life。 */
export function glowColorAt( f, out ) {

	return GLOW_COLOR.at( f, out );

}

/** 发光 HDR 倍率：60% 寿命之后为 0。 */
export function glowHdrAt( f ) {

	return f >= 0.6 ? 0 : GLOW_HDR.at( f );

}
