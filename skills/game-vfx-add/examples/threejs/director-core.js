// director-core.js —— VFXDirector 不依赖 three 的池与调度内核
//
// - PoolKernel：每预设池上限（默认 8，plume maxPoolPer）、全局 maxActive（PC 128 / 移动 32）、
//   满额时按优先级淘汰（3 命中 > 2 投射物 > 1 状态 > 0 环境；先淘汰优先级最低的、同级里最旧的；命中类不被拒）、
//   tierMask（对象按档出现，sparcoon）、档位乘子 1 / 0.6 / 0.3、粒子封顶（three.quarks 没有上限，由 Director 封）。
// - FlashLimiter：局部闪光（星芒、闪光圈、瞬时光源）1 秒闭区间滑窗 <= 3 次；减闪模式强度封顶 0.15（ultra-elements）。
// - PulseGuard：全屏弱提亮守卫（「通天大仙」2026-12-08 拍板：Δ < 0.10、每秒 <= 3 次、减闪模式关闭）；
//   Director 留余量把 Δ 夹到 0.08（自定）。
// 设计依据：source-notes/skill-content-plan.md §2.2 director-design ③ ⑧ ⑨、§3.1、§3.3。
// 纯 JS（tests/engine/director-core.test.mjs）。

export const TIER_MULT = Object.freeze( { high: 1, med: 0.6, low: 0.3 } );
export const PRIORITY = Object.freeze( { ambient: 0, status: 1, projectile: 2, hit: 3 } );
export const ALL_TIERS = Object.freeze( [ 'low', 'med', 'high' ] );
const EPS = 1e-9;

export class PoolKernel {

	/**
	 * @param {{ maxActive?:number, globalParticles?:{low:number,med:number,high:number}, tier?:'low'|'med'|'high' }} opts
	 */
	constructor( { maxActive = 128, globalParticles = null, tier = 'high' } = {} ) {

		this.maxActive = maxActive;
		this.globalParticles = globalParticles;
		this.tier = tier;
		this.defs = new Map();
		this._active = []; // 在场 slot，按出生顺序
		this._serial = 0;
		this.stats = { overflow: 0, rejected: 0, evicted: 0, rejectedByTier: 0 };

	}

	define( { id, priority = 0, maxPool = 8, tierMask = ALL_TIERS, maxParticles = Infinity } ) {

		if ( ! id ) throw new Error( 'define 需要 id' );
		const def = { id, priority, maxPool, tierMask: [ ...tierMask ], maxParticles };
		this.defs.set( id, def );
		return def;

	}

	setTier( tier ) {

		if ( ! ( tier in TIER_MULT ) ) throw new RangeError( 'tier 必须是 low / med / high：' + tier );
		this.tier = tier;

	}

	get mult() {

		return TIER_MULT[ this.tier ];

	}

	get activeCount() {

		return this._active.length;

	}

	get globalParticleCap() {

		return this.globalParticles ? this.globalParticles[ this.tier ] : Infinity;

	}

	/** 在场 slot 数组（按出生顺序）。直接返回内部数组、不每步新建生成器（审查 P2）；遍历期间不要 acquire / release。 */
	active() {

		return this._active;

	}

	countOf( id ) {

		let n = 0;
		for ( const s of this._active ) if ( s.id === id ) n ++;
		return n;

	}

	allowed( id ) {

		const def = this.defs.get( id );
		return !! def && def.tierMask.includes( this.tier );

	}

	_evict( slot, evicted ) {

		this.release( slot );
		this.stats.evicted ++;
		evicted.push( slot );

	}

	/**
	 * 申请一个 slot。返回 { slot, evicted, reason }：slot 为 null 时 reason 是 'tier'（当前档不创建）或 'full'（满额被拒）。
	 * evicted 是被淘汰的旧 slot（调用方负责把对应实例 kill 掉回池）。
	 */
	acquire( id, now = 0 ) {

		const def = this.defs.get( id );
		if ( ! def ) throw new Error( '未注册的特效：' + id );
		const evicted = [];
		if ( ! def.tierMask.includes( this.tier ) ) {

			this.stats.rejectedByTier ++;
			return { slot: null, evicted, reason: 'tier' };

		}

		// 1) 每预设池上限：回收同预设最旧的
		if ( this.countOf( id ) >= def.maxPool ) {

			for ( const s of this._active ) if ( s.id === id ) {

				this._evict( s, evicted );
				break;

			}

		}

		// 2) 全局上限：先淘汰优先级更低的（最低优先，同级最旧）；没有更低的：命中类淘汰最旧的命中，其余被拒
		if ( this._active.length >= this.maxActive ) {

			let victim = null;
			for ( const s of this._active ) {

				if ( s.priority >= def.priority ) continue;
				if ( ! victim || s.priority < victim.priority ) victim = s; // 同级保留先遇到的（更旧）

			}

			if ( ! victim && def.priority >= PRIORITY.hit ) {

				for ( const s of this._active ) if ( s.priority >= PRIORITY.hit ) {

					victim = s;
					break;

				}

			}

			if ( ! victim ) {

				this.stats.rejected ++;
				return { slot: null, evicted, reason: 'full' };

			}

			this._evict( victim, evicted );

		}

		const slot = { id, def, priority: def.priority, serial: this._serial ++, born: now, active: true, instance: null };
		this._active.push( slot );
		return { slot, evicted, reason: null };

	}

	release( slot ) {

		if ( ! slot || ! slot.active ) return;
		slot.active = false;
		const i = this._active.indexOf( slot );
		if ( i >= 0 ) this._active.splice( i, 1 );

	}

	clear() {

		for ( const s of this._active ) s.active = false;
		this._active.length = 0;

	}

