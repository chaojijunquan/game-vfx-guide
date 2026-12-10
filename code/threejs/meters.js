// meters.js —— 屏占比、闪光与 overdraw 层数的读数
//
// 两部分：
//   1. 判定逻辑（纯 JS，只吃数组，不碰 GPU，tests/engine/meters.test.mjs 覆盖）：
//      高亮判据、帧统计、逐块滞回闪光计数（WCAG 2.3.1）、全屏同步亮跳 / 弱提亮。
//   2. GPU 读回（VfxMeter 类）：把最终画面（经色调映射与 sRGB 编码）和特效遮罩画进 256×144 的 RGBA8 目标，
//      readRenderTargetPixelsAsync 读回，统一翻成「第 0 行在顶部」后交给第 1 部分。
//      three 的模块在 init() 里按需动态 import，所以本文件在 Node 里也能加载（只测第 1 部分）。
//   3. overdraw 统计（overdrawStats，纯 JS，tests/engine/overdraw.test.mjs 覆盖）：读回的层数图 → 覆盖率、fragments / covered、
//      最大值与覆盖区逐像素层数的 p95（§5.1 预算口径）。GPU 那一半（换输出、画特效、读回）在 overdraw.js。
//
// 口径：判据常量与 skills/game-vfx-eval/scripts/vfx_probe.py 逐个相等（tests/engine/constants.test.mjs 比对）；
// 实验室自有的常量放 LAB_CONSTANTS。设计依据 source-notes/skill-content-plan.md §3.4、§5.2、§5.3、§7 第 1 条。

/** 与 vfx_probe.py 的 RED_LINES / PROBE_DEFAULTS / FLASH_WINDOW_S 同名同值（改动时两边同步，测试会比对）。 */
export const PROBE_CONSTANTS = Object.freeze( {
	bright_luma: 200,
	bright_value_min: 240,
	bright_sat_value_min: 200,
	bright_sat_min: 0.65,
	flash_delta_rel_lum: 0.10,
	flash_dark_rel_lum_max: 0.80,
	field_ref_w: 1024,
	field_w: 341,
	field_h: 256,
	flash_area_min: 0.25,
	flash_simultaneity_s: 0.05,
	// 全屏同步亮跳沿用 probe 的 80% 与 100 ms 两个数（§5.2 建议口径：>= 80% 的块在 100 ms 内同时变亮）
	fullscreen_bright_ratio: 0.80,
	fullscreen_steep_window_s: 0.10,
	max_vfx_screen_coverage_pct: 10.0,
	max_flashes_per_sec: 3,
	FLASH_WINDOW_S: 1.0
} );

/** 实验室自有常量（probe 里没有对应项）。 */
export const LAB_CONSTANTS = Object.freeze( {
	pulse_min_delta: 0.03, // 全屏弱提亮的检测下限（§5.2「0.03 是检测下限，自定」）
	pulse_max_per_s: 3, // 「通天大仙」2026-12-08 拍板：整屏提亮每秒 <= 3 次
	block_cols: 64, // 闪光块网格 64×36（§3.4）；256×144 读回时每块 4×4 像素
	block_rows: 36,
	hud_warn_bright_pct: 8, // HUD 高亮屏占比 > 8% 变黄、> 10% 变红
	readback_w: 256,
	readback_h: 144,
	sample_hz: 15, // 平时 15 Hz 采样；?meter=full 每帧采样
	bloom_mask_lum: 0.05, // 辉光贡献的亮度超过它的像素也算特效像素（bloom 光晕在 vfxMask 之外，自定）
	alarm_hold_s: 2 // 警报在 HUD 上保持的时长（自定）
} );

const P = PROBE_CONSTANTS;
const EPS = 1e-9;

// sRGB 8 位 → 线性（IEC 61966-2-1），WCAG 相对亮度用 Rec.709 系数
const SRGB_TO_LINEAR = new Float64Array( 256 );
// Rec.601 整数亮度查表，与 vfx_probe.py / playtest video_probe.py 逐值一致
const R601 = new Int16Array( 256 ), G601 = new Int16Array( 256 ), B601 = new Int16Array( 256 );
for ( let i = 0; i < 256; i ++ ) {

	const c = i / 255;
	SRGB_TO_LINEAR[ i ] = c <= 0.04045 ? c / 12.92 : Math.pow( ( c + 0.055 ) / 1.055, 2.4 );
	R601[ i ] = pyRound( 0.299 * i );
	G601[ i ] = pyRound( 0.587 * i );
	B601[ i ] = pyRound( 0.114 * i );

}

// Python 的 round 是「银行家舍入」，查表要和它一致
function pyRound( x ) {

	const f = Math.floor( x ), d = x - f;
	if ( Math.abs( d - 0.5 ) < 1e-12 ) return f % 2 === 0 ? f : f + 1;
	return Math.round( x );

}

const SAT_NUM = pyRound( P.bright_sat_min * 20 ); // 0.65 → 13：(mx - mn) * 20 > mx * 13

