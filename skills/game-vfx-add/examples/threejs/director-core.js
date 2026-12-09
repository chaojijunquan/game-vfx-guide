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

	* active() {

		yield * this._active;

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
