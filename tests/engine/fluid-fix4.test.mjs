// 流体核心第 4 次返修（2026-12-13，「通天大仙」拍板方案 D = A + B 与顶部边界授权；不 import three）：
//   A  源回拉沿发射体运动方向「只补不减」（法向照常拉，已有的随动动量不拉回）+ carry 目标低通（CARRY_TAU）——CpuFluid、FluidSimBase.pack、AnchorDrift 三处一致；
//   B  PlumeTracker 加侧向扩散：每个气团带出生时的源半宽，热包络按 半宽 + spread·√age 外扩；
//   顶部海绵只压入流与切向分量，不压出流的上升速度（侧边与底边照旧）；
//   low 档管状烟柱与人字纹（核心层修）：① forces 里现算旋度做涡量约束（不加 pass）② 状态平流的源注入按 SOURCE_SUBSTEPS 个子步与内置反应交替（30 Hz 不再按步分层）；
//   smokeHotMask 第 5 次返修改为缺省让位。
//
// 运行：node --test "tests/engine/*.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..', '..' );
const C = await import( pathToFileURL( join( ROOT, 'code/threejs/fluid/fluid-core.js' ) ).href );
const F = await import( pathToFileURL( join( ROOT, 'code/threejs/fluid/fluid-cpu.js' ) ).href );
const H = 1 / 60;
const walls = { left: 'wall', right: 'wall', top: 'wall', bottom: 'wall' };

/** 1 × 1 m、每米 20 格、k 1、无涡量的 custom 面片，一个源在面片中心（相对锚点 [0, 0.5]）。 */
function pullScene( o = {} ) {

	const s = new F.CpuSimCore( Object.assign( { size: [ 1, 1 ], tier: 'med', cellsPerM: 20, k: 1, channels: 'custom', vorticity: 0, boundary: walls }, o ) );
	s.reset( 5 );
	s.setSources( [ { at: [ 0, 0.5 ], r: [ 0.2, 0.2 ], velocity: [ 0, 1 ], fuel: 0, heat: 0, noise: 0 } ] );
	return s;

}

/** 用 pk 跑一次 forces：速度场全场 = vel0，状态全 0，障碍按 pk 求。返回输出速度数组。 */
function forcesOnce( pk, vel0, curl = null ) {

	const n = pk.nx * pk.ny;
	const vel = new Float32Array( n * 2 );
	if ( typeof vel0 === 'function' ) for ( let j = 0; j < pk.ny; j ++ ) for ( let i = 0; i < pk.nx; i ++ ) {

		const v = vel0( ( i + 0.5 ) * pk.dx, ( j + 0.5 ) * pk.dx );
		vel[ ( j * pk.nx + i ) * 2 ] = v[ 0 ]; vel[ ( j * pk.nx + i ) * 2 + 1 ] = v[ 1 ];

	} else for ( let c = 0; c < n; c ++ ) {

		vel[ c * 2 ] = vel0[ 0 ]; vel[ c * 2 + 1 ] = vel0[ 1 ];

	}

	const obs = new Float32Array( n * 4 );
	F.passObstacle( pk, obs );
	const out = new Float32Array( n * 2 );
	F.passForces( pk, vel, curl, new Float32Array( pk.sx * pk.sy * 4 ), obs, out );
	return { vel, out };

}