/** WCAG 相对亮度（0..1）。 */
export function relLum8( r, g, b ) {

	return 0.2126 * SRGB_TO_LINEAR[ r ] + 0.7152 * SRGB_TO_LINEAR[ g ] + 0.0722 * SRGB_TO_LINEAR[ b ];

}

/** vfx_probe 的高亮判据：Rec.601 >= 200，或 max >= 240，或 max >= 200 且饱和度 > 0.65。 */
export function isBright( r, g, b ) {

	const y = Math.min( R601[ r ] + G601[ g ] + B601[ b ], 255 );
	const mx = Math.max( r, g, b ), mn = Math.min( r, g, b );
	return y >= P.bright_luma || mx >= P.bright_value_min || ( mx >= P.bright_sat_value_min && ( mx - mn ) * 20 > mx * SAT_NUM );

}

let scratchSum = new Float64Array( 64 * 36 ), scratchCnt = new Uint32Array( 64 * 36 );
let colIndex = new Uint16Array( 256 ), colIndexKey = '';

/**
 * 一帧读回的统计。px：RGBA8、第 0 行在顶部；alpha > 0 = 特效像素（vfxMask）。
 * 返回 { coveragePct, brightPct }（分母都是整屏像素），并把块平均相对亮度写进 outBlocks（cols×rows）。
 */
export function analyzeFrame( px, w, h, cols, rows, outBlocks ) {

	const nb = cols * rows;
	if ( scratchSum.length < nb ) {

		scratchSum = new Float64Array( nb );
		scratchCnt = new Uint32Array( nb );

	}

	scratchSum.fill( 0, 0, nb );
	scratchCnt.fill( 0, 0, nb );
	const key = w + 'x' + cols;
	if ( colIndexKey !== key ) {

		if ( colIndex.length < w ) colIndex = new Uint16Array( w );
		for ( let x = 0; x < w; x ++ ) colIndex[ x ] = Math.min( cols - 1, Math.floor( x * cols / w ) );
		colIndexKey = key;

	}

	let cov = 0, bright = 0;
	for ( let y = 0; y < h; y ++ ) {

		const rowBase = Math.min( rows - 1, Math.floor( y * rows / h ) ) * cols;
		let i = y * w * 4;
		for ( let x = 0; x < w; x ++, i += 4 ) {

			const r = px[ i ], g = px[ i + 1 ], b = px[ i + 2 ];
			const bi = rowBase + colIndex[ x ];
			scratchSum[ bi ] += 0.2126 * SRGB_TO_LINEAR[ r ] + 0.7152 * SRGB_TO_LINEAR[ g ] + 0.0722 * SRGB_TO_LINEAR[ b ];
			scratchCnt[ bi ] ++;
			if ( px[ i + 3 ] > 0 ) {

				cov ++;
				if ( isBright( r, g, b ) ) bright ++;

			}

		}

	}

	if ( outBlocks ) for ( let k = 0; k < nb; k ++ ) outBlocks[ k ] = scratchCnt[ k ] ? scratchSum[ k ] / scratchCnt[ k ] : 0;
	const n = w * h;
	return { coveragePct: cov / n * 100, brightPct: bright / n * 100 };

}

/**
 * 10° 视场窗口（单位：块）。面积 = 整屏面积 × 341×256 / 1024×768（与 probe 一样按面积等比、形状 4:3），
 * 门槛块数用 floor（§5.3 修法：只会比 WCAG 更严、不会更宽）。
 */
export function flashWindowBlocks( cols, rows ) {

	const frac = ( P.field_w * P.field_h ) / ( P.field_ref_w * P.field_ref_w * 3 / 4 );
	const area = cols * rows * frac;
	const ratio = P.field_w / P.field_h;
	const fw = Math.sqrt( area * ratio ), fh = Math.sqrt( area / ratio );
	return {
		fw, fh,
		ww: Math.max( 1, Math.min( cols, Math.round( fw ) ) ),
		wh: Math.max( 1, Math.min( rows, Math.round( fh ) ) ),
		need: Math.max( 1, Math.floor( P.flash_area_min * fw * fh ) )
	};

}

/**
 * 闪光计数器（WCAG 2.3.1 近似，逐块）：
 * 逐块「从上一个极值累计 + 滞回」确认跳变（反向变化 >= 0.10 且较暗一侧 < 0.80）→ 最近 50 ms 内同向且未反向的块计入面积
 * → 每个 10° 窗口位置各自判帧级跳变（>= 门槛块数）、各自计数，同向连续合并 → 一对相反跳变 = 1 次闪光，
 * 1 秒闭区间滑窗 → 取所有位置的最大值。和 vfx_probe.py 的 Analyzer._flash_step 同一套算法，时间用采样时刻（秒）。
 */
export class FlashMeter {

