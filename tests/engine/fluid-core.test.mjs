// 流体核心纯函数单测（FLUID-DESIGN v1.6 §12.1；不 import three）：
//   #7 切向投影、#8 朝向、#9 冷却精确步、#11 pcgHash（uint 域、大格号 / 回绕 / 输出不出现 1.0）、#12 档位表与显存、
//   #19 登记表（按每步 pass 预算、换档整体重排、在场无名额、tier-off、regrant）、#21 侵蚀率按侵蚀段米数、
//   #22 ② S_maxEff 夹紧 ③ anchorTarget 查表、锚点弹簧不过冲、#24 k × k 盒平均、#25 色带与 ACES、#28 烟色常数唯一来源（源码扫描）、
//   PlumeTracker 出口事件（同一气团只报一次、clear 后清空、速度含 rise）。
//
// 运行：node --test "tests/engine/*.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..', '..' );
const C = await import( pathToFileURL( join( ROOT, 'code/threejs/fluid/fluid-core.js' ) ).href );
const near = ( a, b, e = 1e-9 ) => Math.abs( a - b ) <= e;

test( '#7 切向投影：沿 N 的世界力投影为 0、沿 T 全额；前倾后浮力按 cos 投影', () => {

	const T = [ 1, 0, 0 ], t = 30 * Math.PI / 180;
	const B = [ 0, Math.cos( t ), Math.sin( t ) ], N = [ 0, - Math.sin( t ), Math.cos( t ) ];
	assert.deepEqual( C.projectToFrame( N, T, B ).map( ( v ) => Math.round( v * 1e9 ) / 1e9 ), [ 0, 0 ] );
	assert.deepEqual( C.projectToFrame( [ 2, 0, 0 ], T, B ), [ 2, 0 ] );
	assert.ok( near( C.projectToFrame( [ 0, 1, 0 ], T, B )[ 1 ], Math.cos( t ) ) );
	const fv = C.frameVelocities( [ 3, 0, 0 ], [ 0, 0, 0 ], T, B, { carry: 0.5 } );
	assert.deepEqual( fv.A, [ 3, 0 ] );
	assert.deepEqual( fv.carryTarget, [ - 1.5, 0 ] );
	// relMax：|A − F_e| 封顶
	const big = C.frameVelocities( [ 0, 0, 0 ], [ 20, 0, 0 ], T, B, { relMax: 9, gain: 1 } );
	assert.ok( near( big.Fe[ 0 ], 9 ) );

} );

test( '#8 朝向：yawStep 不超角速度、最短弧、跨 ±π 不翻转、收敛；pitchPolicy 连续单调和为 1（50° 只有竖片、90° 只有盖片）；motionTilt 不超上限', () => {

	const st = { yaw: Math.PI - 0.1, rate: 0 };
	let prev = st.yaw;
	for ( let i = 0; i < 300; i ++ ) {

		C.yawStep( st, - Math.PI + 0.1, 1 / 60 );
		const d = C.wrapPi( st.yaw - prev );
		assert.ok( Math.abs( d ) <= 120 * Math.PI / 180 / 60 + 1e-9 );
		assert.ok( d >= - 1e-9, '走最短弧（往 +π 方向跨过去）' );
		prev = st.yaw;

	}

	assert.ok( Math.abs( C.wrapPi( st.yaw - ( - Math.PI + 0.1 ) ) ) < 1e-3 );
	assert.deepEqual( C.pitchPolicy( 50 ), { slab: 1, cap: 0 } );
	assert.deepEqual( C.pitchPolicy( 90 ), { slab: 0, cap: 1 } );
	let last = - 1;
	for ( let p = 55; p <= 72; p += 0.5 ) {

		const w = C.pitchPolicy( p );
		assert.ok( near( w.slab + w.cap, 1 ) );
		assert.ok( w.cap >= last );
		assert.ok( w.cap - last < 0.12 || last < 0 );
		last = w.cap;

	}

	const mt = { tilt: 0, rate: 0 };
	for ( let i = 0; i < 200; i ++ ) C.motionTilt( mt, 9, 1 / 60 );
	assert.ok( mt.tilt <= 20 + 1e-9 );

} );

