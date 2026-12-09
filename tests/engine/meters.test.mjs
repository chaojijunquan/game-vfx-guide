// meters.js 判定逻辑测试（只喂数组，不碰 GPU）：高亮判据、帧统计、逐块滞回闪光计数、全屏同步亮跳。
// 口径：skills/game-vfx-eval/scripts/vfx_probe.py（常量一致性另见 constants.test.mjs）与
// source-notes/skill-content-plan.md §3.4、§5.2、§5.3（窗口门槛按 floor 取整）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	PROBE_CONSTANTS, LAB_CONSTANTS, isBright, relLum8, analyzeFrame, flashWindowBlocks, FlashMeter, FullscreenGuard
} from '../../code/threejs/meters.js';

const COLS = 64, ROWS = 36;

function blocks( fn ) {

	const out = new Float32Array( COLS * ROWS );
	for ( let y = 0; y < ROWS; y ++ ) for ( let x = 0; x < COLS; x ++ ) out[ y * COLS + x ] = fn( x, y );
	return out;

}

// 左上角 bw × bh 块的方形区域取 inside，其余取 outside
const square = ( bw, bh, inside, outside = 0 ) => blocks( ( x, y ) => ( x < bw && y < bh ? inside : outside ) );

test( '高亮判据与 vfx_probe 一致：三条任一满足即高亮', () => {

	assert.equal( isBright( 255, 140, 30 ), true, 'max >= 240' );
	assert.equal( isBright( 210, 210, 210 ), true, 'Rec.601 >= 200' );
	assert.equal( isBright( 220, 40, 40 ), true, 'max >= 200 且饱和度 > 0.65' );
	assert.equal( isBright( 150, 190, 255 ), true, '浅蓝靠 max >= 240 补上' );
	assert.equal( isBright( 128, 128, 128 ), false, '中灰' );
	assert.equal( isBright( 180, 30, 30 ), false, '暗红' );
	assert.equal( isBright( 230, 170, 110 ), false, '亮度 182、max 230、饱和度 0.52：三条都不满足' );
	assert.equal( isBright( 239, 200, 120 ), true, '整数查表亮度 71 + 117 + 14 = 202 >= 200' );

} );

test( '高亮判据：饱和度恰好 0.65 不算（严格大于），差 1 级就算', () => {

	// (200, 70, 70)：亮度约 109、max 200 < 240，(200 - 70) × 20 = 2600 = 200 × 13 → 饱和度正好 0.65
	assert.equal( isBright( 200, 70, 70 ), false, '饱和度 = 0.65：不算高亮' );
	assert.equal( isBright( 200, 69, 69 ), true, '饱和度 0.655 > 0.65：算高亮' );
	assert.equal( isBright( 199, 0, 0 ), false, 'max 199 < 200：饱和度再高也不算' );

} );

test( 'relLum8：sRGB 8 位 → WCAG 相对亮度（Rec.709 系数）', () => {

	assert.equal( relLum8( 0, 0, 0 ), 0 );
	assert.ok( Math.abs( relLum8( 255, 255, 255 ) - 1 ) < 1e-6 );
	assert.ok( Math.abs( relLum8( 255, 0, 0 ) - 0.2126 ) < 1e-6 );
	// sRGB 128 ≈ 线性 0.2158
	assert.ok( Math.abs( relLum8( 128, 128, 128 ) - 0.21586 ) < 1e-4 );

} );

