// governor.js —— 运行时调速器：按帧耗时自动升降画质档（low / med / high）
//
// 规则（source-notes/skill-content-plan.md §2.3 runtime-governor、§3.3）：
//   - 帧预算 1/58 s，帧耗时做 EMA，系数 0.12（rollshade quality:'auto'）
//   - 降档：EMA 持续 1 s 高于 1.2 倍预算；或最近 2 s 里超过 4% 的帧掉 vsync（帧耗时 > 1.5 个 vsync，ultra-elements）
//   - 升档：EMA 持续 3 s 低于 1.05 倍预算
//   - 忽略单个长帧（> 250 ms，多半是编译、切页签），既不进 EMA 也不进计时
//   - 滞回：1.05–1.2 倍之间两个计时都清零；每次切换后冷却 2 s，冷却期间不切换（自定，防止来回抖）
// 降档时具体关什么由调用方按 degrade-ladder 决定，本模块只给档位和原因。
//
// 纯 JS，不依赖 three（tests/engine/governor.test.mjs）。

export const TIERS = [ 'low', 'med', 'high' ];

export const GOVERNOR_DEFAULTS = {
	budgetMs: 1000 / 58,
	emaAlpha: 0.12,
	downRatio: 1.2,
	downHoldS: 1,
	upRatio: 1.05,
	upHoldS: 3,
	vsyncMs: 1000 / 60,
	vsyncMissFactor: 1.5,
	vsyncWindowS: 2,
	vsyncMissRatio: 0.04,
	vsyncMinWindowS: 0.5, // 窗口里攒够 0.5 s 的帧才按掉帧比例判（自定，防止开头一两帧就降档）
	ignoreMs: 250,
	cooldownS: 2
};

export class TierGovernor {

	constructor( { tier = 'high', ...options } = {} ) {

		this.o = Object.assign( {}, GOVERNOR_DEFAULTS, options );
		// 掉帧窗口：环形缓冲，容量按 vsyncWindowS / 最短帧估算，不在每帧分配
		this._cap = 1024;
		this._ms = new Float64Array( this._cap );
		this._miss = new Uint8Array( this._cap );
		this.reset( tier );

	}

	reset( tier = this.tier ) {

		if ( ! TIERS.includes( tier ) ) throw new RangeError( 'tier 必须是 low / med / high：' + tier );
		this.tier = tier;
		this.ema = null;
		this.lastChange = null;
		this._over = 0;
		this._under = 0;
		this._cool = 0;
		this._clearWindow();
		return this;

	}

	_clearWindow() {

		this._head = 0;
		this._count = 0;
		this._winMs = 0;
		this._winMiss = 0;

	}

	_push( ms, miss ) {

		if ( this._count === this._cap ) this._shift();
		const i = ( this._head + this._count ) % this._cap;
		this._ms[ i ] = ms;
		this._miss[ i ] = miss ? 1 : 0;
		this._count ++;
		this._winMs += ms;
		this._winMiss += miss ? 1 : 0;
		const limit = this.o.vsyncWindowS * 1000;
		while ( this._count > 1 && this._winMs - this._ms[ this._head ] >= limit ) this._shift();

	}

	_shift() {

		this._winMs -= this._ms[ this._head ];
		this._winMiss -= this._miss[ this._head ];
		this._head = ( this._head + 1 ) % this._cap;
		this._count --;

	}

	/**
	 * 喂一帧的耗时（毫秒）。发生切换时返回 { from, to, reason }，否则返回 null。
	 */
	sample( frameMs ) {

		const o = this.o;
		if ( ! ( frameMs > 0 ) || frameMs > o.ignoreMs ) return null;
		const s = frameMs / 1000;
		this.ema = this.ema === null ? frameMs : this.ema + o.emaAlpha * ( frameMs - this.ema );
		this._push( frameMs, frameMs > o.vsyncMs * o.vsyncMissFactor );

		if ( this._cool > 0 ) {

			this._cool -= s;
			this._over = 0;
			this._under = 0;
			return null;

		}

		this._over = this.ema > o.budgetMs * o.downRatio ? this._over + s : 0;
		this._under = this.ema < o.budgetMs * o.upRatio ? this._under + s : 0;
		const missRatio = this._count ? this._winMiss / this._count : 0;

		let dir = 0, reason = '';
		if ( this._over >= o.downHoldS ) {

			dir = - 1;
			reason = `帧耗时 EMA ${this.ema.toFixed( 1 )} ms 持续 ${o.downHoldS} s 高于预算 ${o.budgetMs.toFixed( 1 )} ms × ${o.downRatio}`;

		} else if ( this._winMs >= o.vsyncMinWindowS * 1000 && missRatio > o.vsyncMissRatio ) {

			dir = - 1;
			reason = `最近 ${o.vsyncWindowS} s 掉 vsync 的帧占 ${( missRatio * 100 ).toFixed( 1 )}%（> ${o.vsyncMissRatio * 100}%）`;

		} else if ( this._under >= o.upHoldS ) {

			dir = 1;
			reason = `帧耗时 EMA ${this.ema.toFixed( 1 )} ms 持续 ${o.upHoldS} s 低于预算 × ${o.upRatio}`;

		}

		if ( dir === 0 ) return null;
		const idx = TIERS.indexOf( this.tier ) + dir;
		if ( idx < 0 || idx >= TIERS.length ) {

			// 已在最低 / 最高档：清掉计时，不重复报
			this._over = 0;
			this._under = 0;
			if ( dir < 0 ) this._clearWindow();
			return null;

		}

		const change = { from: this.tier, to: TIERS[ idx ], reason };
		this.tier = change.to;
		this.lastChange = change;
		this._cool = o.cooldownS;
		this._over = 0;
		this._under = 0;
		this._clearWindow();
		return change;

	}

}