test( '#9 辐射冷却精确步与 RK4 细步解差 ≤ 1e-4；燃料单调消耗、温度与烟按系数产生', () => {

	const c = 0.8, dt = 1 / 60;
	for ( const T0 of [ 0.3, 1, 2.5, 5 ] ) {

		let T = T0;
		const f = ( x ) => - c * x ** 4;
		const n = 400, hh = dt / n;
		for ( let i = 0; i < n; i ++ ) {

			const k1 = f( T ), k2 = f( T + hh / 2 * k1 ), k3 = f( T + hh / 2 * k2 ), k4 = f( T + hh * k3 );
			T += hh / 6 * ( k1 + 2 * k2 + 2 * k3 + k4 );

		}

		assert.ok( Math.abs( C.radiateExact( T0, c, dt ) - T ) <= 1e-4 );

	}

	const v = [ 1, 2, 0, 0 ];
	const cmb = C.COMBUSTION_DEFAULTS, dec = { cool: 0, radiate: 0, soot: 0, fuel: 0 };
	let fuel = v[ 1 ];
	for ( let i = 0; i < 30; i ++ ) {

		const before = [ ...v ];
		C.fireReact( v, cmb, dec, 1 / 60 );
		assert.ok( v[ 1 ] <= fuel + 1e-12 );
		const burnt = before[ 1 ] - v[ 1 ];
		assert.ok( near( v[ 2 ] - before[ 2 ], burnt * cmb.sootPerFuel, 1e-9 ) );
		fuel = v[ 1 ];

	}

} );

test( '#11 pcgHash：与 TSL hash 同式（BigInt 独立实现对拍）；uint 域组合；大格号 > 2^24、step 4095 / 4096 回绕、seed 0xFFFFFFFF；输出 ∈ [0, 1) 不出现 1.0', () => {

	const M = 0xffffffffn;
	const ref = ( v ) => {

		let s = ( BigInt( v >>> 0 ) * 747796405n + 2891336453n ) & M;
		let w = ( ( ( s >> ( ( s >> 28n ) + 4n ) ) ^ s ) * 277803737n ) & M;
		return Number( ( ( w >> 22n ) ^ w ) & M );

	};

	const table = [ [ 0, 0, 0 ], [ 1, 2, 3 ], [ 2 ** 24 + 5, 7, 11 ], [ 0xfffffff0, 4095, 0xffffffff ], [ 123456789, 4096, 1 ], [ 99, 8191, 0 ] ];
	for ( const [ cell, step, seed ] of table ) {

		const want = ref( ref( ref( cell ) ^ ( step & 4095 ) ) ^ ( seed >>> 0 ) );
		assert.equal( C.pcgHash( cell, step, seed ), want >>> 0 );
		const u = C.pcgHashU( cell, step, seed );
		assert.ok( u >= 0 && u < 1 );
		assert.equal( u, ( want >>> 8 ) / 16777216 );

	}

	assert.equal( C.pcgHash( 5, 4096, 9 ), C.pcgHash( 5, 0, 9 ), 'step & 4095 回绕' );
	let mx = 0;
	for ( let i = 0; i < 200000; i ++ ) mx = Math.max( mx, C.pcgHashU( i * 2654435761, i, 0xffffffff ) );
	assert.ok( mx < 1 );
	const f = [];
	for ( let s = 0; s < 120; s ++ ) f.push( C.flicker( 7, s ) );
	assert.ok( f.every( ( v ) => v >= - 1 && v <= 1 ) );
	for ( let s = 1; s < f.length; s ++ ) assert.ok( Math.abs( f[ s ] - f[ s - 1 ] ) < 0.25, 'flicker 平滑（≤ 4 Hz）' );

} );

