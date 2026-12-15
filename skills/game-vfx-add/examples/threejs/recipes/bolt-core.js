// bolt-core.js —— D12 天雷的纯函数层（ART-D12 · FLUID-DESIGN §14.4）。不 import three，Node 单测直接用。
//
// 内容：确定性树形折线（中点位移深度 6、粗糙度 0.42–0.58、主干 64 段、分叉逐级变细变暗）、
// 节拍（预警 0–0.9 → 阶梯先导 0.70–0.90 → 主击 0.90 峰值保持 3 帧 → 余辉 τ 0.12 s → 断珠 → 收）、
// 贴地电弧连续爬动 + 交叉淡化换形（≤ 4 Hz）、BoltFlashGate（照 D6 MeteorFlashGate：任意 1.1 s 窗 ≤ 2 段、
// 按 director 共享、时间倒退清空）、被拒一发暗画参数、LIGHT_DELTA_CAP 0.07、最细线 0.8 px 亮度折算、
// 电离度转灰烟的反应钩子 CPU 半边（ionReactionCpu；TSL 半边在 F05-ion-smoke.js）。

// ---------------------------------------------------------------------------
// 确定性随机（实例无关、纯函数；与 RNG 流无关的局部序列，同种子同树）
// ---------------------------------------------------------------------------
function mulberry32( seed ) {

	let a = seed >>> 0;
	return function () {

		a |= 0; a = a + 0x6D2B79F5 | 0;
		let t = Math.imul( a ^ a >>> 15, 1 | a );
		t = t + Math.imul( t ^ t >>> 7, 61 | t ) ^ t;
		return ( ( t ^ t >>> 14 ) >>> 0 ) / 4294967296;

	};

}

// ---------------------------------------------------------------------------
// 树形折线（C08：中点位移深度 6、粗糙度 0.42–0.58、三层宽 0.34 / 0.13 / 0.038 合并一次绘制）
// ---------------------------------------------------------------------------
export const MIDPOINT_DEPTH = 6;
export const TREE_ROUGHNESS = 0.5;
export const D12_WIDTHS = [ 0.34, 0.13, 0.038 ];
export const D12_TIERS = Object.freeze( {
	high: Object.freeze( { branchLevels: 3, sparks: 24, ion: true } ),
	med: Object.freeze( { branchLevels: 2, sparks: 14, ion: true } ),
	low: Object.freeze( { branchLevels: 1, sparks: 8, ion: false } )
} );

/** 中点位移折线：p0 → p1 细分 depth 级，横向偏移逐层减半（roughness ∈ 0.42–0.58 控制偏移幅度）。 */
function midpointLine( p0, p1, depth, rough, rnd, out ) {

	let pts = [ p0, p1 ];
	for ( let d = 0; d < depth; d ++ ) {

		const next = [ pts[ 0 ] ];
		const amp = rough * Math.pow( 0.55, d );
		for ( let i = 0; i < pts.length - 1; i ++ ) {

			const a = pts[ i ], b = pts[ i + 1 ];
			const mx = ( a[ 0 ] + b[ 0 ] ) * 0.5, my = ( a[ 1 ] + b[ 1 ] ) * 0.5, mz = ( a[ 2 ] + b[ 2 ] ) * 0.5;
			const len = Math.hypot( b[ 0 ] - a[ 0 ], b[ 1 ] - a[ 1 ], b[ 2 ] - a[ 2 ] );
			// 沿垂直于线段的两个方向偏移（闪电主要在竖直面内，横向 xz 各一份）
			const off = ( rnd() * 2 - 1 ) * amp * len;
			const off2 = ( rnd() * 2 - 1 ) * amp * len * 0.35;
			next.push( [ mx + off, my + off2 * 0.2, mz + off2 ], b );

		}
		pts = next;

	}
	for ( const p of pts ) out.push( p );
	return out;

}

/**
 * 生成一棵闪电树：主干从云层 top 到落点 target（默认 [0,7.2,0] → [0,0.05,0]），64 段；
 * 每级分叉概率递减、长度取父段的 0.3–0.6、逐级变细变暗（level 1..3）。
 * 返回 { trunk, branches: [{ level, points, widthScale, brightScale }], seed }。
 */