test( 'analyzeFrame：覆盖率按 alpha > 0 计、高亮屏占比 = 遮罩内高亮像素 / 整屏，并填好块平均相对亮度', () => {

	const w = 256, h = 144;
	const px = new Uint8Array( w * h * 4 );
	// 左上 32×18 像素：白色、遮罩 1（特效高亮）；右侧 32×18：白色、遮罩 0（静态亮背景，不计）
	// 中间 16×9：中灰、遮罩 1（特效但不亮）
	for ( let y = 0; y < h; y ++ ) for ( let x = 0; x < w; x ++ ) {

		const i = ( y * w + x ) * 4;
		if ( x < 32 && y < 18 ) { px[ i ] = px[ i + 1 ] = px[ i + 2 ] = 255; px[ i + 3 ] = 255; }
		else if ( x >= 224 && y < 18 ) { px[ i ] = px[ i + 1 ] = px[ i + 2 ] = 255; px[ i + 3 ] = 0; }
		else if ( x >= 120 && x < 136 && y >= 60 && y < 69 ) { px[ i ] = px[ i + 1 ] = px[ i + 2 ] = 128; px[ i + 3 ] = 255; }

	}

	const out = new Float32Array( COLS * ROWS );
	const r = analyzeFrame( px, w, h, COLS, ROWS, out );
	assert.ok( Math.abs( r.coveragePct - ( 32 * 18 + 16 * 9 ) / ( w * h ) * 100 ) < 1e-9 );
	assert.ok( Math.abs( r.brightPct - ( 32 * 18 ) / ( w * h ) * 100 ) < 1e-9 );
	assert.ok( Math.abs( out[ 0 ] - 1 ) < 1e-6, '左上块全白' );
	assert.ok( Math.abs( out[ COLS - 1 ] - 1 ) < 1e-6, '右上块全白（亮度统计不看遮罩）' );
	assert.equal( out[ 20 * COLS + 5 ], 0 );

} );

test( '10° 窗口按面积等比换算，门槛块数用 floor（只会更严）', () => {

	const win = flashWindowBlocks( COLS, ROWS );
	const frac = ( PROBE_CONSTANTS.field_w * PROBE_CONSTANTS.field_h ) / ( PROBE_CONSTANTS.field_ref_w * PROBE_CONSTANTS.field_ref_w * 3 / 4 );
	assert.ok( Math.abs( win.fw * win.fh - COLS * ROWS * frac ) < 1e-6 );
	assert.ok( Math.abs( win.fw / win.fh - 341 / 256 ) < 1e-9 );
	assert.equal( win.ww, Math.round( win.fw ) );
	assert.equal( win.wh, Math.round( win.fh ) );
	assert.equal( win.need, Math.floor( PROBE_CONSTANTS.flash_area_min * win.fw * win.fh ) );
	// 门槛面积占整屏 2.78% × [0.95, 1.00]
	const ratio = win.need / ( COLS * ROWS ) / ( 0.0278 );
	assert.ok( ratio >= 0.95 * 0.998 && ratio <= 1.0, 'ratio=' + ratio );

} );

// 以 fps 采样 seconds 秒，lumAt(t) 给出整帧块亮度；返回最后结果与峰值
function run( meter, fps, seconds, lumAt ) {

	let last = null;
	for ( let i = 0; i <= Math.round( seconds * fps ); i ++ ) last = meter.feed( i / fps, lumAt( i / fps ) );
	return { last, peak: meter.peakFlashes };

}

test( '闪光：够面积的区域 5 Hz 明暗交替 → 1 秒内闪光 > 3 次', () => {

	const win = flashWindowBlocks( COLS, ROWS );
	const on = square( win.ww, win.wh, 0.9 ), off = square( win.ww, win.wh, 0.0 );
	const m = new FlashMeter( { cols: COLS, rows: ROWS } );
	const r = run( m, 60, 2, ( t ) => ( Math.floor( t * 10 ) % 2 ? off : on ) );
	assert.ok( r.peak >= 4, 'peak=' + r.peak );

} );

test( '闪光：面积不到 10° 窗口的 25% 不算', () => {

	const win = flashWindowBlocks( COLS, ROWS );
	// need - 1 个块：一行一行铺
	const n = win.need - 1;
	const on = blocks( ( x, y ) => ( y * win.ww + x < n && x < win.ww ? 0.9 : 0 ) );
	const off = blocks( () => 0 );
	const m = new FlashMeter( { cols: COLS, rows: ROWS } );
	assert.equal( run( m, 60, 2, ( t ) => ( Math.floor( t * 10 ) % 2 ? off : on ) ).peak, 0 );

} );

test( '闪光：一对相反跳变算 1 次；只亮不暗算 0 次', () => {

	const win = flashWindowBlocks( COLS, ROWS );
	const on = square( win.ww, win.wh, 0.9 ), off = square( win.ww, win.wh, 0 );
	const once = new FlashMeter( { cols: COLS, rows: ROWS } );
	assert.equal( run( once, 60, 1, ( t ) => ( t >= 0.2 && t < 0.4 ? on : off ) ).peak, 1 );
	const upOnly = new FlashMeter( { cols: COLS, rows: ROWS } );
	assert.equal( run( upOnly, 60, 1, ( t ) => ( t >= 0.2 ? on : off ) ).peak, 0 );

} );