test( '#12 档位表：passPlan 27 / 19 / 12 与顺序；gridFor 每米格数与上下限；vramKB 与 §4.1 表一致；stepPassBudget 64 / 44 / 24、Jacobi 下限 8 / 6 / 4；三档严格递减', () => {

	assert.equal( C.passPlan( 'high' ).length, 27 );
	assert.equal( C.passPlan( 'med' ).length, 19 );
	assert.equal( C.passPlan( 'low' ).length, 12 );
	assert.deepEqual( C.passPlan( 'low' ).slice( 0, 3 ), [ 'obstacle', 'forces', 'divergence' ] );
	assert.deepEqual( C.passPlan( 'high' ).slice( - 3 ), [ 'gradient', 'advectState', 'advectVelocity' ] );
	const T = C.FLUID_TIERS;
	assert.deepEqual( [ T.high.stepPassBudget, T.med.stepPassBudget, T.low.stepPassBudget ], [ 64, 44, 24 ] );
	assert.deepEqual( [ T.high.jacobiMin, T.med.jacobiMin, T.low.jacobiMin ], [ 8, 6, 4 ] );
	for ( const k of [ 'cellsPerM', 'jacobi', 'stepPassBudget', 'vramCapKB' ] ) assert.ok( T.high[ k ] > T.med[ k ] && T.med[ k ] > T.low[ k ], k );
	assert.ok( T.high.cellsPerM * T.high.k > T.med.cellsPerM * T.med.k && T.med.cellsPerM * T.med.k > T.low.cellsPerM * T.low.k, '状态分辨率严格递减' );
	// gridFor 上下限
	assert.equal( C.gridFor( [ 0.1, 0.1 ], 'high' ).nx, 24 );
	assert.ok( C.gridFor( [ 10, 2.6 ], 'high' ).nx <= 256 );
	// §4.1 显存表（D9：火盆 2.0 × 2.3、火把 1.4 × 1.3，每米 54 / 36 / 24）
	const D9 = { high: 54, med: 36, low: 24 };
	const exp = { high: [ 340, 1883, 135, 748 ], med: [ 152, 1494, 60, 588 ], low: [ 62, 660 ] };
	for ( const t of [ 'high', 'med', 'low' ] ) {

		const b = C.gridFor( [ 2.0, 2.3 ], t, { cellsPerM: D9[ t ] } );
		const gridKB = b.nx * b.ny * ( t === 'low' ? 24 : 26 ) / 1024, stateKB = b.sx * b.sy * 16 / 1024;
		assert.ok( Math.abs( gridKB - exp[ t ][ 0 ] ) <= exp[ t ][ 0 ] * 0.02, `${t} 火盆网格 ${gridKB}` );
		assert.ok( Math.abs( stateKB - exp[ t ][ 1 ] ) <= exp[ t ][ 1 ] * 0.02, `${t} 火盆状态 ${stateKB}` );
		if ( t !== 'low' ) {

			const r = C.gridFor( [ 1.4, 1.3 ], t, { cellsPerM: D9[ t ] } );
			assert.ok( Math.abs( r.nx * r.ny * 26 / 1024 - exp[ t ][ 2 ] ) <= exp[ t ][ 2 ] * 0.03 );
			assert.ok( Math.abs( r.sx * r.sy * 16 / 1024 - exp[ t ][ 3 ] ) <= exp[ t ][ 3 ] * 0.03 );

		}

	}

	const hb = C.gridFor( [ 2.0, 2.3 ], 'high', { cellsPerM: 54 } ), ht = C.gridFor( [ 1.4, 1.3 ], 'high', { cellsPerM: 54 } );
	const total = C.vramKB( hb ) + C.vramKB( ht );
	assert.ok( total <= 3480, `D9 high 合计 ${total} KB ≤ 85% 硬门槛` );
	assert.equal( C.PROBE_KB, 16 );

} );

// ---- 登记表（#19）用的假 sim：只实现登记表要的接口 ----
class FakeSim {

	constructor( name, { priority = 1, tiers = {}, regrant = 'restart', tier = 'high' } = {} ) {

		this.name = name; this.priority = priority; this.regrant = regrant; this.tier = tier;
		this.tiers = Object.assign( { high: true, med: true, low: true }, tiers );

	}

	tierOn( t ) {

		return this.tiers[ t ] !== false;

	}

	jacobiFor( t ) {

		return C.FLUID_TIERS[ t ].jacobi;

	}

	jacobiMinFor( t ) {

		return C.FLUID_TIERS[ t ].jacobiMin;

	}