export function makeBoltTree( seed = 7, { top = [ 0.12, 7.2, 0 ], target = [ 0, 0.06, 0 ], depth = MIDPOINT_DEPTH, roughness = TREE_ROUGHNESS } = {} ) {

	const rnd = mulberry32( ( seed >>> 0 ) ^ 0x9E3779B9 );
	const trunk64 = midpointLine( [ ...top ], [ ...target ], depth, roughness, rnd, [] );

	const branches = [];
	const branchFrom = ( pts, level, widthScale, brightScale, parentId = null ) => {

		if ( level > 3 ) return;
		// 每级分叉概率递减：L1 0.55 / L2 0.32 / L3 0.16
		const prob = level === 1 ? 0.55 : level === 2 ? 0.32 : 0.16;
		for ( let i = 4; i < pts.length - 4; i += 4 ) {

			if ( rnd() > prob ) continue;
			const p = pts[ i ];
			const dir = rnd() < 0.5 ? -1 : 1;
			const parentLen = level === 1 ? 2.8 : 1.1;
			const bl = parentLen * ( 0.3 + rnd() * 0.3 ); // 分叉长 0.3–0.6 × 父长
			const drop = bl * ( 0.55 + rnd() * 0.35 );
			const end = [ p[ 0 ] + dir * bl * ( 0.5 + rnd() * 0.5 ), Math.max( 0.05, p[ 1 ] - drop ), p[ 2 ] + ( rnd() * 2 - 1 ) * bl * 0.4 ];
			const ptsB = midpointLine( [ ...p ], end, depth, roughness, rnd, [] );
			// 细部分叉点太多：抽稀到 ≤ 24 点
			const slim = [];
			const stepN = Math.max( 1, Math.floor( ptsB.length / 24 ) );
			for ( let k = 0; k < ptsB.length; k += stepN ) slim.push( ptsB[ k ] );
			if ( slim[ slim.length - 1 ] !== ptsB[ ptsB.length - 1 ] ) slim.push( ptsB[ ptsB.length - 1 ] );
			const id = branches.length;
			branches.push( { id, parentId, level, points: slim, widthScale, brightScale } );
			branchFrom( slim, level + 1, widthScale * 0.55, brightScale * 0.6, id );

		}

	};
	branchFrom( trunk64, 1, 0.70, 0.80 );
	return { trunk: trunk64, branches, seed };

}

/** 嵌套父子树：med 核心中段分叉是 high 子集；low 再取 med 核心中的两条。 */
export function selectBoltBranches( tree, tier ) {

	const pick = ( list, n ) => {

		if ( list.length <= n ) return list.slice();
		return Array.from( { length: n }, ( _, i ) => list[ Math.floor( i * ( list.length - 1 ) / Math.max( 1, n - 1 ) ) ] );

	};
	const allL1 = tree.branches.filter( ( b ) => b.level === 1 );
	const visible = allL1.filter( ( b ) => b.points[ 0 ][ 1 ] >= 0.6 && b.points[ 0 ][ 1 ] <= 5.2 );
	const coreL1 = pick( visible.length >= 4 ? visible : allL1, Math.min( 4, allL1.length ) );
	if ( tier === 'low' ) return pick( coreL1, Math.min( 2, coreL1.length ) );
	const coreIds = new Set( coreL1.map( ( b ) => b.id ) );
	const coreL2all = tree.branches.filter( ( b ) => b.level === 2 && coreIds.has( b.parentId ) );
	const coreL2 = pick( coreL2all, Math.min( 3, coreL2all.length ) );
	if ( tier === 'med' ) return [ ...coreL1, ...coreL2 ];
	const extraL1 = allL1.filter( ( b ) => ! coreIds.has( b.id ) );
	const l1 = [ ...coreL1, ...pick( extraL1, Math.min( 1, extraL1.length ) ) ];
	const ids1 = new Set( l1.map( ( b ) => b.id ) );
	const coreL2Ids = new Set( coreL2.map( ( b ) => b.id ) );
	const extraL2 = tree.branches.filter( ( b ) => b.level === 2 && ids1.has( b.parentId ) && ! coreL2Ids.has( b.id ) );
	const l2 = [ ...coreL2, ...pick( extraL2, Math.min( 1, extraL2.length ) ) ];
	const ids2 = new Set( l2.map( ( b ) => b.id ) );
	const l3all = tree.branches.filter( ( b ) => b.level === 3 && ids2.has( b.parentId ) );
	return [ ...l1, ...l2, ...pick( l3all, Math.min( 3, l3all.length ) ) ];

}

/** 实际绘制数与 selectBoltBranches 完全同口径，不做隐性数量保底。 */
export function branchCountForTier( tree, tier ) {

	return selectBoltBranches( tree, tier ).length;

}