	/** 本档下这个实例的粒子上限 = floor(定义上限 × 档位乘子)。 */
	particleCap( slot ) {

		const m = slot.def.maxParticles;
		return m === Infinity ? Infinity : Math.floor( m * this.mult );

	}

	/**
	 * 本步该实例的发射乘子：正常为档位乘子；在场粒子到达本实例上限 → 0；
	 * 全局在场粒子到达全局上限 → 非命中类 0（命中类在自己的上限内照发）。每次夹成 0 计一次溢出。
	 */
	emissionScale( slot, live, totalLive = live ) {

		const capped = live >= this.particleCap( slot ) ||
			( totalLive >= this.globalParticleCap && slot.priority < PRIORITY.hit );
		if ( capped ) {

			this.stats.overflow ++;
			return 0;

		}

		return this.mult;

	}

}

/** 局部闪光限流：任意 1 秒闭区间内最多 maxPerSec 次；被拒的请求不计数。返回放行的强度（0 = 拒绝）。 */
export class FlashLimiter {

	constructor( { maxPerSec = 3, windowS = 1, reducedCap = 0.15 } = {} ) {

		this.maxPerSec = maxPerSec;
		this.windowS = windowS;
		this.reducedCap = reducedCap;
		this.times = [];
		this.stats = { allowed: 0, denied: 0 };

	}

	_prune( t ) {

		while ( this.times.length && t - this.times[ 0 ] > this.windowS + EPS ) this.times.shift();

	}

	count( t ) {

		this._prune( t );
		return this.times.length;

	}

	request( t, intensity = 1, { reducedFlash = false } = {} ) {

		this._prune( t );
		let k = Math.min( 1, Math.max( 0, intensity ) );
		if ( k <= 0 ) return 0;
		if ( this.times.length >= this.maxPerSec ) {

			this.stats.denied ++;
			return 0;

		}

		if ( reducedFlash ) k = Math.min( k, this.reducedCap );
		this.times.push( t );
		this.stats.allowed ++;
		return k;

	}

	reset() {

		this.times.length = 0;
		this.stats.allowed = this.stats.denied = 0;

	}

}

/** 全屏弱提亮守卫：整屏提亮只能经它发出。返回放行的 Δ（0 = 拒绝）。 */
export class PulseGuard {

	constructor( { maxDelta = 0.08, maxPerSec = 3, windowS = 1 } = {} ) {

		this.maxDelta = maxDelta;
		this.maxPerSec = maxPerSec;
		this.windowS = windowS;
		this.times = [];
		this.stats = { allowed: 0, denied: 0, clamped: 0 };

	}

	request( t, delta, { reducedFlash = false } = {} ) {

		while ( this.times.length && t - this.times[ 0 ] > this.windowS + EPS ) this.times.shift();
		if ( ! ( delta > 0 ) ) return 0;
		if ( reducedFlash || this.times.length >= this.maxPerSec ) {

			this.stats.denied ++;
			return 0;

		}

		let d = delta;
		if ( d > this.maxDelta ) {

			d = this.maxDelta;
			this.stats.clamped ++;

		}

		this.times.push( t );
		this.stats.allowed ++;
		return d;

	}

	reset() {

		this.times.length = 0;

	}

}

/** 色差脉冲（P02）的上限：强度 0.6、时长 0.15 s（vfx-matrix §6.3 P02：受击脉冲 0.3–0.6，≤150 ms）。 */
export const CHROMA_MAX = 0.6;
export const CHROMA_MAX_SECONDS = 0.15;

/**
 * 色差脉冲（P02，D2）：受击那一下的一次性脉冲，强度从放行值线性降到 0。只有这一种用法（不做常驻色差）。
 * request(now, strength, seconds, { reducedMotion })：强度夹到 CHROMA_MAX、时长夹到 CHROMA_MAX_SECONDS；
 * 减动模式一律返回 0（色差会造成眩晕感）；在场的脉冲此刻还比新请求强时保留在场的那个。返回放行的强度。
 * value(now, allowed = true)：此刻的强度（按模拟时间算，同 seed 同曲线；now 早于起点或过了时长都是 0）；allowed 为假时一律 0。
 * cancel()：丢掉在场的脉冲（切到不让出的状态时调，切回来也不会接着播剩下的半截）。
 */
export class ChromaPulse {

	constructor( { maxStrength = CHROMA_MAX, maxSeconds = CHROMA_MAX_SECONDS } = {} ) {

		this.maxStrength = maxStrength;
		this.maxSeconds = maxSeconds;
		this.stats = { allowed: 0, denied: 0, clamped: 0, cancelled: 0 };
		this.reset();

	}

	reset() {

		this.t0 = 0;
		this.strength = 0;
		this.seconds = 0;

	}

	request( now, strength, seconds = 0.12, { reducedMotion = false } = {} ) {

		if ( ! ( strength > 0 ) || ! ( seconds > 0 ) ) return 0;
		if ( reducedMotion ) {

			this.stats.denied ++;
			return 0;

		}

		const k = Math.min( strength, this.maxStrength ), d = Math.min( seconds, this.maxSeconds );
		if ( k < strength || d < seconds ) this.stats.clamped ++;
		if ( this.value( now ) >= k ) return k; // 在场的更强：不打断
		this.t0 = now;
		this.strength = k;
		this.seconds = d;
		this.stats.allowed ++;
		return k;

	}

	value( now, allowed = true ) {

		if ( ! allowed || ! ( this.seconds > 0 ) ) return 0;
		const x = ( now - this.t0 ) / this.seconds;
		return x < 0 || x >= 1 ? 0 : this.strength * ( 1 - x );

	}

	cancel() {

		if ( this.seconds > 0 ) this.stats.cancelled ++;
		this.reset();

	}

}

