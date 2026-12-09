// shade-core.js —— 粒子自定义着色的纯逻辑（不依赖 three，node 单测直接跑；P2C-ENG-1 E1）
//
// 路线（K01 内做，不改 vendor）：quarks 的每粒子实例属性只有 offset / rotation / size / uvTile / color（拉伸面片另有 velocity），
// 其中 uvTile 是整 float32、每粒子每帧照 particle.uvTile 写。自定义着色的系统挂一个 ShadeBehavior：
//   uvTile = 种子档（0..1023 的整数）+ 寿命比例（0..0.999）
// 着色器里 floor / fract 拆回「每粒子随机数」和「寿命比例」。代价：这个系统不能再用 quarks 的序列帧（FrameOverLife / startTile），
// 改用规格里的 tiles（按寿命播放、可随机起始帧）。着色节点见 particle-shade.js。
//
//   normalizeShade(spec)       校验并补默认值，给出缓存键（同键的系统才可能合批）
//   encodeAgeSeed / decodeAgeSeed   打包 / 拆包（单测与读数用）
//   ShadeBehavior              quarks 行为：出生取种子档，每步写 uvTile
//   sortBackToFront(list, n, cam)   烟按到相机距离从远到近排（预乘混合要从远画到近）
//   RENDER_ORDER               渲染顺序约定（数值越大越后画）

/** 种子档数。出处：float32 尾数 24 位，整数部分 < 1024 时小数部分分辨率约 6e-5（寿命比例够用）。暂定。 */
export const SHADE_SEED_SLOTS = 1024;
/** 寿命比例上限：到 1 不进位到下一个种子档。 */
export const SHADE_AGE_MAX = 0.999;
/** 内置的解析形状（不用贴图）：柔圆点、四角星、圆环、拉长的火花。 */
export const SHADE_SHAPES = Object.freeze( [ 'softDot', 'star', 'ring', 'spark' ] );

const KNOWN = new Set( [ 'ramp', 'shape', 'erode', 'hdr', 'tiles', 'node', 'useMap', 'alpha' ] );
const fnIds = new WeakMap();
let fnNext = 1;

const clamp = ( x, a, b ) => ( x < a ? a : x > b ? b : x );

export function encodeAgeSeed( seed01, age01 ) {

	const slot = clamp( Math.floor( seed01 * SHADE_SEED_SLOTS ), 0, SHADE_SEED_SLOTS - 1 );
	return slot + clamp( age01, 0, SHADE_AGE_MAX );

}

export function decodeAgeSeed( v ) {

	const slot = Math.floor( v );
	return { seed: slot / SHADE_SEED_SLOTS, age: v - slot };

}

function checkKeys( keys, what ) {

	if ( ! Array.isArray( keys ) || keys.length < 2 ) throw new Error( `shade.${ what } 至少要 2 个关键点：[[t, 值], ...]` );
	for ( let i = 0; i < keys.length; i ++ ) {

		const t = keys[ i ][ 0 ];
		if ( typeof t !== 'number' || t < 0 || t > 1 ) throw new Error( `shade.${ what } 的 t 要在 0..1：${ t }` );
		if ( i > 0 && ! ( t > keys[ i - 1 ][ 0 ] ) ) throw new Error( `shade.${ what } 的 t 必须严格递增` );

	}

}

/**
 * 校验自定义着色规格并补默认值。字段：
 *   ramp   [[t, 0xRRGGBB], ...]   随寿命的颜色（sRGB 写，乘在粒子颜色上）
 *   shape  'softDot' | 'star' | 'ring' | 'spark'   解析形状（乘进 alpha）
 *   erode  { from = 0, to = 1, soft = 0.08, scale = 3, edge = 0, edgeColor = 0xffc070, edgeHdr = 2 }   噪声侵蚀（寿命 0..1 → 阈值 from..to）
 *   hdr    数 | [[t, 倍率], ...]   rgb 倍率（> 1 进 bloom）
 *   tiles  { cols, rows, frames = cols × rows, random = false, loops = 1 }   序列帧（按寿命播；random = 每粒子随机起始帧）
 *   useMap 有贴图时是否采样（默认 true）
 *   alpha  数   整体不透明度倍率
 *   node   (inputs) => vec4 | { rgb, a }   最后一步自定义；inputs = { age, seed, uv, tileUV, color, tex, rgb, a }
 * 返回冻结对象，key 是缓存键。
 */