// ---------------------------------------------------------------------------
// 节拍与包络（一轮 4.0 s）
// ---------------------------------------------------------------------------
export const D12_CYCLE = 4.0;
export const D12_BEATS = Object.freeze( {
	warnStart: 0.0, leaderStart: 0.70, leaderEnd: 0.90, hit: 0.90,
	peakHoldEnd: 0.95, afterglowEnd: 1.25, beadsEnd: 1.70,
	smokeStart: 0.90, smokeEnd: 3.40, scorchLife: 4.5, end: 4.0
} );
export const RESTRIKE_AMP = 0.08; // 再击只是余辉上 ≤ 8% 的亮度起伏
export const AFTERGLOW_TAU = 0.12;

/** 阶梯先导进度（0.70–0.90：从上往下一节节探下来，返回 0..1 的阶梯值）。 */
export function leaderProgress( t, steps = 5 ) {

	if ( t < D12_BEATS.leaderStart || t >= D12_BEATS.hit ) return 0;
	const u = ( t - D12_BEATS.leaderStart ) / ( D12_BEATS.hit - D12_BEATS.leaderStart );
	return Math.min( 1, ( Math.floor( u * steps ) + 1 ) / steps );

}

/**
 * 主通道包络：{ phase, intensity, widthScale, color: [r,g,b], alpha }。
 * 峰值 0.90–0.95 保持 3 帧（同一次闪光）；0.95–1.25 余辉 τ 0.12 s 单调不增，蓝白 → 紫 → 压暗暗玫红，宽度收细；
 * 1.25–1.70 残通道断珠；restrike = 1 时余辉上叠 ≤ 8% 起伏；reducedFlash：主击峰值 × 0.5、只留余辉（无峰值保持段）。
 */
export function boltEnvelope( t, { hitAt = D12_BEATS.hit, reducedFlash = false, restrike = 0, granted = true } = {} ) {

	const dim = granted ? 1 : 0.3;
	const hit = hitAt - 1e-6;
	const peakEnd = hitAt + 0.05, agEnd = hitAt + 0.35, beadsEnd = hitAt + 0.80;
	if ( t < hit ) {

		if ( t >= D12_BEATS.leaderStart && t < hit ) return { phase: 'leader', intensity: 0.22 * dim, widthScale: 0.35, color: [ 0.62, 0.60, 1.0 ], alpha: 1 };
		return { phase: 'warn', intensity: 0, widthScale: 0, color: [ 0, 0, 0 ], alpha: 0 };

	}
	if ( t >= beadsEnd ) return { phase: 'idle', intensity: 0, widthScale: 0, color: [ 0, 0, 0 ], alpha: 0 };
	if ( reducedFlash ) {

		// 减闪：主击峰值 × 0.5 且只留余辉（无峰值保持段），0.05 s 后按余辉冷却
		const u = Math.max( 0, t - hitAt - 0.05 );
		const base = 0.5 * Math.exp( - u / AFTERGLOW_TAU ) * dim;
		if ( t >= agEnd ) return { phase: 'beads', intensity: 0.02 * dim, widthScale: 0.2, color: [ 0.30, 0.10, 0.16 ], alpha: 0.5 };
		return { phase: 'afterglow', intensity: base, widthScale: Math.max( 0.25, 1 - u * 2.2 ), color: [ 0.62, 0.55, 1.0 ], alpha: 1 };

	}
	if ( t < peakEnd ) return { phase: 'peak', intensity: 1.0 * dim, widthScale: 1.0, color: [ 0.90, 0.90, 1.0 ], alpha: 1 };
	if ( t < agEnd ) {

		const u = t - peakEnd;
		let v = Math.exp( - u / AFTERGLOW_TAU );
		if ( restrike ) v *= 1 + RESTRIKE_AMP * Math.sin( u * 31.0 ); // 再击 ≤ 8% 起伏
		v = Math.max( 0.14, v ); // 与断珠起点 0.14 平滑衔接，不在 1.25 s 回落后二次上跳
		// 颜色：蓝白 → 紫 → 压暗暗玫红（单调降温）
		const k = Math.min( 1, u / ( agEnd - peakEnd ) );
		const color = k < 0.5
			? [ 0.90 - 0.34 * ( k * 2 ), 0.90 - 0.42 * ( k * 2 ), 1.0 ]
			: ( () => { const u2 = ( k - 0.5 ) * 2; return [ 0.56 - 0.14 * u2, 0.48 - 0.36 * u2, 1.0 - 0.74 * u2 ]; } )();
		return { phase: 'afterglow', intensity: v * dim, widthScale: Math.max( 0.22, 1 - u * 2.6 ), color, alpha: 1 };

	}
	// 残通道断珠：一串暗玫红珠子，亮度低、逐步消失
	const u = ( t - agEnd ) / ( beadsEnd - agEnd );
	return { phase: 'beads', intensity: ( 1 - u ) * 0.14 * dim, widthScale: 0.18, color: [ 0.30, 0.10, 0.16 ], alpha: 0.75 * ( 1 - u ) };

}