test( 'A carryLowPass：首步直接取目标；快起慢落（沿当前方向变大一步到位，变小、反向按 1 − e^{−h/τ} 跟）；τ ≤ 0 不低通；sourcePullAxis 方向与强度', () => {

	const lp = { on: false, ct: [ 0, 0 ], fe: [ 0, 0 ] };
	C.carryLowPass( lp, [ - 1.5, 0 ], [ - 3, 0 ], H, 0.15 );
	assert.deepEqual( [ lp.on, lp.ct, lp.fe ], [ true, [ - 1.5, 0 ], [ - 3, 0 ] ], '首步不从 0 爬升' );
	for ( let n = 1; n <= 24; n ++ ) {

		C.carryLowPass( lp, [ 0, 0 ], [ 0, 0 ], H, 0.15 );
		assert.ok( Math.abs( lp.ct[ 0 ] - - 1.5 * Math.exp( - n * H / 0.15 ) ) < 1e-12, `第 ${n} 步 ${lp.ct[ 0 ]}` );
		assert.ok( Math.abs( lp.fe[ 0 ] - - 3 * Math.exp( - n * H / 0.15 ) ) < 1e-12 );

	}

	// 快起：目标沿当前方向变大（含从 0 起步）时一步到位；反向时慢慢跟（先衰减过 0）
	const up = { on: true, ct: [ - 0.2, 0 ], fe: [ - 0.4, 0 ] };
	C.carryLowPass( up, [ - 1.5, 0 ], [ - 3, 0 ], H, 0.15 );
	assert.deepEqual( [ up.ct, up.fe ], [ [ - 1.5, 0 ], [ - 3, 0 ] ], '加速：一步取目标' );
	const z = { on: true, ct: [ 0, 0 ], fe: [ 0, 0 ] };
	C.carryLowPass( z, [ 0, 0.7 ], [ 0, 1.4 ], H, 0.15 );
	assert.deepEqual( z.ct, [ 0, 0.7 ], '从 0 起步：一步取目标' );
	const rev = { on: true, ct: [ - 1.5, 0 ], fe: [ - 3, 0 ] };
	C.carryLowPass( rev, [ 1.5, 0 ], [ 3, 0 ], H, 0.15 );
	const k = 1 - Math.exp( - H / 0.15 );
	assert.ok( Math.abs( rev.ct[ 0 ] - ( - 1.5 + 3 * k ) ) < 1e-12, `反向：慢慢跟 ${rev.ct[ 0 ]}` );
	const raw = { on: true, ct: [ 1, 1 ], fe: [ 1, 1 ] };
	C.carryLowPass( raw, [ 0.25, 0 ], [ 0.5, 0 ], H, 0 );
	assert.deepEqual( [ raw.ct, raw.fe ], [ [ 0.25, 0 ], [ 0.5, 0 ] ], 'τ 0 = 不低通' );
	assert.equal( C.FRAME_DEFAULTS.carryTau, C.CARRY_TAU, 'frame.carryTau 缺省取常数' );
	assert.deepEqual( C.sourcePullAxis( [ - 3, 0 ], [ - 1.5, 0 ] ), [ - 1, 0, 1 ] );
	const half = C.sourcePullAxis( [ 0, 2 ], [ 0, C.PULL_KEEP_REF / 2 ] );
	assert.ok( Math.abs( half[ 1 ] - 1 ) < 1e-12 && Math.abs( half[ 2 ] - 0.5 ) < 1e-12, '受保护的 carry 目标低于 PULL_KEEP_REF 时线性收回' );
	assert.deepEqual( C.sourcePullAxis( [ 0, 0 ], [ 0.3, 0 ] ), [ 0, 0, 0 ], '发射体静止：与原式相同' );
	assert.equal( C.sourcePullAxis( [ - 3, 0 ], [ 0, 0 ] )[ 2 ], 0, 'carry 0：没有随动动量要保护，与原式相同' );
	assert.equal( C.sourcePullAxis( [ 1, 0 ], [ - 0.5, 0 ] )[ 2 ], 0, 'carry 目标与运动方向相反（顺风慢走）：与原式相同' );

} );