/**
 * 色差脉冲此刻让不让出：low 档和减动模式都不出。申请时拦一次（requestChroma），读值时再拦一次（chromaValue）——
 * 脉冲播到一半才切到 low 档或打开减动的，当帧就要归零，不能等它自己播完（ART-D2 审查 P2）。
 */
export function chromaAllowed( { tier, reducedMotion } ) {

	return tier !== 'low' && ! reducedMotion;

}

// ---------------------------------------------------------------------------
// E2 按移动距离发射（p2-notes §4.3：quarks 的 emissionOverDistance 不在线段上插值，照样成串）
// ---------------------------------------------------------------------------

/** 小于这个位移（米）视为静止，不补发。 */
export const DIST_EPS = 1e-6;

/**
 * 按距离发射的补发计划（ENG-2b：Director 累积小数路程，不再每步至少 1 颗，p2-notes §8.6 第 3 条）：
 * carry = 上一颗出生后已经走过的路程（0 <= carry < spacing），d = 本步位移，spacing = 间距。
 * 返回 { fracs: 本步每颗出生点在本段上的位置（0..1，按先后）, carry: 走完本步后的余数 }：路程每攒够一个间距出生一颗，
 * 相邻两颗正好隔 spacing（跨步也一样）；不动（d <= DIST_EPS）不发、余数不变；spacing 非正时不发、余数归 0。
 */
export function distanceSpawnPlan( carry, d, spacing ) {

	if ( ! ( spacing > 0 ) ) return { fracs: [], carry: 0 };
	if ( ! ( d > DIST_EPS ) ) return { fracs: [], carry };
	const c = Math.min( Math.max( 0, carry ), spacing );
	const n = Math.floor( ( c + d ) / spacing + 1e-9 );
	const fracs = [];
	for ( let k = 1; k <= n; k ++ ) fracs.push( Math.min( 1, ( k * spacing - c ) / d ) );
	return { fracs, carry: Math.max( 0, c + d - n * spacing ) };

}

/** 旧口径（spacingMode: 'perStep'）：这一步要补发几颗 = ceil(d / spacing)，只要在动每步至少 1 颗；静止或 spacing 非正时 0。 */
export function distanceSpawnCount( d, spacing ) {

	if ( ! ( d > DIST_EPS ) || ! ( spacing > 0 ) ) return 0;
	return Math.ceil( d / spacing - 1e-9 );

}

/**
 * 补发计划：上一步位置 a、这一步位置 b（[x, y, z]）、间距 spacing、步长 h →
 * [{ p: [x, y, z], age }]，出生点 a + (b − a)·k/n（k = 1..n，最后一颗正好在 b），
 * age = (1 − k/n)·h（出生时刻按比例回拨：越早出生的越老）。相邻点间距 = d / n <= spacing。
 */
export function distanceSpawnPoints( a, b, spacing, h ) {

	const dx = b[ 0 ] - a[ 0 ], dy = b[ 1 ] - a[ 1 ], dz = b[ 2 ] - a[ 2 ];
	const n = distanceSpawnCount( Math.hypot( dx, dy, dz ), spacing );
	const out = [];
	for ( let k = 1; k <= n; k ++ ) {

		const f = k / n;
		out.push( { p: [ a[ 0 ] + dx * f, a[ 1 ] + dy * f, a[ 2 ] + dz * f ], age: ( 1 - f ) * h } );

	}

	return out;

}

// ---------------------------------------------------------------------------
// E6 不等距爆点表、子特效声明
// ---------------------------------------------------------------------------

/** 不等距爆点表 [[t, count], …]（t 秒、相对 start()，递增）。advance(dt) 返回这一步该放出的颗数之和。 */
export class BurstTable {

	constructor( table ) {

		if ( ! Array.isArray( table ) ) throw new Error( 'BurstTable 需要 [[t, count], …]' );
		for ( let i = 0; i < table.length; i ++ ) {

			const [ t, c ] = table[ i ];
			if ( ! ( c >= 0 ) ) throw new Error( `BurstTable 第 ${i} 项的 count 必须 >= 0` );
			if ( i > 0 && t < table[ i - 1 ][ 0 ] ) throw new Error( 'BurstTable 的 t 必须递增' );

		}

		this.table = table.map( ( [ t, c ] ) => [ t, c ] );
		this.t = 0;
		this.next = table.length; // 未 start 时不放
		this.running = false;

	}

	start() {

		this.t = 0;
		this.next = 0;
		this.running = true;

	}

	stop() {

		this.next = this.table.length;
		this.running = false;

	}

	get done() {

		return this.next >= this.table.length;

	}

	/** 先走 dt 秒，再放出所有 t <= 当前时刻的爆点（第一步就把 t = 0 的那发放出）。dt = 0（顿帧冻结）时只放已经到点的。 */
	advance( dt ) {

		if ( this.done ) return 0;
		this.t += Math.max( 0, dt );
		let n = 0;
		while ( this.next < this.table.length && this.table[ this.next ][ 0 ] <= this.t + 1e-9 ) {

			n += this.table[ this.next ][ 1 ];
			this.next ++;

		}

		if ( this.done ) this.running = false;
		return n;

	}

}

/**
 * 子特效 id：spawn 参数 children[name]（含 null）> 旧写法同名参数 params[name]（含 null）> 定义里的 children[name]。
 * 返回 null 表示这次不派生。
 */
export function resolveChild( defChildren, params, name ) {

	const c = params && params.children;
	if ( c && Object.prototype.hasOwnProperty.call( c, name ) ) return c[ name ] ?? null;
	if ( params && params[ name ] !== undefined ) return params[ name ] ?? null;
	return ( defChildren && defChildren[ name ] ) ?? null;

}