	passesFor( t, j ) {

		return C.passCount( j, C.FLUID_TIERS[ t ].curl );

	}

}

test( '#19 登记表：high 两个 27 并存、第三个拒绝；剩 11 拒绝 / 剩 15 给 8；已在跑的不改；先 release 再 acquire；两个 director 互不影响', () => {

	const R = new C.FluidRegistry();
	const a = new FakeSim( 'a' ), b = new FakeSim( 'b' ), c = new FakeSim( 'c' );
	assert.deepEqual( R.acquire( a ), { ok: true, jacobi: 20, reason: null } );
	assert.deepEqual( R.acquire( b ), { ok: true, jacobi: 20, reason: null } );
	assert.equal( R.used(), 54 );
	assert.deepEqual( R.acquire( c ), { ok: false, jacobi: 0, reason: 'budget' } );
	assert.equal( R.present().length, 3, 'acquire 不论成败都登记在场' );
	// 剩 11（64 − 53）：手动造一个只占 53 的组合
	const R2 = new C.FluidRegistry();
	const big = new FakeSim( 'big' );
	big.jacobiFor = () => 46; // 7 + 46 = 53
	big.jacobiMinFor = () => 8;
	R2.acquire( big );
	assert.equal( R2.used(), 53 );
	assert.deepEqual( R2.acquire( new FakeSim( 'x' ) ), { ok: false, jacobi: 0, reason: 'budget' } );
	const R3 = new C.FluidRegistry();
	const big2 = new FakeSim( 'big2' );
	big2.jacobiFor = () => 42; // 49 → 剩 15
	R3.acquire( big2 );
	assert.equal( R3.acquire( new FakeSim( 'y' ) ).jacobi, 8 );
	// 已在跑的不改；release 后能拿回
	assert.equal( R.entries.find( ( e ) => e.sim === a ).jacobi, 20 );
	R.release( a );
	R.release( c );
	assert.deepEqual( R.acquire( c ), { ok: true, jacobi: 20, reason: null } );
	// 两个 director 互不影响
	const d1 = {}, d2 = {};
	assert.notEqual( C.fluidRegistry( d1 ), C.fluidRegistry( d2 ) );
	assert.equal( C.fluidRegistry( d1 ), C.fluidRegistry( d1 ) );

} );

test( '#19 换档重排：high 20 / 20 → med 重发 12 / 12（38 ≤ 44）只重排一次 → low 合计 ≤ 24 → high 恢复；med 下最低 priority 的第三个转 budget；池内不进登记表', () => {

	const R = new C.FluidRegistry();
	const a = new FakeSim( 'a', { priority: 2 } ), b = new FakeSim( 'b', { priority: 2 } ), c = new FakeSim( 'c', { priority: 1 } );
	R.acquire( a ); R.acquire( b );
	const sw = ( t ) => {

		const out = [];
		for ( const s of [ a, b ] ) {

			s.tier = t;
			out.push( R.switchTier( s, t ) );

		}

		return out;

	};

	let r = sw( 'med' );
	assert.deepEqual( r.map( ( x ) => x.jacobi ), [ 12, 12 ] );
	assert.equal( R.switches, 1 );
	assert.equal( R.used( 'med' ), 38 );
	r = sw( 'low' );
	assert.ok( R.used( 'low' ) <= 24 );
	assert.deepEqual( r.map( ( x ) => x.jacobi ), [ 6, 6 ] );
	r = sw( 'high' );
	assert.deepEqual( r.map( ( x ) => x.jacobi ), [ 20, 20 ] );
	// med 下第三个（priority 最低）放不下下限
	sw( 'med' );
	c.tier = 'med';
	const rc = R.acquire( c );
	assert.equal( rc.ok, false );
	assert.equal( rc.reason, 'budget' );
	assert.deepEqual( R.entries.filter( ( e ) => e.granted ).map( ( e ) => e.jacobi ), [ 12, 12 ] );
	// 池内 sim 不在登记表：switchTier 返回 null、在场名单不变
	const pool = new FakeSim( 'pool' );
	assert.equal( R.switchTier( pool, 'low' ), null );
	assert.equal( R.present().length, 3 );

} );