	constructor( { cols = LAB_CONSTANTS.block_cols, rows = LAB_CONSTANTS.block_rows } = {} ) {

		this.cols = cols;
		this.rows = rows;
		this.n = cols * rows;
		this.win = flashWindowBlocks( cols, rows );
		this.posW = cols - this.win.ww + 1;
		this.posH = rows - this.win.wh + 1;
		this.nPos = this.posW * this.posH;
		this.trend = new Int8Array( this.n );
		this.ext = new Float64Array( this.n );
		this.mn = new Float64Array( this.n );
		this.mx = new Float64Array( this.n );
		this.flipT = new Float64Array( this.n );
		this.integralUp = new Int32Array( ( rows + 1 ) * ( cols + 1 ) );
		this.integralDown = new Int32Array( ( rows + 1 ) * ( cols + 1 ) );
		this.posLastDir = new Int8Array( this.nPos );
		this.posTimes = new Map(); // 位置 → 跳变时刻数组（只给有跳变的位置建）
		this.reset();

	}

	reset() {

		this.inited = false;
		this.posLastDir.fill( 0 );
		this.posTimes.clear();
		this.peakFlashes = 0;
		this.peakT = null;
		this.lastFlashes = 0;

	}

	feed( t, y ) {

		const n = this.n;
		if ( ! this.inited ) {

			for ( let i = 0; i < n; i ++ ) {

				this.ext[ i ] = this.mn[ i ] = this.mx[ i ] = y[ i ];
				this.trend[ i ] = 0;
				this.flipT[ i ] = - 1e9;

			}

			this.inited = true;
			return { rise: 0, fall: 0, flashes1s: 0, transition: 0 };

		}

		const d = P.flash_delta_rel_lum, dark = P.flash_dark_rel_lum_max, sim = P.flash_simultaneity_s;
		const { cols, rows } = this, W = cols + 1;
		const iu = this.integralUp, id = this.integralDown;
		for ( let r = 0; r < rows; r ++ ) {

			let rowUp = 0, rowDown = 0;
			for ( let c = 0; c < cols; c ++ ) {

				const i = r * cols + c, v = y[ i ], tr = this.trend[ i ];
				if ( tr === 0 ) {

					if ( v < this.mn[ i ] ) this.mn[ i ] = v;
					if ( v > this.mx[ i ] ) this.mx[ i ] = v;

				} else if ( tr === 1 ) {

					if ( v > this.ext[ i ] ) this.ext[ i ] = v;

				} else if ( v < this.ext[ i ] ) this.ext[ i ] = v;

				const up = ( tr === 0 && v - this.mn[ i ] >= d - EPS && this.mn[ i ] < dark ) ||
					( tr === - 1 && v - this.ext[ i ] >= d - EPS && this.ext[ i ] < dark );
				const down = ! up && v < dark && ( ( tr === 0 && this.mx[ i ] - v >= d - EPS ) || ( tr === 1 && this.ext[ i ] - v >= d - EPS ) );
				if ( up || down ) {

					this.trend[ i ] = up ? 1 : - 1;
					this.ext[ i ] = v;
					this.flipT[ i ] = t;

				}

				const recent = t - this.flipT[ i ] < sim - EPS;
				if ( recent && this.trend[ i ] === 1 ) rowUp ++;
				else if ( recent && this.trend[ i ] === - 1 ) rowDown ++;
				iu[ ( r + 1 ) * W + c + 1 ] = iu[ r * W + c + 1 ] + rowUp;
				id[ ( r + 1 ) * W + c + 1 ] = id[ r * W + c + 1 ] + rowDown;

			}

		}

		const { ww, wh, need } = this.win;
		const denom = ww * wh;
		let maxRise = 0, maxFall = 0, newUp = 0, newDown = 0;
		for ( let py = 0; py < this.posH; py ++ ) for ( let px = 0; px < this.posW; px ++ ) {

			const a = py * W + px, b = py * W + px + ww, c2 = ( py + wh ) * W + px, e = ( py + wh ) * W + px + ww;
			const su = iu[ e ] - iu[ b ] - iu[ c2 ] + iu[ a ];
			const sd = id[ e ] - id[ b ] - id[ c2 ] + id[ a ];
			if ( su > maxRise ) maxRise = su;
			if ( sd > maxFall ) maxFall = sd;
			const dir = su >= need && su >= sd ? 1 : sd >= need ? - 1 : 0;
			const p = py * this.posW + px;
			if ( dir !== 0 && dir !== this.posLastDir[ p ] ) {

				this.posLastDir[ p ] = dir;
				let arr = this.posTimes.get( p );
				if ( ! arr ) this.posTimes.set( p, arr = [] );
				arr.push( t );
				if ( dir > 0 ) newUp ++; else newDown ++;

			}

		}

		let best = 0;
		for ( const [ p, arr ] of this.posTimes ) {

			let k = 0;
			while ( k < arr.length && t - arr[ k ] > P.FLASH_WINDOW_S + EPS ) k ++;
			if ( k ) arr.splice( 0, k );
			if ( ! arr.length ) {

				this.posTimes.delete( p );
				continue;

			}

			const f = arr.length >> 1;
			if ( f > best ) best = f;

		}

		this.lastFlashes = best;
		if ( best > this.peakFlashes ) {

			this.peakFlashes = best;
			this.peakT = t;

		}

		return { rise: maxRise / denom, fall: maxFall / denom, flashes1s: best, transition: newUp || newDown ? ( newUp >= newDown ? 1 : - 1 ) : 0 };

	}

}

