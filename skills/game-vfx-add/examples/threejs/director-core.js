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

// ---------------------------------------------------------------------------
// E2 按移动距离发射（p2-notes §4.3：quarks 的 emissionOverDistance 不在线段上插值，照样成串）
// ---------------------------------------------------------------------------

/** 小于这个位移（米）视为静止，不补发。 */
export const DIST_EPS = 1e-6;

/** 这一步要补发几颗：ceil(d / spacing)；静止或 spacing 非正时 0。 */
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
 * issueReader(onRead)：发一个读值函数给管线（post.js 的 _bindDim 只认这里发的，登记在本模块私有的 WeakSet 里，任意回调会被拒）。
 */
const DIM_READERS = new WeakSet();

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

	issueReader( onRead = null ) {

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

/**
 * 宿主钩子：fn() 里的渲染是「主视图画到画布」（直绘画布的场景 pass 在渲染入口包一层）。可嵌套，抛错也会撤掉标记。返回 fn 的返回值。
 * Director 判断 MAIN_CANVAS 时先看这个标记（首选），没标时才读 three 的内部字段兜底。
 */
export function markCanvasRender( renderer, fn ) {

	CANVAS_MARKS.set( renderer, ( CANVAS_MARKS.get( renderer ) || 0 ) + 1 );
	try {

		return fn();

	} finally {

		const n = CANVAS_MARKS.get( renderer ) - 1;
		if ( n > 0 ) CANVAS_MARKS.set( renderer, n );
		else CANVAS_MARKS.delete( renderer );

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