/** 没注册的子预设：[{ name, id }]。has(id) 判断是否已注册；params 给了时连 spawn 覆盖一起查。null 不算缺。 */
export function missingChildren( defChildren, has, params = null ) {

	const names = new Set( Object.keys( defChildren || {} ) );
	if ( params && params.children ) for ( const k of Object.keys( params.children ) ) names.add( k );
	const out = [];
	for ( const name of names ) {

		const id = resolveChild( defChildren, params, name );
		if ( id !== null && ! has( id ) ) out.push( { name, id } );

	}

	return out;

}

// ---------------------------------------------------------------------------
// E9 场景压暗（G6 L18、§4.3：0.3–0.55、渐入 >= 0.3 s；本引擎上限 0.35）
// ---------------------------------------------------------------------------

/** 压暗上限（G6 §8.1 D6「环境压暗 0.35」与 L18 下限之间取 0.35；暂定，首批特效后校准）。 */
export const DIM_MAX = 0.35;
/**
 * 渐入 / 渐出的最短时长（秒，自定）：压暗量按线性变化，100 ms 内最多变 DIM_MAX × 0.1 / DIM_MIN_RAMP_S = 0.0875，
 * 即使整屏全白（相对亮度 1），亮度变化也 < 0.10（WCAG 2.3.1 的跳变阈值），不会被算成闪光。比 G6 的「渐入 >= 0.3 s」更严。
 */
export const DIM_MIN_RAMP_S = 0.4;

/** 压暗守卫：requestDim 只能经它；多个请求同时在场时取最大值。value(t) 给出当前压暗量 0..DIM_MAX。 */
export class DimGuard {

	constructor( { max = DIM_MAX, minRamp = DIM_MIN_RAMP_S } = {} ) {

		this.max = max;
		this.minRamp = minRamp;
		this.reqs = [];
		this.stats = { allowed: 0, clamped: 0 };

	}

	/** 返回放行的压暗量（夹到 max；0 = 没放行）。attack / release 不足 minRamp 时拉长到 minRamp；hold = Infinity 表示常驻，由 release 结束。 */
	request( t, amount, { attack = this.minRamp, hold = 0, release = this.minRamp } = {} ) {

		if ( ! ( amount > 0 ) ) return 0;
		let a = amount;
		if ( a > this.max ) {

			a = this.max;
			this.stats.clamped ++;

		}

		const r = { t0: t, amount: a, attack: Math.max( attack, this.minRamp ), hold: Math.max( 0, hold ), release: Math.max( release, this.minRamp ) };
		this.reqs.push( r );
		this.stats.allowed ++;
		return a;

	}

	_one( r, t ) {

		const x = t - r.t0;
		if ( x <= 0 ) return 0;
		if ( x < r.attack ) return r.amount * ( x / r.attack );
		const y = x - r.attack;
		if ( y <= r.hold ) return r.amount;
		const z = y - r.hold;
		return z >= r.release ? 0 : r.amount * ( 1 - z / r.release );

	}

	value( t ) {

		let v = 0;
		for ( let i = this.reqs.length - 1; i >= 0; i -- ) {

			const r = this.reqs[ i ];
			if ( t - r.t0 > r.attack + r.hold + r.release ) {

				this.reqs.splice( i, 1 );
				continue;

			}

			const k = this._one( r, t );
			if ( k > v ) v = k;

		}

		return v;

	}

	reset() {

		this.reqs.length = 0;

	}

}

/**
 * 压暗显示值的限速器（P2C-ENG-1 第四轮）：全局只有一份，由 Director 持有，各管线渲染时只读 Director 的显示值。
 * 目标随便改（夹到 0..max），显示值只在 step(now, base, maxDtS) 里按时钟逼近目标，每秒最多变 max / minRamp（100 ms 最多 0.0875）。
 * now 是毫秒；base 是时钟来源（Director 用它自己的单调时间线 'director'），第一帧、时钟倒退、换来源的那一帧都不走时间。
 * advanceBy(dtS)：步进 / 取证时按固定步推进（不经时间线，第一步也算时间）。
 * maxDtS：单次最多按多少秒算（实时游玩时 Director 传 DIM_FRAME_DT_MAX_S，切后台回来那一帧也不会一下变满）。
 * snap(v)：直接把显示值和目标设成 v —— 只给 Director.resetDim({ immediate: true }) 在步进 / 取证模式下用。
 * issueReader(key, onRead)：发一个读值函数给管线（post.js 的 _bindDim 只认这里发的，登记在本模块私有的 WeakSet 里，任意回调会被拒）。
 *   key 是 claimDimIssuer() 领到的签发钥匙：整个模块只发一把，director.js 加载时领走（ENG-1 第五轮 1：自己 new 一个 DimRamp、
 *   snap 到 0.35 再签发读值函数，就能绕过限速瞬改暗度）。没有钥匙的 DimRamp 改了也到不了管线。
 */
const DIM_READERS = new WeakSet();
const DIM_ISSUER = Symbol( 'VFX.dimIssuer' );
let dimIssuerClaimed = false;

/**
 * 领压暗读值函数的签发钥匙。只能领一次：director.js 模块加载时领走，之后谁再领都抛错（第二个 Director 共用同一把，
 * 别的代码先领走时 director.js 加载失败 —— 响亮地失败，不会悄悄让任意 DimRamp 签发）。
 */
export function claimDimIssuer() {

	if ( dimIssuerClaimed ) throw new Error( 'claimDimIssuer：签发钥匙只能领一次（director.js 加载时已领走）；压暗读值函数只由 Director 签发' );
	dimIssuerClaimed = true;
	return DIM_ISSUER;

}

/** 是不是 DimRamp.issueReader 发的读值函数（post.js 绑定前校验）。 */
export function isDimReader( fn ) {

	return typeof fn === 'function' && DIM_READERS.has( fn );

}