test( '闪光：较暗一侧 >= 0.80 的明暗变化不算（WCAG 较暗状态 < 0.80）', () => {

	const win = flashWindowBlocks( COLS, ROWS );
	const hi = square( win.ww, win.wh, 1.0, 0.85 ), lo = square( win.ww, win.wh, 0.85, 0.85 );
	const m = new FlashMeter( { cols: COLS, rows: ROWS } );
	assert.equal( run( m, 60, 2, ( t ) => ( Math.floor( t * 10 ) % 2 ? lo : hi ) ).peak, 0 );

} );

test( '闪光：每帧变化 < 0.10 的锯齿也能靠滞回累计抓到', () => {

	const win = flashWindowBlocks( COLS, ROWS );
	// 0.25 s 一个周期：逐帧 +0.05 升到 0.6，再逐帧回落
	const m = new FlashMeter( { cols: COLS, rows: ROWS } );
	const r = run( m, 60, 2, ( t ) => {

		const ph = ( t * 4 ) % 1;
		return square( win.ww, win.wh, ph < 0.5 ? ph * 1.2 : ( 1 - ph ) * 1.2 );

	} );
	assert.ok( r.peak >= 4, 'peak=' + r.peak );

} );

test( '闪光：1 秒滑窗是闭区间（相差恰好 1 秒的跳变算同窗）', () => {

	const win = flashWindowBlocks( COLS, ROWS );
	const on = square( win.ww, win.wh, 0.9 ), off = square( win.ww, win.wh, 0 );
	const m = new FlashMeter( { cols: COLS, rows: ROWS } );
	// t=0 初始化；跳变发生在 0.25（亮）、0.5（暗）、0.75（亮）、1.25（暗）：0.25 与 1.25 相差恰好 1 s
	const seq = [ [ 0, off ], [ 0.25, on ], [ 0.5, off ], [ 0.75, on ], [ 1.25, off ] ];
	let last;
	for ( const [ t, b ] of seq ) last = m.feed( t, b );
	assert.equal( last.flashes1s, 2, '闭区间：4 次跳变 = 2 次闪光' );

} );

test( '闪光：同时性窗口 50 ms —— 两半区域相隔 60 ms 跳变不凑成一次，相隔 40 ms 凑成一次', () => {

	const win = flashWindowBlocks( COLS, ROWS );
	const half = win.need - 1; // 每组都不够门槛，两组合起来够
	assert.ok( 2 * half >= win.need && 2 * half <= win.ww * win.wh );
	const k = ( x, y ) => ( x < win.ww && y < win.wh ? y * win.ww + x : - 1 );
	const A = blocks( ( x, y ) => ( k( x, y ) >= 0 && k( x, y ) < half ? 0.9 : 0 ) );
	const AB = blocks( ( x, y ) => ( k( x, y ) >= 0 && k( x, y ) < 2 * half ? 0.9 : 0 ) );
	const B = blocks( ( x, y ) => ( k( x, y ) >= half && k( x, y ) < 2 * half ? 0.9 : 0 ) );
	const off = blocks( () => 0 );
	const flashes = ( gap ) => {

		const m = new FlashMeter( { cols: COLS, rows: ROWS } );
		// 先 A 亮，gap 秒后 B 也亮；再 A 暗，gap 秒后 B 也暗
		const seq = [ [ 0, off ], [ 0.1, A ], [ 0.1 + gap, AB ], [ 0.3, AB ], [ 0.4, B ], [ 0.4 + gap, off ], [ 0.6, off ] ];
		let last;
		for ( const [ t, b ] of seq ) last = m.feed( t, b );
		return last.flashes1s;

	};

	assert.equal( flashes( 0.06 ), 0, '相隔 60 ms > 50 ms：不算同时，不构成闪光' );
	assert.equal( flashes( 0.04 ), 1, '相隔 40 ms < 50 ms：算同时，一亮一暗 = 1 次闪光' );

} );