/**
 * 全屏同步亮跳守卫（§3.4「全屏闪警报」、§5.2、§7 第 1 条）：
 *   >= 80% 的块在 100 ms 内同时变亮（每块增量 >= 0.03 才算「变亮」），Δ 取这些块增量的中位数；
 *   Δ >= 0.10 → FULLSCREEN_FLASH；0.03 <= Δ < 0.10 记一次弱提亮：1 秒闭区间内 > 3 次 → FULLSCREEN_PULSE_RATE；
 *   减闪模式下出现任何一次弱提亮 → FULLSCREEN_PULSE_IN_REDUCED。
 * 基线取最近 100 ms 内（含边界）各块的最小值；采样间隔大于 100 ms 时至少和上一个样本比（只会更严）。
 */
export class FullscreenGuard {

	constructor( { blocks = LAB_CONSTANTS.block_cols * LAB_CONSTANTS.block_rows, capacity = 16 } = {} ) {

		this.n = blocks;
		this.cap = capacity;
		this.hist = Array.from( { length: capacity }, () => new Float64Array( blocks ) );
		this.histT = new Float64Array( capacity );
		this.base = new Float64Array( blocks );
		this.incs = new Float64Array( blocks );
		this.reset();

	}

	reset() {

		this.head = 0;
		this.count = 0;
		this.active = false;
		this.current = null;
		this.pulses = [];
		this.alarmUntil = - Infinity;
		this.alarmReason = null;
		this.alarms = 0;
		this.lastAlarm = null;
		this.events = 0;

	}

	_raise( t, reason ) {

		this.alarmReason = reason;
		this.alarmUntil = t + LAB_CONSTANTS.alarm_hold_s;
		this.alarms ++;
		this.lastAlarm = { t, reason };

	}

	feed( t, y, reducedFlash = false ) {

		const n = this.n;
		let event = null;
		if ( this.count > 0 ) {

			const base = this.base;
			base.fill( Infinity );
			let used = 0;
			for ( let k = 0; k < this.count; k ++ ) {

				const idx = ( this.head - 1 - k + this.cap * 2 ) % this.cap;
				const age = t - this.histT[ idx ];
				if ( age > P.fullscreen_steep_window_s + EPS && used > 0 ) break;
				const h = this.hist[ idx ];
				for ( let i = 0; i < n; i ++ ) if ( h[ i ] < base[ i ] ) base[ i ] = h[ i ];
				used ++;
				if ( age > P.fullscreen_steep_window_s + EPS ) break; // 窗口里没有样本时只用上一个样本

			}

			let m = 0;
			for ( let i = 0; i < n; i ++ ) {

				const inc = y[ i ] - base[ i ];
				if ( inc >= LAB_CONSTANTS.pulse_min_delta - EPS ) this.incs[ m ++ ] = inc;

			}

			if ( m / n >= P.fullscreen_bright_ratio - EPS ) {

				const delta = median( this.incs, m );
				if ( ! this.active ) {

					this.active = true;
					event = { t, delta, kind: delta >= P.flash_delta_rel_lum - EPS ? 'flash' : 'pulse' };
					this.current = event;
					this.events ++;
					if ( event.kind === 'flash' ) this._raise( t, 'FULLSCREEN_FLASH' );
					else {

						this.pulses.push( t );
						while ( this.pulses.length && t - this.pulses[ 0 ] > P.FLASH_WINDOW_S + EPS ) this.pulses.shift();
						if ( reducedFlash ) this._raise( t, 'FULLSCREEN_PULSE_IN_REDUCED' );
						else if ( this.pulses.length > LAB_CONSTANTS.pulse_max_per_s ) this._raise( t, 'FULLSCREEN_PULSE_RATE' );

					}

				} else if ( delta > this.current.delta ) {

					this.current.delta = delta;
					if ( this.current.kind === 'pulse' && delta >= P.flash_delta_rel_lum - EPS ) {

						this.current.kind = 'flash';
						this._raise( t, 'FULLSCREEN_FLASH' );

					}

				}

			} else {

				this.active = false;

			}

		}

		// 入历史（环形，复用数组）
		this.hist[ this.head ].set( y.length === n ? y : y.subarray( 0, n ) );
		this.histT[ this.head ] = t;
		this.head = ( this.head + 1 ) % this.cap;
		if ( this.count < this.cap ) this.count ++;

		while ( this.pulses.length && t - this.pulses[ 0 ] > P.FLASH_WINDOW_S + EPS ) this.pulses.shift();
		const alarm = t <= this.alarmUntil;
		return { event, alarm, reason: alarm ? this.alarmReason : null, pulses1s: this.pulses.length };

	}

}