test( 'A 源回拉沿运动方向只补不减：急停后比目标快的随动动量不拉回、法向照拉；比目标慢的照常补；静止发射体与原式逐位相同', () => {

	const s = pullScene();
	s.setFrameMotion( [ - 3, 0, 0 ] );
	s.step( H ); // 初始化低通
	const pk = s.pack( H );
	assert.deepEqual( pk.carryTarget, [ - 1.5, 0 ], 'carry 0.5 × (F_e − A)' );
	assert.deepEqual( pk.pull, [ - 1, 0, 1 ] );
	const i = pk.nx >> 1, j = pk.ny >> 1, c = ( j * pk.nx + i ) * 2; // 面片中心旁的格（gridFor 短边至少 24 格），在源里
	const x = ( i + 0.5 ) * pk.dx, y = ( j + 0.5 ) * pk.dx;
	const w = F.ellipseWeight( pk.sources[ 0 ], x, y ), a = Math.min( 1, C.SOURCE_PULL * H * w );
	assert.ok( a > 0.3, `源中心附近回拉系数 ${a}` );
	// 气体沿运动方向（−T）比目标 −1.5 快：不拉回；竖直（法向）照常拉向 jet 1
	const fast = forcesOnce( pk, [ - 2.4, 0.2 ] );
	assert.equal( fast.out[ c ], Math.fround( - 2.4 ), `随动动量保留：${fast.out[ c ]}` );
	assert.ok( Math.abs( fast.out[ c + 1 ] - ( 0.2 + ( 1 - 0.2 ) * a ) ) < 1e-6, '法向照拉' );
	// 比目标慢：按椭球在此处的相对厚度补入，权重不超过 1。
	const coupling = 1 - Math.exp( - C.CARRY_RATE * H * Math.sqrt( w ) );
	const slow = forcesOnce( pk, [ - 0.5, 0 ] );
	assert.ok( Math.abs( slow.out[ c ] - ( - 0.5 + ( - 1.5 + 0.5 ) * coupling ) ) < 1e-6, `补随动动量：${slow.out[ c ]}` );
	// 反向（气体朝运动的反方向走）：属于「比目标慢」，照常拉
	const back = forcesOnce( pk, [ 1.0, 0 ] );
	assert.ok( Math.abs( back.out[ c ] - ( 1.0 + ( - 1.5 - 1.0 ) * coupling ) ) < 1e-6 );
	// 静止发射体：pull = [0, 0, 0]，与原式 u += (target − u)·a 逐位相同
	const st = pullScene();
	st.step( H );
	const pk0 = st.pack( H );
	assert.deepEqual( pk0.pull, [ 0, 0, 0 ] );
	const r = forcesOnce( pk0, [ - 2.4, 0.2 ] );
	const u32 = Math.fround( - 2.4 ), v32 = Math.fround( 0.2 );
	assert.equal( r.out[ c ], Math.fround( u32 + ( ( pk0.carryTarget[ 0 ] + 0 ) - u32 ) * a ), '静止发射体逐位同原式' );
	assert.equal( r.out[ c + 1 ], Math.fround( v32 + ( ( pk0.carryTarget[ 1 ] + 1 ) - v32 ) * a ) );

} );

test( 'A FluidSimBase：pack 的 carry 目标是低通值，急停后按 CARRY_TAU 衰减、方向保持；reset 后从当前目标重新起', () => {

	const s = pullScene();
	s.setFrameMotion( [ - 3, 0, 0 ] );
	for ( let n = 0; n < 30; n ++ ) s.step( H );
	assert.ok( Math.abs( s.pack( H ).carryTarget[ 0 ] + 1.5 ) < 1e-9, '匀速时等于目标' );
	s.setFrameMotion( [ 0, 0, 0 ] );
	for ( let n = 1; n <= 12; n ++ ) {

		s.step( H );
		const pk = s.pack( H );
		assert.ok( Math.abs( pk.carryTarget[ 0 ] - - 1.5 * Math.exp( - n * H / C.CARRY_TAU ) ) < 1e-9, `急停后第 ${n} 步 ${pk.carryTarget[ 0 ]}` );
		assert.deepEqual( pk.pull.slice( 0, 2 ), [ - 1, 0 ], '方向保持原运动方向' );
		assert.deepEqual( pk.F, [ 0, 0 ], '网格系速度 F 不低通（平流用当步的值）' );

	}

	s.reset( 5 );
	s.setFrameMotion( [ 2, 0, 0 ] );
	s.step( H );
	assert.ok( Math.abs( s.pack( H ).carryTarget[ 0 ] - 1.0 ) < 1e-12, 'reset 后首步直接取当前目标' );

} );