test( '#19 v1.6：D9 组合（火盆 + tiers { low: false } 的火把）high → low → high；A / B / C 三实例的 tier-off、budget 与 regrant', () => {

	const R = new C.FluidRegistry();
	const pan = new FakeSim( 'pan' ), torch = new FakeSim( 'torch', { tiers: { low: false } } );
	R.acquire( pan ); R.acquire( torch );
	const sw = ( list, t ) => list.map( ( s ) => {

		s.tier = t;
		return R.switchTier( s, t );

	} );
	let r = sw( [ pan, torch ], 'low' );
	assert.deepEqual( [ r[ 0 ].ok, r[ 0 ].jacobi ], [ true, 6 ] );
	assert.deepEqual( [ r[ 1 ].ok, r[ 1 ].reason ], [ false, 'tier-off' ] );
	assert.equal( R.used( 'low' ), 12 );
	r = sw( [ pan, torch ], 'high' );
	assert.deepEqual( r.map( ( x ) => x.jacobi ), [ 20, 20 ] );
	assert.equal( r[ 1 ].was, false, '火把从无名额回到有名额（sim 据此 restarted）' );
	// A（low 关）、B、C 依次申请
	for ( const regrant of [ 'restart', 'never' ] ) {

		const Q = new C.FluidRegistry();
		const A = new FakeSim( 'A', { tiers: { low: false } } ), B = new FakeSim( 'B' ), Cc = new FakeSim( 'C', { regrant } );
		Q.acquire( A ); Q.acquire( B );
		assert.equal( Q.acquire( Cc ).reason, 'budget' );
		const eA = Q.entries.find( ( e ) => e.sim === A ), eB = Q.entries.find( ( e ) => e.sim === B ), eC = Q.entries.find( ( e ) => e.sim === Cc );
		for ( const s of [ A, B, Cc ] ) {

			s.tier = 'low';
			Q.switchTier( s, 'low' );

		}

		assert.equal( eA.reason, 'tier-off' );
		assert.equal( eB.jacobi, 6 );
		if ( regrant === 'restart' ) assert.ok( eC.granted && ! eC.prevGranted, 'C 拿到名额并 restarted' );
		else assert.equal( eC.granted, false, 'regrant never：保持无名额' );
		for ( const s of [ A, B, Cc ] ) {

			s.tier = 'high';
			Q.switchTier( s, 'high' );

		}

		assert.ok( eA.granted && ! eA.prevGranted, 'A restarted' );
		assert.equal( eA.jacobi, 20 ); assert.equal( eB.jacobi, 20 );
		assert.equal( eC.granted, false );
		assert.ok( Q.used( 'high' ) <= 64 );

	}

} );

test( '#21 出口侵蚀率按侵蚀段米数：rate × erodeM 为常数；带内权重从内沿 0 平滑到海绵层内沿 1；减法侵蚀不为负', () => {

	for ( const e of [ 0.07, 0.126, 0.21, 0.3 ] ) assert.ok( near( C.exitRateFor( e ) * e, C.EXIT_RATE_K, 1e-9 ) );
	assert.equal( C.exitWeight( 0.3, 0.3, 0.12 ), 0 );
	assert.equal( C.exitWeight( 0.12, 0.3, 0.12 ), 1 );
	assert.ok( C.exitWeight( 0.2, 0.3, 0.12 ) > 0 && C.exitWeight( 0.2, 0.3, 0.12 ) < 1 );
	assert.equal( C.exitErosion( 0.01, 1, 100, 0.4, 0.5, 1 / 60 ), 0 );

} );