// ---------------------------------------------------------------------------
// 贴地电弧：连续爬动 + 交叉淡化换形（换形频率 ≤ 4 Hz，24 px 块振荡 ≤ 3 次/秒由形状连续性保证）
// ---------------------------------------------------------------------------
export const ARC_MORPH_HZ = 2.0; // 换形 2 Hz（≤ 4 Hz 硬上限），交叉淡化期间总亮度恒定
export const ARC_CRAWL_SPEED = 0.9; // 噪声相位平移速度（连续爬动，不闪）

/** 爬动相位：随时间连续前进；减闪模式冻结（电弧静止）。 */
export function arcCrawlPhase( t, { reducedFlash = false } = {} ) {

	return reducedFlash ? 0 : t * ARC_CRAWL_SPEED;

}

/** 交叉淡化权重：周期 1/hz，a + b 恒为 1（总亮度起伏 0 < 0.10），形状 A/B 交替。 */
export function arcCrossfade( t, { hz = ARC_MORPH_HZ } = {} ) {

	const u = ( t * hz ) % 1;
	// 平滑三角波：0 → A，0.5 → B，1 → A；a + b 恒 1
	const tri = u < 0.5 ? u * 2 : 2 - u * 2;
	const s = tri * tri * ( 3 - 2 * tri );
	return { a: 1 - s, b: s, hz };

}

// ---------------------------------------------------------------------------
// 闪光闸（照 D6 MeteorFlashGate：任意 1.1 s 窗 ≤ 2 段、按 director 共享、时间倒退清空）
// ---------------------------------------------------------------------------
export const BOLT_FLASH_SEPARATION = 1.1;
export const BOLT_FLASH_CAP = 2;

/** 一发天雷的闪光段：主击 + 余辉前段合计 1 段（0.90–1.30，峰值保持的 2–3 帧属同一次闪光）。 */
export function boltFlashSpans( t0 = 0, hitAt = D12_BEATS.hit ) {

	return [ [ t0 + hitAt - 0.02, t0 + hitAt + 0.40 ] ];

}

function crowded( mine, others, cap, sep ) {

	const all = mine.map( ( s ) => [ s, true ] ).concat( others.map( ( s ) => [ s, false ] ) );
	const k = cap + 1, pick = [];
	const walk = ( from ) => {

		if ( pick.length === k ) {

			if ( ! pick.some( ( x ) => x[ 1 ] ) ) return false;
			let a = - Infinity, b = Infinity;
			for ( const [ s ] of pick ) {

				a = Math.max( a, s[ 0 ] );
				b = Math.min( b, s[ 1 ] );

			}
			return a - b <= sep + 1e-9;

		}
		for ( let i = from; i < all.length; i ++ ) {

			pick.push( all[ i ] );
			const hit = walk( i + 1 );
			pick.pop();
			if ( hit ) return true;

		}
		return false;

	};
	return walk( 0 );

}

export class BoltFlashGate {

	constructor( { separation = BOLT_FLASH_SEPARATION, cap = BOLT_FLASH_CAP } = {} ) {

		this.separation = separation;
		this.cap = cap;
		this.granted = [];

	}

	_rewind( t ) {

		const last = this.granted[ this.granted.length - 1 ];
		if ( last && t < last.t - 1e-6 ) this.granted.length = 0;

	}

	admits( t, hitAt = D12_BEATS.hit, owner = null ) {

		this._rewind( t );
		// 同一施放者同一发重复决策（reset / seek 重放会重新评估同一 t0）：已放行过就直接认，不重复记段
		if ( owner ) {

			for ( const g of this.granted ) if ( g.owner === owner && Math.abs( g.t - t ) < 1e-9 ) return true;

		}
		const others = [];
		for ( const g of this.granted ) others.push( ...g.spans );
		return ! crowded( boltFlashSpans( t, hitAt ), others, this.cap, this.separation );

	}