test( '急停后源的随动注入从停前值单调衰减，不能反而加速或拉回更快的气体', () => {

	assert.ok( C.CARRY_TAU >= 0.12 && C.CARRY_TAU <= 0.18, '默认随动衰减须在 0.12–0.18 s 内' );
	for ( const carry of [ 0, 0.5, 1 ] ) {

		const s = pullScene( { frame: { carry } } );
		s.setFrameMotion( [ - 3, 0, 0 ] );
		s.step( H );
		s.setFrameMotion( [ 0, 0, 0 ] );
		let last = 3 * carry;
		for ( let step = 1; step <= 27; step ++ ) {

			s.step( H );
			const pk = s.pack( H );
			const i = pk.nx >> 1, j = pk.ny >> 1, c = ( j * pk.nx + i ) * 2;
			const w = F.ellipseWeight( pk.sources[ 0 ], ( i + 0.5 ) * pk.dx, ( j + 0.5 ) * pk.dx );
			const a = C.SOURCE_PULL * H * w;
			const slow = forcesOnce( pk, [ 0, 0 ] ).out;
			const fraction = a + pk.pull[ 2 ] * ( 1 - Math.exp( - C.CARRY_RATE * H * Math.sqrt( w ) ) - a );
			const speed = - slow[ c ] / fraction;
			assert.ok( Math.abs( slow[ c ] ) <= Math.abs( pk.carryTarget[ 0 ] ) + 1e-6, '不超过当步低通目标' );
			assert.ok( speed >= 0 && speed <= last + 1e-6, `carry ${carry}, step ${step}: ${last} → ${speed}` );
			assert.ok( Math.abs( speed + pk.carryTarget[ 0 ] ) < 1e-6, '源与气团共享同一个目标' );
			assert.ok( Math.abs( slow[ c + 1 ] - a ) < 1e-6, '法向仍只受 jet 影响' );
			if ( pk.pull[ 2 ] === 1 ) assert.equal( forcesOnce( pk, [ - 5, 0 ] ).out[ c ], - 5 );
			last = speed;

		}
		assert.ok( last <= 3 * carry * Math.exp( - 0.45 / 0.18 ) + 1e-6, '停后 0.45 s 不再横喷' );

	}

	// 同速转顺风只改变相对风速，沿运动方向的传递仍按相同的局部厚度。
	const s = pullScene();
	s.setFrameMotion( [ - 3, 0, 0 ] );
	s.step( H );
	s.setAmbient( [ - 2, 0, 0 ] );
	s.step( H );
	const wind = s.pack( H );
	const i = wind.nx >> 1, j = wind.ny >> 1, c = ( j * wind.nx + i ) * 2;
	const w = F.ellipseWeight( wind.sources[ 0 ], ( i + 0.5 ) * wind.dx, ( j + 0.5 ) * wind.dx );
	const target = - 0.5 - Math.exp( - H / C.CARRY_TAU );
	assert.ok( Math.abs( forcesOnce( wind, [ 0, 0 ] ).out[ c ] - target * ( 1 - Math.exp( - C.CARRY_RATE * H * Math.sqrt( w ) ) ) ) < 1e-6, '转顺风时不能额外加速' );

} );