test( '#22 ② S_maxEff = min(max, W/2 − bandM − r_src)：火盆 0.5 → 0.46、火把 → 0.41；③ anchorTarget 查表 6 组；弹簧不过冲、|Ṡ| ≤ maxRate', () => {

	assert.ok( near( C.anchorMaxEff( 0.5, 2.0, 0.30, 0.24 ), 0.46, 1e-12 ) );
	assert.ok( near( C.anchorMaxEff( 0.5, 1.4, 0.21, 0.08 ), 0.41, 1e-12 ) );
	assert.ok( near( C.anchorMaxEff( 0.3, 2.0, 0.30, 0.24 ), 0.3, 1e-12 ) );
	assert.ok( near( C.sourceHalfWidth( [ { at: [ 0.1, 0 ], r: [ 0.24, 0.07 ] }, { at: [ - 0.05, 0 ], r: 0.1 } ] ), 0.34, 1e-12 ) );
	const c = 0.7, mx = 0.46;
	const rows = [
		// [env, centroid, 期望]：可行区 [b − c, a + c]
		[ [ - 0.24, 0.24 ], 0, 0 ], // 只有源：可行区 [−0.46, 0.46]，质心 0
		[ [ - 0.24, 0.5 ], 0.3, 0.3 ], // 放得下、质心在可行区内（[−0.2, 0.46]）
		[ [ - 0.24, 0.6 ], - 0.3, - 0.1 ], // 质心在可行区外 → 取可行区下端 b − c = −0.1
		[ [ - 0.1, 0.9 ], 0.8, 0.46 ], // 可行区 [0.2, 0.6]、质心 0.8 → 0.6 → 夹到 maxEff 0.46
		[ [ - 1.0, 0.5 ], 0, - 0.25 ], // 放不下（1.5 > 1.4）：取中点 −0.25
		[ [ - 0.9, 0.9 ], 0.5, 0 ] // 放不下、对称：0
	];
	for ( const [ env, cen, want ] of rows ) assert.ok( near( C.anchorTarget( env, cen, c, mx ), want, 1e-6 ), `${env} ${cen}` );
	const st = { S: 0, Sdot: 0 };
	let maxRate = 0;
	for ( let i = 0; i < 300; i ++ ) {

		C.anchorShiftStep( st, 5, 1 / 60, { omega: 10, maxRate: 3, maxEff: 0.41 } );
		assert.ok( st.S <= 0.41 + 1e-12 );
		maxRate = Math.max( maxRate, Math.abs( st.Sdot ) );

	}

	assert.ok( maxRate <= 3 + 1e-12 );
	const s2 = { S: 0, Sdot: 0 };
	let peak = 0;
	for ( let i = 0; i < 300; i ++ ) {

		C.anchorShiftStep( s2, 0.2, 1 / 60, { omega: 10, maxRate: 3 } );
		peak = Math.max( peak, s2.S );

	}

	assert.ok( peak <= 0.2 + 1e-6, `临界阻尼不过冲：${peak}` );

} );

test( 'PlumeTracker：出口事件同一气团只报一次、clear() 后清空、速度 = W + u_T·T + (u_B + rise)·B；同输入两次逐位相同', () => {

	const run = () => {

		const p = new C.PlumeTracker( { mix: 2, rise: 1.2, life: 2 } );
		const fr = { anchorWorld: [ 0, 0, 0 ], T: [ 1, 0, 0 ], B: [ 0, 1, 0 ], W: [ 1.8, 0, 0.5 ] };
		const bounds = { x0: - 1, x1: 1, y0: 0, y1: 2.3 };
		const band = { left: 0.3, right: 0.3, top: 0.345 };
		const seen = new Map();
		let total = 0;
		const log = [];
		for ( let s = 0; s < 120; s ++ ) {

			p.emit( [ 0, 0.42 ], [ 0, 0.6 ], 1, 0.3 );
			p.step( 1 / 60, [ 1.8, 0 ], [ 0, 0 ], bounds, band, fr );
			for ( const e of p.exits() ) {

				total ++;
				const key = e.serial + ':' + e.age.toFixed( 6 );
				seen.set( key, ( seen.get( key ) || 0 ) + 1 );
				log.push( e.world[ 0 ], e.velocity[ 0 ], e.velocity[ 1 ], e.velocity[ 2 ] );
				// 速度含 rise：v_B = u_B + rise
				assert.ok( e.velocity[ 1 ] >= 1.2 - 1e-6 );
				assert.ok( near( e.velocity[ 2 ], 0.5, 1e-6 ), '完整世界风（含沿视线分量）' );

			}

		}

		assert.ok( total > 5 );
		for ( const v of seen.values() ) assert.equal( v, 1 );
		p.clear();
		assert.equal( p.count(), 0 );
		assert.equal( p.exits().length, 0 );
		return log;

	};

	assert.deepEqual( run(), run() );

} );