export function normalizeShade( spec ) {

	if ( ! spec || typeof spec !== 'object' ) throw new Error( 'shade 规格要是对象' );
	for ( const k of Object.keys( spec ) ) if ( ! KNOWN.has( k ) ) throw new Error( `shade 规格有未知字段：${ k }（可用 ${ [ ...KNOWN ].join( ' / ' ) }）` );
	let ramp = null;
	if ( spec.ramp !== undefined ) {

		checkKeys( spec.ramp, 'ramp' );
		ramp = spec.ramp.map( ( [ t, c ] ) => [ t, c ] );

	}

	const shape = spec.shape ?? null;
	if ( shape !== null && ! SHADE_SHAPES.includes( shape ) ) throw new Error( `shade.shape 只能是 ${ SHADE_SHAPES.join( ' / ' ) }：${ shape }` );
	let erode = null;
	if ( spec.erode ) {

		const e = spec.erode;
		erode = { from: e.from ?? 0, to: e.to ?? 1, soft: e.soft ?? 0.08, scale: e.scale ?? 3, edge: e.edge ?? 0, edgeColor: e.edgeColor ?? 0xffc070, edgeHdr: e.edgeHdr ?? 2 };
		if ( ! ( erode.to > erode.from ) ) throw new Error( `shade.erode 要 from < to：${ erode.from } / ${ erode.to }` );

	}

	let hdr = spec.hdr ?? 1;
	if ( Array.isArray( hdr ) ) {

		checkKeys( hdr, 'hdr' );
		hdr = hdr.map( ( [ t, v ] ) => [ t, v ] );

	} else if ( typeof hdr !== 'number' || ! ( hdr >= 0 ) ) throw new Error( `shade.hdr 要是非负数或关键帧：${ hdr }` );
	let tiles = null;
	if ( spec.tiles ) {

		const { cols, rows } = spec.tiles;
		if ( ! ( cols >= 1 && rows >= 1 ) ) throw new Error( 'shade.tiles 要给 cols、rows（>= 1）' );
		tiles = { cols, rows, frames: spec.tiles.frames ?? cols * rows, random: !! spec.tiles.random, loops: spec.tiles.loops ?? 1 };

	}

	if ( spec.node !== undefined && typeof spec.node !== 'function' ) throw new Error( 'shade.node 要是函数 (inputs) => vec4' );
	let nodeId = 0;
	if ( spec.node ) {

		nodeId = fnIds.get( spec.node );
		if ( ! nodeId ) {

			nodeId = fnNext ++;
			fnIds.set( spec.node, nodeId );

		}

	}

	const out = { ramp, shape, erode, hdr, tiles, useMap: spec.useMap ?? true, alpha: spec.alpha ?? 1, node: spec.node ?? null };
	out.key = JSON.stringify( [ ramp, shape, erode, hdr, tiles, out.useMap, out.alpha, nodeId ] );
	return Object.freeze( out );

}

/**
 * quarks 行为：出生时取种子档（Math.random —— Director 在实例随机流里跑 quarks，所以可重放），
 * 每步写 particle.uvTile = 种子档 + 寿命比例（取这一步结束时的寿命，quarks 在行为之后才加 age）。
 */
export class ShadeBehavior {

	constructor() {

		this.type = 'VfxShade';

	}

	initialize( particle ) {

		particle.vfxSeed = Math.floor( Math.random() * SHADE_SEED_SLOTS );
		particle.uvTile = particle.vfxSeed;

	}

	update( particle, delta ) {

		const life = particle.life > 0 ? particle.life : 1;
		particle.uvTile = particle.vfxSeed + clamp( ( particle.age + delta ) / life, 0, SHADE_AGE_MAX );

	}

	frameUpdate() {}

	reset() {}

	clone() {

		return new ShadeBehavior();

	}

	toJSON() {

		return { type: this.type };

	}

}

/** 前 n 个粒子按到 cam 的距离从远到近排（原地；第 n 个之后不动）。 */
export function sortBackToFront( list, n, cam ) {

	const live = list.slice( 0, n );
	const d2 = ( p ) => {

		const dx = p.position.x - cam.x, dy = p.position.y - cam.y, dz = p.position.z - cam.z;
		return dx * dx + dy * dy + dz * dz;

	};

	live.sort( ( a, b ) => d2( b ) - d2( a ) );
	for ( let i = 0; i < n; i ++ ) list[ i ] = live[ i ];
	return list;

}

/**
 * 渲染顺序约定（quarks 批的 renderOrder，数值越大越后画）：地面贴花最先，烟其次（预乘混合，挡住后面的火光），
 * 主体火焰、核心、火花依次在上，闪光最后。D1 现有配方没有迁移（会改画面与确定性哈希），新配方按这张表填。
 */
export const RENDER_ORDER = Object.freeze( { ground: - 2, smoke: 0, body: 5, core: 7, sparks: 8, flash: 9 } );