function median( arr, m ) {

	const a = Array.prototype.slice.call( arr, 0, m ).sort( ( x, y ) => x - y );
	return m % 2 ? a[ ( m - 1 ) >> 1 ] : ( a[ m / 2 - 1 ] + a[ m / 2 ] ) / 2;

}

// ---------------------------------------------------------------------------
// overdraw 诊断模式的统计（纯 JS；GPU 部分在 overdraw.js）
// ---------------------------------------------------------------------------

/**
 * overdraw 诊断模式的常量（设计书 §3.4「overdraw（诊断模式）」行、§5.1 预算表 overdraw 行）：
 *   scale       离屏目标相对画布的边长比例：宽高各 1/2 = 像素数 1/4（「1/4 分辨率」按像素数算，自定）
 *   nth_ref_pixels / nth_ref_n / nth_min  预算口径的层数读数 layers = 第 N 高像素的层数（ENG-2b-FIX2，主会话定）：参考分辨率 320×180
 *               （1280×720 主画面的 1/4 分辨率离屏目标）下 N = 64，按实际目标像素数等比缩放、取整，至少 16（overdrawNth）。
 *               理由：任何像素的层数只增不减时第 N 高只增不减，再盖几张大而薄的面片读数都不会降（分位数类读数都会被稀释）；
 *               N 取 64 个参考像素（约屏幕的 0.11%）：比单像素最大值稳，一两个孤立热点像素顶不上去，又小到能抓住一小块真热点
 *   percentile  覆盖区 p95 等参考读数的分位数（最近秩）。覆盖像素少于 N 时 layers 退回覆盖区 p95
 *   multi_min_frac / multi_min_pixels  参考读数 layersMulti = max(覆盖区 p95, 层数 >= 2 的像素的 p95)（ENG-2b-FIX 的口径，FIX2 起不进判定）：
 *               层数 >= 2 的像素少于覆盖区的 1%、或少于 64 个时只取覆盖区 p95
 *   hot_limits  hotPct 统计的阈值（层数 > k 的像素占整张目标的百分比）：移动 / PC 各档 overdraw 上限的取值 3 / 4 / 5
 *   visible_min surviving 计数的可见阈值 0.02（与 post.js vfxMrtNode 的 vfxMask 同一个数）；比的是什么量按材质的混合方式定（survivingRule）
 *   max_layers  每层写 1/255，8 位通道最多数到 255 层
 */
export const OVERDRAW_CONSTANTS = Object.freeze( {
	scale: 0.5,
	percentile: 0.95,
	visible_min: 0.02,
	max_layers: 255,
	sample_hz: 15,
	nth_ref_pixels: 320 * 180,
	nth_ref_n: 64,
	nth_min: 16,
	multi_min_frac: 0.01,
	multi_min_pixels: 64,
	hot_limits: Object.freeze( [ 3, 4, 5 ] )
} );

/**
 * surviving 计数「看得见」的判据，按材质的混合方式分（ENG-2b 第 12 条；原来一律 max(a, r, g, b) > 0.02，
 * 加法混合 SrcAlpha + One 的片元 alpha = 0 时对画面没有贡献，也被算成看得见）。值 = 和 visible_min 比的量：
 *   alpha          普通混合（SrcAlpha, OneMinusSrcAlpha）：画面 = 背景 × (1 − a) + 色 × a，a 定了它挡多少、亮多少
 *   rgbTimesAlpha  加法混合（SrcAlpha, One）：只加 rgb × a
 *   rgb            纯加法（One, One）：只加 rgb，alpha 不参与
 *   premultiplied  预乘（One, OneMinusSrcAlpha）：加 rgb、按 a 挡背景，两样有一样就看得见（alpha = 0、rgb > 0 是纯加法的光）
 *   any            其余（不混合、减法、乘法、自定义因子……）：不猜，max(a, rgb)
 */
export const SURVIVING_RULES = Object.freeze( {
	alpha: 'a',
	rgbTimesAlpha: 'max(r, g, b) × a',
	rgb: 'max(r, g, b)',
	premultiplied: 'max(a, r, g, b)',
	any: 'max(a, r, g, b)'
} );

// three 的常量（数值照 three.core.js；本文件不 import three，Node 里也能跑）
const B_NORMAL = 1, B_ADDITIVE = 2, B_CUSTOM = 5;
const F_ONE = 201, F_SRC_ALPHA = 204, F_ONE_MINUS_SRC_ALPHA = 205, EQ_ADD = 100;