test( '顶部海绵只压入流与切向：出流的上升速度不压；入流、切向照压；侧边海绵照旧', () => {

	const s = new F.CpuSimCore( { size: [ 1, 1 ], tier: 'med', cellsPerM: 20, k: 1, channels: 'custom', vorticity: 0, sponge: 0.1,
		boundary: { left: 'open', right: 'wall', top: 'open', bottom: 'wall' } } );
	s.reset( 1 );
	const pk = s.pack( H );
	const mid = pk.nx >> 1, top = ( ( pk.ny - 1 ) * pk.nx + mid ) * 2, side = ( ( pk.ny >> 1 ) * pk.nx + 0 ) * 2; // 顶行中间格、左列中间格（离边半格）
	const wt = 1 - ( pk.dx / 2 ) / 0.1;
	assert.ok( wt > 0.5 && wt < 1, `顶行海绵权重 ${wt}` );
	const up = forcesOnce( pk, [ 0.3, 1.0 ] );
	assert.ok( Math.abs( up.out[ top + 1 ] - 1.0 ) < 1e-6, `出流上升速度不压：${up.out[ top + 1 ]}` );
	assert.ok( Math.abs( up.out[ top ] - 0.3 * ( 1 - wt ) ) < 1e-6, `切向照压：${up.out[ top ]}` );
	const down = forcesOnce( pk, [ 0.3, - 1.0 ] );
	assert.ok( Math.abs( down.out[ top + 1 ] - - 1.0 * ( 1 - wt ) ) < 1e-6, `入流照压：${down.out[ top + 1 ]}` );
	// 侧边（左开边）海绵照旧：法向出流（u < 0）与切向都压
	const ws = 1 - ( pk.dx / 2 ) / 0.1;
	const left = forcesOnce( pk, [ - 0.5, 0.4 ] );
	assert.ok( Math.abs( left.out[ side ] - - 0.5 * ( 1 - ws ) ) < 1e-6 && Math.abs( left.out[ side + 1 ] - 0.4 * ( 1 - ws ) ) < 1e-6, '侧边照旧' );

} );

test( 'low 档在 forces 里现算旋度做涡量约束（不加 pass）：与「先算旋度贴图」同一结果；passPlan 仍 12', () => {

	assert.ok( C.FLUID_TIERS.low.vorticity > 0 && C.FLUID_TIERS.low.curl === false, 'low 有涡量约束但没有旋度 pass' );
	assert.equal( C.passPlan( 'low' ).length, 12 );
	const s = new F.CpuSimCore( { size: [ 1, 1 ], tier: 'low', cellsPerM: 24, k: 1, channels: 'custom', boundary: walls } );
	s.reset( 2 );
	const pk = s.pack( H );
	assert.equal( pk.curl, false );
	assert.equal( pk.vorticity, C.FLUID_TIERS.low.vorticity );
	pk.noiseCurl = 0; // 只比涡量约束这一项
	const field = ( x, y ) => {

		const dx = x - 0.45, dy = y - 0.55, r2 = ( dx * dx + dy * dy ) / 0.02;
		return [ - dy * 3 * Math.exp( - r2 ), dx * 3 * Math.exp( - r2 ) ];

	};
	const inline = forcesOnce( pk, field );
	const curl = new Float32Array( pk.nx * pk.ny );
	F.passCurl( pk, inline.vel, curl );
	const ref = forcesOnce( Object.assign( {}, pk, { curl: true } ), field, curl );
	let mx = 0, dev = 0;
	for ( let c = 0; c < pk.nx * pk.ny * 2; c ++ ) {

		mx = Math.max( mx, Math.abs( inline.out[ c ] - ref.out[ c ] ) );
		dev = Math.max( dev, Math.abs( inline.out[ c ] - inline.vel[ c ] ) );

	}

	assert.ok( mx < 1e-5, `现算与贴图路径差 ${mx}` );
	assert.ok( dev > 1e-3, `涡量约束确实出力：${dev}` );

} );

/** D9 火盆 low（与 fluid.html showcase 'tuned' 同场景）：noise 可调，跑 steps 步。 */
function brazierLow( { noise = 0.45, steps = 150, hz } = {} ) {

	const o = { size: [ 2.0, 2.3 ], tier: 'low', channels: 'fire', low: { cellsPerM: 24 }, statics: [ { kind: 'cup', at: [ 0, 0, 0 ], R: 0.36, height: 0.5, wall: 0.04 } ],
		decay: { cool: 14.54 }, forces: { buoyancy: 8 } };
	if ( hz ) o.low.hz = hz;
	const s = new F.CpuSimCore( o );
	s.reset( 7 );
	s.setFrame( { origin: [ - 1.0, 0, 0 ], T: [ 1, 0, 0 ], B: [ 0, 1, 0 ], N: [ 0, 0, 1 ] } );
	for ( let k = 0; k < steps; k ++ ) {

		s.setSources( [ { at: [ 0, 0.42 ], r: [ 0.24, 0.07 ], fuel: 3, heat: 1.6, velocity: [ 0, 1.6 ], noise } ] );
		s.step( H );

	}

	return s;

}