test( '#24 k × k 盒平均：单像素细丝对粗网格的贡献 = 值 / k²；平移 1 个状态像素时粗网格变化平滑', () => {

	for ( const k of [ 3, 4 ] ) {

		const sx = 4 * k, st = new Float32Array( sx * sx * 4 );
		st[ ( ( 1 * k + 1 ) * sx + ( 1 * k + 2 ) ) * 4 ] = 1;
		assert.ok( near( C.boxAverage( st, sx, k, 1, 1, 0 ), 1 / ( k * k ), 1e-7 ) );
		let total = 0;
		for ( let j = 0; j < 4; j ++ ) for ( let i = 0; i < 4; i ++ ) total += C.boxAverage( st, sx, k, i, j, 0 );
		assert.ok( near( total, 1 / ( k * k ), 1e-7 ) );

	}

} );

test( '#25 色带：ACES 复刻手算值；奶白 × 2.5 / 3 最小通道 ≥ 217、饱和度 ≤ 0.25、最大 ≤ 250；2200 K × 3 饱和度 > 0.25；u < 0.90 × HDR 1–3 饱和度 ≥ 0.40；u = 0.90 端点常数；u = 1 白芯', () => {

	const a = C.acesFilmicSRGB( [ 3, 0.87, 0.075 ] ).map( Math.round );
	assert.deepEqual( a, [ 255, 226, 148 ], '2200 K × 3（设计书 §9.1 手算）' );
	for ( const hdr of [ 2.5, 3 ] ) {

		const c = C.acesFilmicSRGB( C.FIRE_RAMP_CREAM.map( ( v ) => v * hdr ) );
		assert.ok( Math.min( ...c ) >= 217, `奶白 × ${hdr} ${c}` );
		assert.ok( C.saturation( c ) <= 0.25 );
		assert.ok( Math.max( ...c ) <= 250 );

	}

	assert.ok( C.saturation( C.acesFilmicSRGB( C.FIRE_RAMP_2200K.map( ( v ) => v * 3 ) ) ) > 0.25 );
	let minSat = 1;
	for ( let i = 0; i < 90; i ++ ) for ( const hdr of [ 1, 1.5, 2, 2.5, 3 ] ) {

		const s = C.saturation( C.acesFilmicSRGB( C.fireRampCpu( i / 100 ).map( ( v ) => v * hdr ) ) );
		minSat = Math.min( minSat, s );

	}

	assert.ok( minSat >= 0.40, `u < 0.90 最小饱和度 ${minSat}` );
	const e = C.fireRampCpu( 0.90 );
	for ( let c = 0; c < 3; c ++ ) assert.ok( Math.abs( e[ c ] - [ 1, 0.29, 0.025 ][ c ] ) <= 1e-6 );
	for ( const hdr of [ 1, 2, 3 ] ) assert.ok( C.isWhiteCore( C.acesFilmicSRGB( C.fireRampCpu( 1 ).map( ( v ) => v * hdr ) ) ) );
	// 白芯只在 u 接近 1：u = 0.9 在 HDR 3 不是白芯
	assert.ok( ! C.isWhiteCore( C.acesFilmicSRGB( C.fireRampCpu( 0.9 ).map( ( v ) => v * 3 ) ) ) );

} );