test( '闪光：不同窗口位置的亮 / 暗不互相配对（物体瞬移不算闪光）', () => {

	const win = flashWindowBlocks( COLS, ROWS );
	const left = square( win.ww, win.wh, 0.9 );
	const right = blocks( ( x, y ) => ( x >= COLS - win.ww && y < win.wh ? 0.9 : 0 ) );
	const m = new FlashMeter( { cols: COLS, rows: ROWS } );
	// 物体一开始就在左边（初始化帧），然后瞬移到右边：左边只有一次变暗、右边只有一次变亮
	const seq = [ [ 0, left ], [ 0.1, left ], [ 0.2, right ], [ 0.3, right ] ];
	let last;
	for ( const [ t, b ] of seq ) last = m.feed( t, b );
	assert.equal( last.flashes1s, 0 );

} );

test( '全屏同步亮跳：>= 80% 的块 100 ms 内同时变亮 Δ >= 0.10 → 警报 FULLSCREEN_FLASH', () => {

	const g = new FullscreenGuard( { blocks: COLS * ROWS } );
	g.feed( 0, blocks( () => 0.1 ), false );
	const r = g.feed( 1 / 60, blocks( () => 0.25 ), false );
	assert.equal( r.alarm, true );
	assert.equal( r.reason, 'FULLSCREEN_FLASH' );
	assert.ok( Math.abs( r.event.delta - 0.15 ) < 1e-6 );

} );

test( '全屏弱提亮：Δ 0.06 每秒 2 次不报警；每秒 4 次 → FULLSCREEN_PULSE_RATE', () => {

	const pulse = ( hz, seconds ) => {

		const g = new FullscreenGuard( { blocks: COLS * ROWS } );
		let alarm = null, events = 0;
		for ( let i = 0; i <= seconds * 60; i ++ ) {

			const t = i / 60;
			const ph = ( t * hz ) % 1;
			const r = g.feed( t, blocks( () => ( ph < 0.12 ? 0.26 : 0.2 ) ), false );
			if ( r.event && r.event.kind === 'pulse' && r.event.t === t ) events ++;
			if ( r.alarm && ! alarm ) alarm = r.reason;

		}

		return { alarm, events };

	};
	const two = pulse( 2, 2 );
	assert.equal( two.alarm, null );
	assert.ok( two.events >= 4 );
	assert.equal( pulse( 4, 2 ).alarm, 'FULLSCREEN_PULSE_RATE' );

} );

test( '全屏弱提亮：减闪模式下出现任何一次 → FULLSCREEN_PULSE_IN_REDUCED', () => {

	const g = new FullscreenGuard( { blocks: COLS * ROWS } );
	g.feed( 0, blocks( () => 0.2 ), true );
	const r = g.feed( 1 / 60, blocks( () => 0.26 ), true );
	assert.equal( r.alarm, true );
	assert.equal( r.reason, 'FULLSCREEN_PULSE_IN_REDUCED' );

} );

test( '全屏：只有 70% 的块变亮、或 1 秒内缓慢变亮 0.2，都不算整屏事件', () => {

	const part = new FullscreenGuard( { blocks: COLS * ROWS } );
	part.feed( 0, blocks( () => 0 ), false );
	const r = part.feed( 1 / 60, blocks( ( x ) => ( x < COLS * 0.7 ? 0.5 : 0 ) ), false );
	assert.equal( r.event, null );
	assert.equal( r.alarm, false );

	const slow = new FullscreenGuard( { blocks: COLS * ROWS } );
	let any = false;
	for ( let i = 0; i <= 60; i ++ ) {

		const s = slow.feed( i / 60, blocks( () => 0.1 + 0.2 * i / 60 ), false );
		if ( s.event || s.alarm ) any = true;

	}

	assert.equal( any, false );

} );

test( 'LAB_CONSTANTS：实验室自有常量（弱提亮检测下限 0.03、每秒 3 次、块网格 64×36、HUD 黄线 8%）', () => {

	assert.equal( LAB_CONSTANTS.pulse_min_delta, 0.03 );
	assert.equal( LAB_CONSTANTS.pulse_max_per_s, 3 );
	assert.equal( LAB_CONSTANTS.block_cols, 64 );
	assert.equal( LAB_CONSTANTS.block_rows, 36 );
	assert.equal( LAB_CONSTANTS.hud_warn_bright_pct, 8 );

} );