test( 'low 档人字纹根因 ①：30 Hz 时源注入不再按步分层（源上方 0.65–0.95 m 中轴温度的按步横纹幅度 ≤ 0.008）', () => {

	const s = brazierLow( { noise: 0 } );
	const g = s.fluid.g, st = s.fluid.stateCur, ds = g.dx / g.k, c = g.sx >> 1;
	const col = [];
	for ( let J = 0; J < g.sy; J ++ ) {

		let a = 0;
		for ( let I = c - 2; I <= c + 2; I ++ ) a += st[ ( J * g.sx + I ) * 4 ];
		col.push( a / 5 );

	}

	// 去掉 7 像素滑动平均后的起伏（横纹波长 = 上升速度 × 步长 ≈ 0.08 m ≈ 4 个状态像素，落在这个高通里）
	const hp = col.map( ( v, J ) => {

		let a = 0, n = 0;
		for ( let k = - 3; k <= 3; k ++ ) if ( J + k >= 0 && J + k < col.length ) {

			a += col[ J + k ]; n ++;

		}

		return v - a / n;

	} );
	const J0 = Math.floor( 0.65 / ds ), J1 = Math.floor( 0.95 / ds );
	const seg = hp.slice( J0, J1 ), mean = seg.reduce( ( a, b ) => a + b, 0 ) / seg.length;
	const amp = Math.sqrt( seg.reduce( ( a, b ) => a + ( b - mean ) ** 2, 0 ) / seg.length );
	console.log( 'low 横纹幅度', amp.toFixed( 5 ) );
	assert.ok( amp <= 0.008, `按步横纹幅度 ${amp.toFixed( 4 )}（改前 ≈ 0.015–0.02：每步「注入 → 燃烧」按整数步数泵热，30 Hz 时一团气在源里只待 2–3 步）` );

} );

test( 'low 档管状根因 ②：有涡量约束后烟柱会摆（0.7–1.8 m 各行烟质心的标准差 ≥ 0.03 m；改前 ≈ 0.016，两壁笔直）', () => {

	const s = brazierLow();
	const g = s.fluid.g, st = s.fluid.stateCur, ds = g.dx / g.k;
	const cen = [];
	for ( let J = Math.floor( 0.7 / ds ); J < Math.floor( 1.8 / ds ); J ++ ) {

		let sw = 0, sx = 0;
		for ( let I = 0; I < g.sx; I ++ ) {

			const w = st[ ( J * g.sx + I ) * 4 + 2 ];
			sw += w; sx += w * ( ( I + 0.5 ) * ds - 1.0 );

		}

		if ( sw > 1e-6 ) cen.push( sx / sw );

	}

	const m = cen.reduce( ( a, b ) => a + b, 0 ) / cen.length;
	const sd = Math.sqrt( cen.reduce( ( a, b ) => a + ( b - m ) ** 2, 0 ) / cen.length );
	console.log( 'low 烟柱质心标准差', sd.toFixed( 4 ) );
	assert.ok( sd >= 0.03, `烟柱质心标准差 ${sd.toFixed( 4 )}` );

} );