/** 材质 → SURVIVING_RULES 的键（看原混合状态；诊断模式改混合之前取）。 */
export function survivingRule( m ) {

	if ( ! m ) return 'any';
	let src, dst, eq = EQ_ADD;
	if ( m.blending === B_NORMAL ) [ src, dst ] = m.premultipliedAlpha ? [ F_ONE, F_ONE_MINUS_SRC_ALPHA ] : [ F_SRC_ALPHA, F_ONE_MINUS_SRC_ALPHA ];
	else if ( m.blending === B_ADDITIVE ) [ src, dst ] = m.premultipliedAlpha ? [ F_ONE, F_ONE ] : [ F_SRC_ALPHA, F_ONE ];
	else if ( m.blending === B_CUSTOM ) {

		src = m.blendSrc;
		dst = m.blendDst;
		if ( m.blendEquation !== undefined ) eq = m.blendEquation;

	} else return 'any'; // NoBlending、减法、乘法：不猜

	if ( eq !== EQ_ADD ) return 'any';
	if ( src === F_SRC_ALPHA && dst === F_ONE_MINUS_SRC_ALPHA ) return 'alpha';
	if ( src === F_SRC_ALPHA && dst === F_ONE ) return 'rgbTimesAlpha';
	if ( src === F_ONE && dst === F_ONE ) return 'rgb';
	if ( src === F_ONE && dst === F_ONE_MINUS_SRC_ALPHA ) return 'premultiplied';
	return 'any';

}

const odHist = new Uint32Array( 256 );

/** w×h 离屏目标上的 N：nth_ref_n × 像素数 / nth_ref_pixels，取整，至少 nth_min。 */
export function overdrawNth( w, h ) {

	const C = OVERDRAW_CONSTANTS;
	return Math.max( C.nth_min, Math.round( C.nth_ref_n * w * h / C.nth_ref_pixels ) );

}

/** 直方图 hist[lo..255] 里按最近秩取分位数（count = 这一段的像素数）。 */
function histQuantile( hist, lo, count ) {

	if ( ! count ) return 0;
	const need = Math.ceil( OVERDRAW_CONSTANTS.percentile * count - 1e-9 );
	let acc = 0;
	for ( let v = lo; v < 256; v ++ ) {

		acc += hist[ v ];
		if ( acc >= need ) return v;

	}

	return 255;

}

/**
 * 一张层数图的统计（sparcoon 的 covered / fragments / max，另加分位数）。
 * px：每像素一个层数（stride 1），或 RGBA8 读回（stride 4，读 R 通道）。层数图与行序无关，不用先翻行。
 * 返回 { w, h, covered, coveredPct（分母整张目标）, fragments, fragmentsPerCovered（分母覆盖像素）, max, p95（覆盖区逐像素 p95）,
 *   nth（这张目标的 N）, nthLayers（第 N 高像素的层数；覆盖像素不到 N 时为 0）, layers, layersFrom（'nth' | 'covered'）,
 *   multiCovered（层数 >= 2 的像素数）, p95Multi（这些像素的 p95）, layersMulti, layersMultiFrom（'multi' | 'covered'）, hotPct, saturated }。
 * layers 是预算口径的读数（ENG-2b-FIX2，主会话定）：第 N 高像素的层数（N 见 overdrawNth）；覆盖像素少于 N 时退回覆盖区 p95。
 * 口径修订经过：最早取覆盖区 p95，冲击的扭曲波一层盖住目标的 46%，片元多了 6 万、读数从 13 降到 10（ENG-2b）；改成
 * layersMulti = max(p95, p95Multi) 后，大面片盖在原有 1 层的地方又多出一批 2 层像素，把 >= 2 层的子集也稀释了一层（冲击 15 读成 14，
 * ENG-2b-FIX）；第 N 高不随加层下降。layersMulti、p95 留作参考。hotPct[k] = 层数 > k 的像素占整张目标的百分比（k 取 hot_limits），
 * 参考读数，不进判定。全空时各项都是 0（真读数，不是 N/A）。
 */
export function overdrawStats( px, w, h, { stride = 1, channel = 0 } = {} ) {

	const n = w * h;
	if ( ! px || px.length !== n * stride ) throw new RangeError( `overdrawStats：读回尺寸不符（要 ${n * stride}，收到 ${px ? px.length : 0}）` );
	odHist.fill( 0 );
	for ( let i = 0, j = channel; i < n; i ++, j += stride ) odHist[ px[ j ] ] ++;
	let covered = 0, fragments = 0, max = 0;
	for ( let v = 1; v < 256; v ++ ) {

		const c = odHist[ v ];
		if ( ! c ) continue;
		covered += c;
		fragments += c * v;
		max = v;

	}

	const p95 = histQuantile( odHist, 1, covered );
	const multiCovered = covered - odHist[ 1 ];
	const p95Multi = histQuantile( odHist, 2, multiCovered );
	const multiOk = multiCovered >= OVERDRAW_CONSTANTS.multi_min_pixels && multiCovered >= OVERDRAW_CONSTANTS.multi_min_frac * covered - 1e-9;
	const layersMulti = multiOk ? Math.max( p95, p95Multi ) : p95;
	const nth = overdrawNth( w, h );
	let nthLayers = 0;
	if ( covered >= nth ) {

		let acc = 0;
		for ( let v = 255; v >= 1; v -- ) {

			acc += odHist[ v ];
			if ( acc >= nth ) {

				nthLayers = v;
				break;

			}

		}

	}

	const layers = covered >= nth ? nthLayers : p95;
	const hotPct = {};
	for ( const k of OVERDRAW_CONSTANTS.hot_limits ) {

		let c = 0;
		for ( let v = k + 1; v < 256; v ++ ) c += odHist[ v ];
		hotPct[ k ] = n ? c / n * 100 : 0;

	}

	return {
		w, h, covered, coveredPct: n ? covered / n * 100 : 0, fragments,
		fragmentsPerCovered: covered ? fragments / covered : 0, max, p95, nth, nthLayers, layers, layersFrom: covered >= nth ? 'nth' : 'covered',
		multiCovered, p95Multi, layersMulti, layersMultiFrom: multiOk && p95Multi > p95 ? 'multi' : 'covered', hotPct,
		saturated: max >= OVERDRAW_CONSTANTS.max_layers
	};

}