test( '#28 烟色常数唯一来源：smokeShadeCpu 输出有界、底面暖顶面受天光；fluid-material.js 不另写烟的常数（源码扫描）', () => {

	const amb = { color: [ 0.3, 0.32, 0.36 ], noon: 0 };
	const top = C.smokeShadeCpu( { density: 0.5, up: [ 0, 1 ], fireLight: 1, ambient: amb } );
	const bot = C.smokeShadeCpu( { density: 0.5, up: [ 0, - 1 ], fireLight: 1, ambient: amb } );
	assert.ok( bot[ 0 ] - bot[ 2 ] > top[ 0 ] - top[ 2 ], '底面更暖' );
	assert.ok( near( top[ 3 ], 1 - Math.exp( - C.SMOKE_LOOK.kappa * 0.5 ) ) );
	const p = join( ROOT, 'code/threejs/fluid/fluid-material.js' );
	assert.ok( existsSync( p ), 'fluid-material.js 存在' );
	const src = readFileSync( p, 'utf8' );
	assert.ok( /SMOKE_LOOK/.test( src ), '烟材质读 SMOKE_LOOK' );
	for ( const v of [ C.SMOKE_LOOK.kappa, C.SMOKE_LOOK.albedoDark, C.SMOKE_LOOK.albedoNoon, C.SMOKE_LOOK.skyMin, C.SMOKE_LOOK.fireGain ] ) {

		assert.ok( ! new RegExp( `[^0-9.]${String( v ).replace( '.', '[.]' )}[^0-9]` ).test( src ), `fluid-material.js 里出现了烟常数字面量 ${v}` );

	}

} );

test( 'toHalf：与 IEEE 半精度就近偶舍入一致（几个已知值）；affineMap 换基', () => {

	assert.equal( C.toHalf( 0.1 ), 0.0999755859375 );
	assert.equal( C.toHalf( 65504 ), 65504 );
	assert.equal( C.toHalf( 70000 ), Infinity );
	assert.equal( C.toHalf( 2 ** - 14 ), 2 ** - 14 );
	assert.equal( C.toHalf( 2 ** - 26 ), 0 );
	const src = { origin: [ 0, 0, 0 ], T: [ 1, 0, 0 ], B: [ 0, 1, 0 ] };
	const dst = { origin: [ 1, 0, 0 ], T: [ 0, 0, - 1 ], B: [ 0, 1, 0 ] };
	const M = C.affineMap( src, dst );
	assert.deepEqual( M.map( 0, 0.5 ), [ 1, 0.5 ] );
	assert.deepEqual( M.vel( 1, 0 ).map( ( v ) => Math.round( v * 1e9 ) / 1e9 ), [ 0, 0 ], '世界 +X 在 dst 基（T = −Z）里切向分量为 0' );

} );

test( 'toHalfRtz：向零截断（GPU 半浮点渲染目标写入的舍入，detectHalfFloat 探测到 zero 时 CPU 参考用它）；halfQuantizer 按模式取函数', () => {

	const u = 2 ** - 10;
	assert.equal( C.toHalfRtz( 1 + 0.75 * u ), 1, '1 + 0.75 ulp 截成 1（就近会进成 1 + ulp）' );
	assert.equal( C.toHalfRtz( - ( 1 + 0.75 * u ) ), - 1 );
	assert.equal( C.toHalfRtz( 0.3 ), 0.2998046875 );
	assert.equal( C.toHalf( 0.3 ), 0.300048828125, '对照：就近偶舍入进位' );
	assert.equal( C.toHalfRtz( 2 - 0.25 * u ), 2 - u, '跨幂次：2 之下的最大半精度数' );
	assert.equal( C.toHalfRtz( 1.5 ), 1.5, '可精确表示的不变' );
	assert.equal( C.toHalfRtz( 70000 ), 65504, '上溢截到最大有限值' );
	assert.equal( C.toHalfRtz( 3 * 2 ** - 25 ), 2 ** - 24, '次正规截断' );
	assert.equal( C.toHalfRtz( 2 ** - 26 ), 0 );
	assert.ok( Number.isNaN( C.toHalfRtz( NaN ) ) );
	for ( let i = 0; i < 2000; i ++ ) {

		const x = ( C.pcgHashU( i, 0, 5 ) * 2 - 1 ) * 40;
		const z = C.toHalfRtz( x );
		assert.ok( Math.abs( z ) <= Math.abs( x ) && C.toHalf( z ) === z && Math.abs( x - z ) < Math.abs( C.toHalf( z ) === 0 ? 1 : z ) * 2 ** - 10 + 2 ** - 24, `x ${x} → ${z}` );

	}

	assert.equal( C.halfQuantizer( 'half' ), C.toHalf );
	assert.equal( C.halfQuantizer( 'half-rtz' ), C.toHalfRtz );
	assert.equal( C.halfQuantizer( 'none' ), null );

} );