test( 'B PlumeTracker 侧向扩散：热包络 = 气团位置 ± (出生时源半宽 + spread·√age)；spread 0 时只有源半宽', () => {

	const mk = ( spread ) => new C.PlumeTracker( { mix: 0, rise: 0, life: 2, hot: 1, spread } );
	const tr = mk( 0.1 );
	tr.emit( [ 0.3, 0 ], [ 0, 0 ], 1, 0, 0.08 );
	for ( let n = 0; n < 15; n ++ ) tr.step( H, [ 0, 0 ], [ 0, 0 ], { x0: - 5, x1: 5, y0: - 5, y1: 5 } );
	const e = tr.envelope( 0, 1, 0.3 ).env; // 包络总会并上源本身 [srcCenter ± rSrc]，这里源心放在气团处、rSrc 0
	const hw = 0.08 + 0.1 * Math.sqrt( 15 * H );
	assert.ok( Math.abs( e[ 0 ] - ( 0.3 - hw ) ) < 1e-6 && Math.abs( e[ 1 ] - ( 0.3 + hw ) ) < 1e-6, `包络 ${e}` );
	const t0 = mk( 0 );
	t0.emit( [ 0.3, 0 ], [ 0, 0 ], 1, 0, 0.08 );
	t0.step( H, [ 0, 0 ], [ 0, 0 ], { x0: - 5, x1: 5, y0: - 5, y1: 5 } );
	const e0 = t0.envelope( 0, 1, 0.3 ).env;
	assert.ok( Math.abs( e0[ 0 ] - 0.22 ) < 1e-6 && Math.abs( e0[ 1 ] - 0.38 ) < 1e-6, `spread 0：${e0}` );
	assert.equal( C.PLUME_DEFAULTS.spread, 0 );

} );

test( 'A AnchorDrift 放气团用同一个低通 carry 目标（急停后刚放的气团仍带随动速度），出生半宽 = 源半宽', () => {

	const d = new C.AnchorDrift( { anchorShift: { max: 0.38 }, plume: { mix: 4, rise: 0.6, life: 2, spread: 0.1 }, anchorU: 0.5 } );
	const edge = ( L ) => ( { open: true, bandM: 0.15 * L, spongeM: 0.06 * L } );
	const io = ( v ) => ( { A: [ 0, 0 ], Fe: [ v, 0 ], carry: 0.5, sources: [ { at: [ 0, 0.16 ], r: [ 0.08, 0.05 ], fuel: 3, heat: 1.6, velocity: [ 0, 1 ] } ], size: [ 1.4, 1.3 ],
		edges: { left: edge( 1.4 ), right: edge( 1.4 ), top: edge( 1.3 ), bottom: { open: false, bandM: 0, spongeM: 0 } } } );
	for ( let n = 0; n < 30; n ++ ) d.step( H, io( - 3 ) );
	d.step( H, io( 0 ) );
	const snap = d.tracker.snapshot(), PF = snap.length / d.tracker.count();
	const last = snap.slice( snap.length - PF );
	assert.ok( Math.abs( last[ 2 ] / Math.exp( - 4 * H ) - - 1.5 * Math.exp( - H / C.CARRY_TAU ) ) < 1e-6, `急停后第 1 步放的气团 u_T ${last[ 2 ]}` );
	assert.ok( Math.abs( last[ 8 ] - 0.08 ) < 1e-7, `出生半宽 ${last[ 8 ]}` );

} );

test( 'smokeHotMask 默认热区让位，稀薄冷烟保持通透，显式关闭恢复未遮罩的 α', () => {

	const base = 1 - Math.exp( - C.SMOKE_LOOK.kappa * 0.8 );
	assert.equal( C.smokeAlphaCpu( { soot: 0.8, T: 2 } ), 0 );
	assert.ok( Math.abs( C.smokeAlphaCpu( { soot: 0.8, T: 2, hotMask: 0 } ) - base ) < 1e-12 );
	assert.ok( C.smokeAlphaCpu( { soot: 0.1 } ) < 0.1 && base < 0.5, '薄烟与中等烟密度不过度遮挡背景' );
	const fa = C.smoothstep( C.FIRE_GLOW, C.FIRE_GLOW + 0.1, 0.33 );
	assert.ok( Math.abs( C.displayAlphaCpu( 0.33, 0.8 ) - ( 1 - ( 1 - base * ( 1 - fa ) ) * ( 1 - fa ) ) ) < 1e-12 );

} );