// ---------------------------------------------------------------------------
// GPU 读回（浏览器）
// ---------------------------------------------------------------------------

/**
 * VfxMeter：每次采样把「最终画面（色调映射 + sRGB 编码后）」与「特效遮罩」画进 256×144 的 RGBA8 目标并读回。
 * 用法：
 *   const meter = new VfxMeter( renderer );
 *   await meter.init();
 *   meter.setSource( { colorNode, maskNode } );   // post.js buildPipeline 的返回值里有
 *   // 动画循环里，pipeline.render() 之后：
 *   meter.update( nowSeconds, { reducedFlash, full } );
 *   meter.readings / meter.peaks
 * 读不到（后端不支持、读回失败）时 available = false，HUD 显示 N/A，不显示 0。
 */
export class VfxMeter {

	constructor( renderer, { width = LAB_CONSTANTS.readback_w, height = LAB_CONSTANTS.readback_h,
		cols = LAB_CONSTANTS.block_cols, rows = LAB_CONSTANTS.block_rows, sampleHz = LAB_CONSTANTS.sample_hz, maxInFlight = 3 } = {} ) {

		this.renderer = renderer;
		this.w = width;
		this.h = height;
		this.cols = cols;
		this.rows = rows;
		this.sampleHz = sampleHz;
		this.maxInFlight = maxInFlight;
		this.blocks = new Float32Array( cols * rows );
		this.flash = new FlashMeter( { cols, rows } );
		this.guard = new FullscreenGuard( { blocks: cols * rows } );
		this.available = false;
		this.error = null;
		this.rowOrder = 'unknown';
		this.inFlight = 0;
		this.lastSampleT = - Infinity;
		this.flipped = new Uint8Array( width * height * 4 );
		this.readings = { coveragePct: null, brightPct: null, flashes1s: null, alarm: false, alarmReason: null, sampleT: null };
		this.resetPeaks();

	}

	async init() {

		const THREE = await import( 'three/webgpu' );
		const TSL = await import( 'three/tsl' );
		this.THREE = THREE;
		this.TSL = TSL;
		this.target = new THREE.RenderTarget( this.w, this.h, { type: THREE.UnsignedByteType, depthBuffer: false } );
		this.quad = new THREE.QuadMesh( new THREE.NodeMaterial() );
		this.quad.name = 'VfxMeter';
		try {

			this.rowOrder = await detectRowOrder( this.renderer, THREE );
			this.available = this.rowOrder !== 'unknown';
			if ( ! this.available ) this.error = '读回行序无法判定';

		} catch ( e ) {

			this.available = false;
			this.error = String( e && e.message || e );

		}

		return this;

	}

	/** colorNode：管线最终的线性颜色（未做输出变换）；maskNode：0..1 的特效遮罩。 */
	setSource( { colorNode, maskNode } ) {

		const { TSL, THREE } = this;
		const tm = this.renderer.toneMapping;
		this._toneMapping = tm;
		this._source = { colorNode, maskNode };
		const display = TSL.renderOutput( colorNode, tm, THREE.SRGBColorSpace );
		const mask = maskNode ? TSL.float( maskNode ).clamp( 0, 1 ) : TSL.float( 0 );
		this.quad.material.fragmentNode = TSL.vec4( display.rgb, mask );
		this.quad.material.needsUpdate = true;
		this.hasSource = true;

	}

	resetPeaks() {

		this.peaks = { brightPct: 0, coveragePct: 0, flashes1s: 0, alarms: 0, alarmReasons: [], samples: 0 };
		if ( this.flash ) this.flash.reset();
		if ( this.guard ) this.guard.reset();

	}

	/** 把遮罩与画面画进读回目标（必须在本帧 pipeline.render() 之后、同一个动画帧里调用）。 */
	renderToTarget() {

		if ( this._toneMapping !== this.renderer.toneMapping && this._source ) this.setSource( this._source );
		const r = this.renderer;
		const prev = r.getRenderTarget();
		r.setRenderTarget( this.target );
		this.quad.render( r );
		r.setRenderTarget( prev );

	}

	/** 读回一帧，返回第 0 行在顶部的像素副本。 */
	async readTopDown() {

		const px = await this.renderer.readRenderTargetPixelsAsync( this.target, 0, 0, this.w, this.h );
		return this.rowOrder === 'bottom-first' ? flipRows( px, this.w, this.h, new Uint8Array( px.length ) ) : new Uint8Array( px );

	}