	grant( t, hitAt = D12_BEATS.hit, owner = null ) {

		this._rewind( t );
		if ( owner ) {

			for ( const g of this.granted ) if ( g.owner === owner && Math.abs( g.t - t ) < 1e-9 ) return;

		}
		this.granted.push( { t, spans: boltFlashSpans( t, hitAt ), owner } );
		while ( this.granted.length && Math.max( ...this.granted[ 0 ].spans.map( ( s ) => s[ 1 ] ) ) < t - this.separation - 1e-9 ) this.granted.shift();

	}

	reset() {

		this.granted.length = 0;

	}

}

const gates = new WeakMap();

/** 按 director 共享的闪光闸（同一个 director 里的所有施法者共用；不跨 director）。 */
export function boltFlashGate( owner ) {

	let g = gates.get( owner );
	if ( ! g ) gates.set( owner, g = new BoltFlashGate() );
	return g;

}

/** 被拒的一发暗画（通道 × 0.3、无光、无火花），不哑场；放行的正常出火花与光。 */
export function dimmedCastParams( { granted = true, tier = 'high' } = {} ) {

	return granted
		? { channelScale: 1.0, light: 1, sparks: D12_TIERS[ tier ].sparks }
		: { channelScale: 0.3, light: 0, sparks: 0 };

}

// ---------------------------------------------------------------------------
// 照度上限与最细线折算
// ---------------------------------------------------------------------------
export const LIGHT_DELTA_CAP = 0.07; // 主击时任何地面块相对亮度抬升封顶 0.07（断言线 0.08）

export function clampLightDelta( x ) {

	return Math.min( Math.max( x, 0 ), LIGHT_DELTA_CAP );

}

export const MIN_LINE_PX = 0.8;

/** 最细线 < 0.8 px 时按 0.8 px 画、亮度按面积比折算（不断线、不闪烁）。 */
export function foldLinePx( widthPx, brightness ) {

	if ( widthPx >= MIN_LINE_PX ) return { px: widthPx, gain: brightness };
	return { px: MIN_LINE_PX, gain: brightness * Math.max( 0, widthPx ) / MIN_LINE_PX };

}

// ---------------------------------------------------------------------------
// 电离烟反应钩子 CPU 半边（TSL 半边在 F05-ion-smoke.js，数学逐步一致）
// state = [A 电离度, 辅助, B 烟, 余量]：电离度按速率转进 B（烟）通道，随流走、总量守恒。
// params[0] = 转化进度（0..1，由 setReactionParams 逐步给；为 0 时不转）。
// ---------------------------------------------------------------------------
export const ION_CONVERT_RATE = 1.6; // 1/s：进度拉满时电离度以 1.6/s 的速率转入烟通道

export function ionReactionCpu( ctx ) {

	const s = ctx.state;
	const p = ctx.params && ctx.params.length ? ctx.params[ 0 ] : 0;
	if ( ! ( p > 0 ) ) return [ s[ 0 ], s[ 1 ], s[ 2 ], s[ 3 ] ];
	const k = Math.min( 1, Math.max( 0, p ) ) * Math.min( 1, ION_CONVERT_RATE * ctx.dt );
	const moved = s[ 0 ] * k;
	return [ s[ 0 ] - moved, s[ 1 ], s[ 2 ] + moved, s[ 3 ] ];

}

// ---------------------------------------------------------------------------
// 层开关（只改显示；D12 无世界系接力层，?handoff=0 按 URL 约定忽略）
// ---------------------------------------------------------------------------
export const D12_LAYER_NAMES = Object.freeze( [ 'cloud', 'bolt', 'arcs', 'sparks', 'debris', 'dust', 'scorch', 'ion', 'light' ] );
export const D12_FLUID_LAYERS = Object.freeze( [ 'ion' ] );

export function layerVisible( set, name ) {

	return ! set || set.has( name );

}

export function parseD12Layers( raw, handoff = null ) {

	if ( raw === null || raw === undefined || raw === '' ) return null;
	const set = new Set();
	for ( const part of String( raw ).split( ',' ) ) {

		const k = part.trim();
		if ( D12_LAYER_NAMES.includes( k ) ) set.add( k );

	}
	return set.size ? set : null;

}

export function clampGap( raw ) {

	if ( raw === null || raw === undefined || raw === '' ) return 0;
	const v = Number( raw );
	if ( ! Number.isFinite( v ) || v <= 0 ) return 0;
	return Math.min( Math.max( v, 0.2 ), 6.0 );

}