test( '随动动量传递：同一源内两次 60 Hz 等效一次 30 Hz', () => {

	const s = pullScene();
	s.setFrameMotion( [ - 3, 0, 0 ] );
	s.step( H );
	const pk = s.pack( H );
	const first = forcesOnce( pk, [ 0, 0 ] ).out;
	const second = forcesOnce( pk, ( x, y ) => [ first[ 2 * ( Math.floor( y / pk.dx ) * pk.nx + Math.floor( x / pk.dx ) ) ], 0 ] ).out;
	const low = forcesOnce( s.pack( 2 * H ), [ 0, 0 ] ).out;
	let diff = 0, peak = 0;
	for ( let i = 0; i < low.length; i += 2 ) {

		diff = Math.max( diff, Math.abs( second[ i ] - low[ i ] ) );
		peak = Math.max( peak, Math.abs( first[ i ] ) );

	}
	console.log( 'carry dt', { diff, peak } );
	assert.ok( diff < 1e-6 && peak > 0 && peak < 1.5 );

} );

test( '顶边侵蚀参数由状态与接力共用，侧边沿用全局值，封闭顶边禁用', () => {

	const exit = { band: 0.12, rate: 9, top: { band: 0.15, rate: 24 } };
	for ( const top of [ 'open', 'wall' ] ) {

		const s = pullScene( { exit, boundary: { ...walls, top, left: 'open' } } );
		const e = s.pack( H ).edges;
		assert.equal( e.left.bandM, 0.12 );
		assert.equal( e.left.rate, 9 );
		assert.equal( e.top.bandM, top === 'open' ? 0.15 : 0 );
		assert.equal( e.top.rate, top === 'open' ? 24 : 0 );
		assert.equal( C.exitWeight( 0.16, e.top.bandM, e.top.spongeM ), 0 );

	}

} );

test( '随动气团横向速度向移动空气的随动分量松弛，急停立即恢复自由衰减', () => {

	const p = new C.PlumeTracker( { mix: 4, rise: 0.6, life: 2 } );
	const bounds = { x0: - 1, x1: 1, y0: 0, y1: 2 };
	p.emit( [ 0, 0.2 ], [ - 1.5, 1 ] );
	p.step( H, [ 0, 0 ], [ - 3, 0 ], bounds, null, null, 0.5 );
	assert.equal( p.buf[ 2 ], - 1.5 );
	p.step( H, [ 0, 0 ], [ 0, 0 ], bounds, null, null, 0.5 );
	assert.ok( Math.abs( p.buf[ 2 ] + 1.5 * Math.exp( - 4 * H ) ) < 1e-6 );

} );

test( '开放顶边带内按列侵蚀，带外及封闭边不损失标量', () => {

	function run( top, noise ) {

		const s = pullScene( { boundary: { ...walls, top }, exit: { rate: 6, noise: 0, top: { band: 0.15, noise } } } );
		const pk = s.pack( H ), { sx, sy, nx, ny } = pk;
		const st = new Float32Array( sx * sy * 4 ).fill( 1 ), out = new Float32Array( st.length );
		const obs = new Float32Array( nx * ny * 4 ).fill( 10 );
		F.passAdvectState( pk, st, new Float32Array( nx * ny * 2 ), obs, out );
		return out.filter( ( _, i ) => i % 4 === 2 );

	}
	const closed = run( 'wall', 0.9 ), flat = run( 'open', 0 ), noisy = run( 'open', 0.9 );
	const size = Math.sqrt( closed.length );
	const row = ( field, j ) => field.slice( j * size, ( j + 1 ) * size );
	for ( let j = 0; j < size; j ++ ) {

		if ( ( j + 0.5 ) / size <= 0.85 ) assert.deepEqual( row( noisy, j ), row( closed, j ) );

	}
	assert.deepEqual( closed, run( 'wall', 0 ) );
	const band = row( noisy, Math.floor( size * 0.9 ) );
	assert.ok( Math.max( ...band ) - Math.min( ...band ) > 0.01 );
	assert.notDeepEqual( noisy, flat );

} );