	/**
	 * 动画循环里每帧调一次。full = true 时每帧采样，否则按 sampleHz。
	 * 读回是异步的（1–3 帧延迟），结果按采样时刻计时。
	 */
	update( nowS, { reducedFlash = false, full = false } = {} ) {

		if ( ! this.available || ! this.hasSource ) return;
		if ( ! full && nowS - this.lastSampleT < 1 / this.sampleHz - 1e-6 ) return;
		if ( this.inFlight >= this.maxInFlight ) return;
		this.lastSampleT = nowS;
		this.renderToTarget();
		this.inFlight ++;
		this.renderer.readRenderTargetPixelsAsync( this.target, 0, 0, this.w, this.h ).then( ( px ) => {

			this.inFlight --;
			const data = this.rowOrder === 'bottom-first' ? flipRows( px, this.w, this.h, this.flipped ) : px;
			this.ingest( nowS, data, reducedFlash );

		}, ( e ) => {

			this.inFlight --;
			this.available = false;
			this.error = String( e && e.message || e );

		} );

	}

	/** 喂一帧已经是「第 0 行在顶部」的读回数据（也供测试 / 离线分析用）。 */
	ingest( t, px, reducedFlash = false ) {

		const s = analyzeFrame( px, this.w, this.h, this.cols, this.rows, this.blocks );
		const f = this.flash.feed( t, this.blocks );
		const alarmsBefore = this.guard.alarms;
		const g = this.guard.feed( t, this.blocks, reducedFlash );
		const rd = this.readings;
		rd.coveragePct = s.coveragePct;
		rd.brightPct = s.brightPct;
		rd.flashes1s = f.flashes1s;
		rd.alarm = g.alarm;
		rd.alarmReason = g.reason;
		rd.pulses1s = g.pulses1s;
		rd.sampleT = t;
		const pk = this.peaks;
		pk.samples ++;
		if ( s.brightPct > pk.brightPct ) pk.brightPct = s.brightPct;
		if ( s.coveragePct > pk.coveragePct ) pk.coveragePct = s.coveragePct;
		if ( f.flashes1s > pk.flashes1s ) pk.flashes1s = f.flashes1s;
		if ( this.guard.alarms > alarmsBefore ) {

			pk.alarms ++;
			if ( pk.alarmReasons.length < 20 ) pk.alarmReasons.push( this.guard.lastAlarm.reason );

		}

		return rd;

	}

	dispose() {

		if ( this.target ) this.target.dispose();
		if ( this.quad ) this.quad.material.dispose();

	}

}

export function flipRows( px, w, h, out ) {

	const row = w * 4;
	for ( let y = 0; y < h; y ++ ) out.set( px.subarray( ( h - 1 - y ) * row, ( h - y ) * row ), y * row );
	return out;

}

/** 用一张「上半屏红」的小图测出读回行序（冒烟 S7：WebGPU 第 0 行在顶部，WebGL2 在底部）。 */
export async function detectRowOrder( renderer, THREE ) {

	const scene = new THREE.Scene();
	scene.background = new THREE.Color( 0x000000 );
	const cam = new THREE.OrthographicCamera( - 1, 1, 1, - 1, 0.1, 10 );
	cam.position.z = 5;
	const geo = new THREE.PlaneGeometry( 2, 1 );
	const mat = new THREE.MeshBasicNodeMaterial( { color: 0xff0000 } );
	const top = new THREE.Mesh( geo, mat );
	top.position.y = 0.5;
	scene.add( top );
	const rt = new THREE.RenderTarget( 64, 64, { type: THREE.UnsignedByteType, depthBuffer: true } );
	const prev = renderer.getRenderTarget();
	renderer.setRenderTarget( rt );
	try {

		renderer.render( scene, cam );

	} finally {

		// 先还原再等读回（ENG-3-FIX 第 4 条）：读回要跨 await，游戏的主循环这期间照常渲染；目标没还原的话那一帧画进这张 64×64 检测目标，
		// WebGL2 上 three 的状态缓存认为它已绑定、不重绑，而 READ_FRAMEBUFFER 还留在读回用的临时帧缓冲上，
		// 软粒子的深度拷贝（blitFramebuffer 从 READ 读）就报「Attempt to read from a missing depth/stencil attachment」。
		renderer.setRenderTarget( prev );

	}

	let px;
	try {

		px = await renderer.readRenderTargetPixelsAsync( rt, 0, 0, 64, 64 );

	} finally {

		rt.dispose();
		geo.dispose();
		mat.dispose();

	}

	const firstRowRed = px[ 32 * 4 ] > 200;
	const lastRowRed = px[ ( 63 * 64 + 32 ) * 4 ] > 200;
	return firstRowRed && ! lastRowRed ? 'top-first' : lastRowRed && ! firstRowRed ? 'bottom-first' : 'unknown';

}