export class DimRamp {

	constructor( { max = DIM_MAX, minRamp = DIM_MIN_RAMP_S } = {} ) {

		this.max = max;
		this.minRamp = minRamp;
		this.value = 0;
		this.target = 0;
		this._prev = null;
		this._base = null;

	}

	setTarget( v ) {

		this.target = this._clamp( v );

	}

	snap( v ) {

		this.value = this.target = this._clamp( v );

	}

	issueReader( key, onRead = null ) {

		if ( key !== DIM_ISSUER ) throw new TypeError( 'DimRamp.issueReader 只给 Director 用（要 claimDimIssuer 领到的钥匙）；管线的压暗读值函数由 Director 签发' );
		const fn = () => {

			if ( onRead ) onRead();
			return this.value;

		};
		DIM_READERS.add( fn );
		return fn;

	}

	/** 按给定秒数推进（步进 / 取证时每个固定步调一次）：和 step 的时间线无关，第一步也算时间。 */
	advanceBy( dtS ) {

		const k = this.max * Math.max( 0, dtS ) / this.minRamp;
		this.value = this._clamp( this.value + Math.min( k, Math.max( - k, this.target - this.value ) ) );
		return this.value;

	}

	step( now, base = 'wall', maxDtS = Infinity ) {

		const dt = this._prev === null || base !== this._base ? 0 : Math.min( maxDtS, Math.max( 0, now - this._prev ) / 1000 );
		this._prev = now;
		this._base = base;
		const k = this.max * dt / this.minRamp;
		this.value = this._clamp( this.value + Math.min( k, Math.max( - k, this.target - this.value ) ) );
		return this.value;

	}

	_clamp( v ) {

		return Math.min( this.max, Math.max( 0, Number( v ) || 0 ) );

	}

}

// ---------------------------------------------------------------------------
// 主视图画到画布的识别（setMainTarget( MAIN_CANVAS )）

const CANVAS_MARKS = new WeakMap();

function addMark( renderer, k ) {

	const n = ( CANVAS_MARKS.get( renderer ) || 0 ) + k;
	if ( n > 0 ) CANVAS_MARKS.set( renderer, n );
	else CANVAS_MARKS.delete( renderer );

}

/**
 * 宿主钩子：fn() 里画到画布的那一次 renderer.render 是「主视图画到画布」（直绘画布的场景 pass 在渲染入口包一层）。返回 fn 的返回值。
 * 标记只覆盖那一次 render 本身（ENG-1 第五轮新发现 P1：原来覆盖整个回调，同相机先画 / 嵌套画离屏目标时也会被当成画布、误拷深度）：
 *   - fn 期间临时接管 renderer.render：调用时用户目标（getRenderTarget()）是 null 的最外层那次 render 才标；
 *   - 那次 render 里嵌套的 render（反射、拾取等离屏目标）期间撤掉标记，返回后再标回；
 *   - fn 返回或抛错后还原 renderer.render（原来在原型上的不留自有属性）。可嵌套。
 * renderAsync 或绕过 renderer.render 的绘制不经过这里，Director 按 three 内部字段兜底判断（isCanvasTarget）。
 */
export function markCanvasRender( renderer, fn ) {

	const hadOwn = Object.prototype.hasOwnProperty.call( renderer, 'render' );
	const prev = renderer.render;
	let depth = 0, held = 0;
	renderer.render = function ( ...args ) {

		const toCanvas = depth === 0 && ( typeof this.getRenderTarget !== 'function' || this.getRenderTarget() === null );
		const nested = depth > 0 && held > 0;
		if ( toCanvas ) {

			addMark( this, 1 );
			held ++;

		}

		if ( nested ) addMark( this, - held ); // 主画布这次 render 里嵌套的离屏 render：期间不算画布
		depth ++;
		try {

			return prev.apply( this, args );

		} finally {

			depth --;
			if ( nested ) addMark( this, held );
			if ( toCanvas ) {

				held --;
				addMark( this, - 1 );

			}

		}

	};

	try {

		return fn();

	} finally {

		if ( hadOwn ) renderer.render = prev;
		else delete renderer.render;
		if ( held > 0 ) addMark( renderer, - held );

	}

}

export function canvasMarked( renderer ) {

	return CANVAS_MARKS.has( renderer );

}

/**
 * 当前渲染（目标 rt）是不是画到画布。首选宿主钩子（markCanvasRender）；没标时兜底读 three r187 的内部字段：
 * 画到画布时先画进内部帧缓冲目标（Renderer._getFrameBufferTarget，按画布目标存在 _frameBufferTargets 里），不需要时直接画（rt 为 null 或输出目标）。
 * 出处：three.webgpu.js r187。升级 three 时复查这几个字段（_frameBufferTargets / _canvasTarget / _outputRenderTarget）；字段对不上时兜底返回 false（不拷深度，不报错），宿主钩子不受影响。
 */
export function isCanvasTarget( renderer, rt ) {

	if ( canvasMarked( renderer ) ) return true;
	if ( ! rt ) return true;
	const out = renderer._outputRenderTarget || null;
	if ( out && rt === out ) return true;
	const fbs = renderer._frameBufferTargets, key = out || renderer._canvasTarget;
	return !! ( fbs && typeof fbs.get === 'function' && key && fbs.get( key ) === rt );

}

/**
 * 时间线（document.timeline）停住多久之后，同一个时间线值也算新的一帧（毫秒）：后台标签页里时间线不走，
 * 宿主若用定时器继续渲染，不能让压暗卡住不动（ENG-1 第五轮 4）。一个呈现帧里 JS 跑不到 100 ms。暂定。
 */
export const DIM_STALE_FRAME_MS = 100;

/**
 * 「每个呈现帧只推进一次」的帧键门（压暗限速用，ENG-2b 第 3 条）。enter(key, src, nowMs) 返回这次要不要推进：
 *   - src 'host'：宿主传入的帧号（Director.setFrameKey）—— 同号就是同一帧，不过期；
 *   - src 'timeline'：document.timeline.currentTime —— 同值且离上次推进不到 DIM_STALE_FRAME_MS 才算同一帧；
 *   - src 'clock'：opts.clock 的读数 —— 同值算同一帧；
 *   - key 为 null / undefined（离屏 Worker 里没有时间线、宿主也没传）：不去重，每次都推进（读值之间按墙钟差推进，同一帧里两次读的值可能差一点）。
 * 来源换了算新帧。reset() 清空（Director 换时钟来源时调）。
 */
export class FrameGate {

	constructor() {

		this.reset();

	}

	reset() {

		this.key = undefined;
		this.src = null;
		this.at = - Infinity;

	}

	enter( key, src, nowMs ) {

		if ( key === null || key === undefined ) {

			this.reset();
			return true;

		}

		if ( key === this.key && src === this.src && ! ( src === 'timeline' && nowMs - this.at >= DIM_STALE_FRAME_MS ) ) return false;
		this.key = key;
		this.src = src;
		this.at = nowMs;
		return true;

	}

}

/** 从 obj 往上到 top（含）每一级都可见（ENG-2b 第 14 条：足迹、overdraw 诊断、渲染单元用同一个判据）。 */
export function visibleUpTo( obj, top ) {

	for ( let o = obj; o; o = o.parent ) {

		if ( ! o.visible ) return false;
		if ( o === top ) return true;

	}

	return true;

}

// ---------------------------------------------------------------------------
// 场景环境光估计（ENG-2b 第 9 条：原来在 C01 配方里自己扫场景、自己缓存）
// ---------------------------------------------------------------------------

/** AmbientEstimate 的兜底重扫间隔（Director 的步数）：15 步 = 0.25 s（灯加在场景根以外的深层节点上时靠它跟上）。 */
export const AMBIENT_TTL_STEPS = 15;

const AMBIENT_KINDS = ( o ) => o.isAmbientLight || o.isHemisphereLight || o.isDirectionalLight;

/**
 * 场景的环境受光估计（给不发光的尘、烟用）：把场景里看得见的环境光、半球光、平行光（乘 sun）按线性加起来，折成
 * lum（亮度，已除 π：朗伯面在这种光下的出射亮度 ÷ 反照率）和 cool（冷暖：0 暖 → 1 冷）。点光、聚光是局部的，不算。
 * 一盏灯都没有（全是不受光材质的场景）时 lum = null，调用方回退。纯函数：只读对象的 visible / children / isXxxLight / color / intensity。
 */
export function sceneAmbient( scene, sun = 0.5, out = { lum: null, cool: 0.5 } ) {

	let r = 0, g = 0, b = 0, n = 0;
	if ( scene ) scene.traverseVisible( ( o ) => {

		if ( ! o.isLight ) return;
		const c = o.color, i = o.intensity;
		if ( o.isAmbientLight ) {

			r += c.r * i; g += c.g * i; b += c.b * i; n ++;

		} else if ( o.isHemisphereLight ) {

			const k = o.groundColor;
			r += ( c.r + k.r ) * 0.5 * i; g += ( c.g + k.g ) * 0.5 * i; b += ( c.b + k.b ) * 0.5 * i; n ++;

		} else if ( o.isDirectionalLight ) {

			r += c.r * i * sun; g += c.g * i * sun; b += c.b * i * sun; n ++;

		}

	} );
	out.lum = n ? ( 0.2126 * r + 0.7152 * g + 0.0722 * b ) / Math.PI : null;
	out.cool = n ? Math.min( 1, Math.max( 0, 0.5 + ( b - r ) / ( 2 * Math.max( r, b, 1e-4 ) ) ) ) : 0.5;
	return out;

}

function lightState( o, scene ) {

	let vis = true, attached = false;
	for ( let p = o; p; p = p.parent ) {

		if ( ! p.visible ) vis = false;
		if ( p === scene ) {

			attached = true;
			break;

		}

	}

	const c = o.color, k = o.groundColor;
	return [ attached && vis, c, c ? c.r : 0, c ? c.g : 0, c ? c.b : 0, o.intensity, k, k ? k.r : 0, k ? k.g : 0, k ? k.b : 0 ];

}

/**
 * 按场景缓存的环境光估计（Director.ambientLight 用）。get(scene, sun, step) 返回 { lum, cool }（缓存对象本身，只读）。
 * 立刻失效、重扫的情形：灯的颜色 / 强度 / 地面色改了、灯被删 / 藏 / 重新显示（扫描时记下全部这三类灯，每次 get 逐盏核对，O(灯数)）；
 * 场景根上加进来的子树里有这三类灯（childadded 事件）；sun 变了；步数倒退；invalidate()（Director.reset 调）。
 * 灯加在深层子节点上、场景根收不到事件时，最迟 AMBIENT_TTL_STEPS 步后的兜底重扫跟上；宿主也可以直接 invalidate。
 */
export class AmbientEstimate {

	constructor( { ttlSteps = AMBIENT_TTL_STEPS } = {} ) {

		this.ttl = ttlSteps;
		this.value = { lum: null, cool: 0.5 };
		this.scene = null;
		this.lights = [];
		this.step = - Infinity;
		this.sun = NaN;
		this.dirty = true;
		this._onAdd = ( e ) => {

			let hit = false;
			const c = e && e.child;
			if ( c && typeof c.traverse === 'function' ) c.traverse( ( o ) => {

				if ( o.isLight && AMBIENT_KINDS( o ) ) hit = true;

			} );
			else if ( c && c.isLight && AMBIENT_KINDS( c ) ) hit = true;
			if ( hit ) this.dirty = true;

		};

	}

	invalidate() {

		this.dirty = true;

	}

	_watch( scene ) {

		if ( this.scene === scene ) return;
		this.dispose();
		this.scene = scene;
		if ( scene && typeof scene.addEventListener === 'function' ) scene.addEventListener( 'childadded', this._onAdd );
		this.dirty = true;

	}

	_lightsUnchanged() {

		for ( const e of this.lights ) {

			const now = lightState( e[ 0 ], this.scene );
			const was = e[ 1 ];
			for ( let i = 0; i < was.length; i ++ ) if ( now[ i ] !== was[ i ] ) return false;

		}

		return true;

	}

	get( scene, sun = 0.5, step = 0 ) {

		this._watch( scene );
		if ( this.dirty || sun !== this.sun || step < this.step || step - this.step >= this.ttl || ! this._lightsUnchanged() ) {

			this.lights.length = 0;
			if ( scene && typeof scene.traverse === 'function' ) scene.traverse( ( o ) => {

				if ( o.isLight && AMBIENT_KINDS( o ) ) this.lights.push( [ o, lightState( o, scene ) ] );

			} );
			sceneAmbient( scene, sun, this.value );
			this.step = step;
			this.sun = sun;
			this.dirty = false;

		}

		return this.value;

	}

	dispose() {

		if ( this.scene && typeof this.scene.removeEventListener === 'function' ) this.scene.removeEventListener( 'childadded', this._onAdd );
		this.scene = null;
		this.lights.length = 0;
		this.dirty = true;

	}

}

/** 实时游玩时压暗单次最多按 0.1 s 算（出处：每 100 ms <= 0.0875 的护眼口径推出 —— 相邻两帧之间也不超过一个 100 ms 的量；暂定）。 */
export const DIM_FRAME_DT_MAX_S = 0.1;

// ---------------------------------------------------------------------------
// E11 沿路径依次出生
// ---------------------------------------------------------------------------

/**
 * count 颗在 duration 秒内依次出生：第 i 颗在 duration × i / count 时出生（第 0 颗在 0 时刻）。
 * 返回时间段 [t0, t1) 里出生的序号区间 [from, to)。duration <= 0 时第一段（t0 <= 0 < t1）一次全出。
 */
export function sweepDue( count, duration, t0, t1 ) {

	if ( ! ( duration > 0 ) ) return t0 <= 0 && t1 > t0 ? [ 0, count ] : [ count, count ];
	const at = ( t ) => Math.min( count, Math.max( 0, Math.ceil( count * Math.min( 1, t / duration ) - 1e-9 ) ) );
	return [ at( t0 ), at( t1 ) ];

}

/** 折线上按弧长取点：points = [[x, y, z], …]，u 0..1（越界钳住）。 */
export function polylineAt( points, u, out = [ 0, 0, 0 ] ) {

	const n = points.length;
	if ( n === 1 || u <= 0 ) {

		out[ 0 ] = points[ 0 ][ 0 ]; out[ 1 ] = points[ 0 ][ 1 ]; out[ 2 ] = points[ 0 ][ 2 ];
		return out;

	}

	let total = 0;
	const seg = [];
	for ( let i = 1; i < n; i ++ ) {

		const a = points[ i - 1 ], b = points[ i ];
		const l = Math.hypot( b[ 0 ] - a[ 0 ], b[ 1 ] - a[ 1 ], b[ 2 ] - a[ 2 ] );
		seg.push( l );
		total += l;

	}

	let s = Math.min( 1, u ) * total;
	for ( let i = 1; i < n; i ++ ) {

		const l = seg[ i - 1 ];
		if ( s <= l || i === n - 1 ) {

			const a = points[ i - 1 ], b = points[ i ];
			const k = l > 0 ? Math.min( 1, s / l ) : 1;
			out[ 0 ] = a[ 0 ] + ( b[ 0 ] - a[ 0 ] ) * k;
			out[ 1 ] = a[ 1 ] + ( b[ 1 ] - a[ 1 ] ) * k;
			out[ 2 ] = a[ 2 ] + ( b[ 2 ] - a[ 2 ] ) * k;
			return out;

		}

		s -= l;

	}

	return out;

}

// ---------------------------------------------------------------------------
// E12 光池灯位代号（审查 P2：抢灯后原主 releaseLight 会关掉新主的灯）
// ---------------------------------------------------------------------------

/** 灯位记账（不碰 three）：acquire 返回 { index, gen }；release / owns 只认代号相符的持有者。 */
export class LightSlots {

	constructor( count ) {

		this.slots = [];
		for ( let i = 0; i < count; i ++ ) this.slots.push( { busy: false, age: 0, gen: 0 } );

	}

	/** 先用空闲的；全忙时抢最老的（age 最大）。没有灯位返回 null。 */
	acquire() {

		let pick = - 1;
		for ( let i = 0; i < this.slots.length; i ++ ) if ( ! this.slots[ i ].busy ) {

			pick = i;
			break;

		}

		if ( pick < 0 ) for ( let i = 0; i < this.slots.length; i ++ ) if ( pick < 0 || this.slots[ i ].age > this.slots[ pick ].age ) pick = i;
		if ( pick < 0 ) return null;
		const s = this.slots[ pick ];
		s.busy = true;
		s.age = 0;
		s.gen ++;
		return { index: pick, gen: s.gen };

	}

	owns( token ) {

		if ( ! token ) return false;
		const s = this.slots[ token.index ];
		return !! s && s.busy && s.gen === token.gen;

	}

	/** 代号相符才释放，返回是否释放了。 */
	release( token ) {

		if ( ! this.owns( token ) ) return false;
		this.slots[ token.index ].busy = false;
		return true;

	}

	tick( h ) {

		for ( const s of this.slots ) if ( s.busy ) s.age += h;

	}

	resetAll() {

		for ( const s of this.slots ) {

			s.busy = false;
			s.age = 0;
			s.gen ++;

		}

	}

}

// ---------------------------------------------------------------------------
// draw call 足迹（p2-notes §8.9 第 11 条）：按档位与可见性数「这一步真会画的」
// ---------------------------------------------------------------------------

/**
 * 一个实例的 draw call 足迹。inst 描述（Director.footprint 从真实例填）：
 *   { active, meshes: [{ visible, drawn? }], systems: [{ batch, visible, particles }] }
 *   - active：实例在场（回池的实例整组隐藏，什么都不画）
 *   - meshes[i].visible：网格自己可见（配方按档位、阶段开关，例如 low 档关掉的网格）；drawn 缺省 true（几何体一个图元都不画时 false）
 *   - systems[i].batch：所在 quarks 批的序号（undefined = 没进批）；visible：发射器可见；particles：在场粒子数
 * 返回 { meshes, batches, drawCallsMax（结构上限 = 网格数 + 批数）, liveMeshes, liveBatches, drawCalls（= 可见网格 + 有在场粒子的批）, batchIds }。
 * 一个 quarks 批一帧只画一次：同一实例几个系统在同一个批里只算一次；几个实例共用一个批时用 mergeFootprints 去重。
 */
export function drawCallFootprint( inst ) {

	const all = new Set(), live = new Set();
	let liveMeshes = 0;
	for ( const s of inst.systems ) {

		if ( s.batch === undefined || s.batch === null ) continue;
		all.add( s.batch );
		if ( inst.active && s.visible && s.particles > 0 ) live.add( s.batch );

	}

	if ( inst.active ) for ( const m of inst.meshes ) if ( m.visible && m.drawn !== false ) liveMeshes ++;
	const batchIds = [ ...live ].sort( ( a, b ) => a - b );
	return {
		meshes: inst.meshes.length, batches: all.size, drawCallsMax: inst.meshes.length + all.size,
		liveMeshes, liveBatches: live.size, drawCalls: liveMeshes + live.size, batchIds
	};

}

/** 几个实例的足迹合起来：网格相加、批按序号去重（整帧里同一个批只画一次）。 */
export function mergeFootprints( list ) {

	const ids = new Set();
	let liveMeshes = 0;
	for ( const f of list ) {

		liveMeshes += f.liveMeshes;
		for ( const b of f.batchIds ) ids.add( b );

	}

	const batchIds = [ ...ids ].sort( ( a, b ) => a - b );
	return { liveMeshes, liveBatches: batchIds.length, drawCalls: liveMeshes + batchIds.length, batchIds };

}

/**
 * 每个预设（或一组预设）在一段播放里的读数：draw call 峰值（及当时的档位、时刻）、出场次数、寿命（spawn 到正常回收）。
 * Director 每个固定步调 frame()，spawn / 回收时调 spawn() / end()；reset(seed) 时清空。预算 JSON 的 draw_calls / duration_ms 用它。
 */
export class EffectLog {

	constructor() {

		this.map = new Map();

	}

	_get( key ) {

		let r = this.map.get( key );
		if ( ! r ) {

			r = { drawCalls: 0, drawCallsAt: null, tier: null, spawns: 0, ends: 0, maxLifeS: 0, lastLifeS: 0 };
			this.map.set( key, r );

		}

		return r;

	}

	frame( key, fp, tier, t ) {

		const r = this._get( key );
		if ( fp.drawCalls > r.drawCalls ) {

			r.drawCalls = fp.drawCalls;
			r.drawCallsAt = t;
			r.tier = tier;

		}

	}

	spawn( key /* , t */ ) {

		this._get( key ).spawns ++;

	}

	end( key, lifeS ) {

		const r = this._get( key );
		r.ends ++;
		r.lastLifeS = lifeS;
		if ( lifeS > r.maxLifeS ) r.maxLifeS = lifeS;

	}

	get( key ) {

		const r = this.map.get( key );
		return r ? Object.assign( {}, r ) : null;

	}

	reset() {

		this.map.clear();

	}

}

/**
 * WebGL2：把 READ_FRAMEBUFFER 对回 three 状态缓存里当前在画的那张帧缓冲（ENG-3-FIX 第 4 条，软粒子深度拷贝之前调）。
 * three r187 的异步读回（readRenderTargetPixelsAsync → copyTextureToBuffer）把 READ 绑到临时帧缓冲并跨 await 留着；它的状态缓存把
 * bindFramebuffer(FRAMEBUFFER) 只记成 DRAW，渲染到缓存里「已绑定」的目标时不重绑，深度拷贝（copyFramebufferToTexture 整张拷贝的
 * blitFramebuffer 从 READ 读）就会读到没有深度附件的临时帧缓冲。正常情况下 READ 本来就等于当前目标，这里什么也不做。
 * 返回是否重绑了；不是 WebGL 后端（WebGPU、没有后端）时返回 false。
 */
export function syncReadFramebuffer( backend ) {

	if ( ! backend || backend.isWebGLBackend !== true || ! backend.gl || ! backend.state ) return false;
	const gl = backend.gl, st = backend.state.currentBoundFramebuffers;
	const fb = st[ gl.FRAMEBUFFER ] ?? null;
	if ( ( st[ gl.READ_FRAMEBUFFER ] ?? null ) === fb ) return false;
	gl.bindFramebuffer( gl.READ_FRAMEBUFFER, fb );
	st[ gl.READ_FRAMEBUFFER ] = fb;
	return true;

}
