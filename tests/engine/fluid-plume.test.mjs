// 气团运动学与锚点漂移（FLUID-DESIGN v1.6 §12.1 #22 ④、#27；不 import three）。
//   #22 ④ 脚本行为（AnchorDrift = PlumeTracker + anchorTarget + 临界阻尼弹簧，用 PLUME_FIT 的 mix / rise）：静止无风 S → 0；横扫段 S 朝拖尾侧；
//         横扫急停后 1.55 → 1.85 s 内 S 朝原运动方向前移 ≥ 0.1 m；两次急停后 0.4 s 内热包络前端的干净余量 ≥ −0.02 m；|Ṡ| ≤ maxRate；|S| ≤ S_maxEff；同输入两次逐位相同。
//   第 4 次返修（方案 D = A + B）：源回拉沿运动方向只补不减 + carry 目标快起慢落低通（CARRY_TAU）；PlumeTracker 加侧向扩散 spread（PLUME_FIT 一并标定）。
//   #27 ③ 默认只在常数 PLUME_FIT 上复核：常数必须已标定（date 不是 'pending'、cells 非空）；每格火龄差 ≤ 0.01 s、p90 ≤ 0.1 m 且与存下的值差 ≤ 0.01 m；
//         默认复核 8 格（火把 {0.22, 0.4}、{0.25, 0.5}、{0.27, 0.6} 各两段脚本，火盆 {0.27}、{0.33}），FLUID_SLOW=1 全 21 格（第 3 次返修起火把每格两段脚本都跑）。
//       另锁两条（CpuFluid 与 PlumeTracker 各自）：急停后 0.4 s 内热包络最大前伸 ≥ 0.2 m；carry 0 时净前伸不到 carry 0.5 的一半。
//   标定没过时这两条如实红（v1.6：标定不过就停下回执，不放宽误差；本文件就是为防止「全量绿灯掩盖标定没过」，复审 P1）。
//
// 运行：node --test "tests/engine/*.test.mjs"；全格：FLUID_SLOW=1 node --test tests/engine/fluid-plume.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..', '..' );
const C = await import( pathToFileURL( join( ROOT, 'code/threejs/fluid/fluid-core.js' ) ).href );
const F = await import( pathToFileURL( join( ROOT, 'code/threejs/fluid/fluid-cpu.js' ) ).href );
const H = 1 / 60;
const SLOW = process.env.FLUID_SLOW === '1';
const PLUME = F.plumePreset( 'torch' );

/** 火把面片（W 1.4、侧带 0.21、源半宽 0.08、配方 max 0.38、hot 0.25）跑一段脚本，返回逐步记录。 */
function runTorch( script, { t0 = 0, t1 = 8.0, carry = 0.5 } = {} ) {

	const d = new C.AnchorDrift( { anchorShift: { max: 0.38, omega: 10, maxRate: 3, hot: 0.25, tau: 0.25 }, plume: { mix: PLUME.mix, rise: PLUME.rise, spread: PLUME.spread, life: 2.0 }, anchorU: 0.5 } );
	const size = [ 1.4, 1.3 ];
	const edge = ( L ) => ( { open: true, bandM: 0.15 * L, spongeM: 0.06 * L } );
	const edges = { left: edge( 1.4 ), right: edge( 1.4 ), top: edge( 1.3 ), bottom: { open: false, bandM: 0, spongeM: 0 } };
	const src = [ { at: [ 0, 0.16 ], r: [ 0.08, 0.05 ], fuel: 3, heat: 1.6, velocity: [ 0, 1.0 ] } ];
	const rec = [];
	const n = Math.round( ( t1 - t0 ) / H );
	for ( let s = 0; s < n; s ++ ) {

		const t = t0 + s * H;
		const v = script( t );
		d.step( H, { A: [ 0, 0 ], Fe: [ v, 0 ], carry, sources: src, size, edges } );
		rec.push( { t: t + H, S: d.st.S, Sdot: d.st.Sdot, maxEff: d.info.maxEff, env: d.info.hotEnv.slice(), clean: d.info.clean.slice() } );

	}

	return rec;

}

const at = ( rec, t ) => rec.reduce( ( best, r ) => Math.abs( r.t - t ) < Math.abs( best.t - t ) ? r : best );

test( '#22 ④ 锚点漂移脚本行为：静止 S → 0；横扫 S 朝拖尾；急停后 1.55 → 1.85 s 前移 ≥ 0.1 m；两次急停后前方余量 ≥ −0.02 m；|Ṡ| ≤ 3；|S| ≤ S_maxEff；逐位可复现', () => {

	const still = runTorch( () => 0, { t1: 1.0 } );
	assert.ok( Math.abs( still.at( - 1 ).S ) < 1e-3, `静止无风 S → 0：${still.at( - 1 ).S}` );
	const script = ( t ) => C.D9_SCRIPTS.torchSweep( t ) + C.D9_SCRIPTS.torchS( t );
	const rec = runTorch( script );
	const sweep = rec.filter( ( r ) => r.t > 1.25 && r.t < 1.5 );
	assert.ok( sweep.every( ( r ) => r.S > 0 ), '横扫（发射体朝 −T）时 S 朝拖尾侧（+T）' );
	const fwd = at( rec, 1.55 ).S - at( rec, 1.85 ).S;
	const margins = [];
	for ( const [ stop, dir ] of [ [ 1.5, - 1 ], [ 7.3, 1 ] ] ) {

		let m = Infinity;
		for ( const r of rec ) if ( r.t > stop && r.t <= stop + 0.4 + 1e-9 ) m = Math.min( m, dir < 0 ? r.env[ 0 ] - r.clean[ 0 ] : r.clean[ 1 ] - r.env[ 1 ] );
		margins.push( m );

	}

	console.log( '#22 ④ 读数', JSON.stringify( { plume: PLUME, S155: at( rec, 1.55 ).S, S185: at( rec, 1.85 ).S, fwd, margins } ) );
	assert.ok( fwd >= 0.1, `急停后 0.3 s 内 S 朝原运动方向（−T）前移 ≥ 0.1 m：${fwd.toFixed( 3 )}` );
	assert.ok( margins.every( ( m ) => m >= - 0.02 ), `两次急停后 0.4 s 内前方干净余量 ≥ −0.02 m：${margins.map( ( m ) => m.toFixed( 3 ) )}` );
	assert.ok( rec.every( ( r ) => Math.abs( r.Sdot ) <= 3 + 1e-9 ), '|Ṡ| ≤ maxRate' );
	assert.ok( rec.every( ( r ) => Math.abs( r.S ) <= r.maxEff + 1e-9 ), '|S| ≤ S_maxEff' );
	assert.ok( Math.abs( rec[ 0 ].maxEff - 0.38 ) < 1e-9, `火把配方 max 0.38 < 夹紧值 0.41，不被夹：${rec[ 0 ].maxEff}` );
	const again = runTorch( script );
	assert.deepEqual( again.map( ( r ) => r.S ), rec.map( ( r ) => r.S ), '同输入两次 S 序列逐位相同' );

} );

test( '#27 ③ PLUME_FIT 已标定且每格复核：火龄差 ≤ 0.01 s、p90 ≤ 0.1 m、与存下的 p90 差 ≤ 0.01 m（默认 8 格，FLUID_SLOW=1 全 21 格）', () => {

	assert.ok( F.PLUME_FIT.date !== 'pending' && F.PLUME_FIT.cells.length > 0,
		`PLUME_FIT 未标定（date ${F.PLUME_FIT.date}、cells ${F.PLUME_FIT.cells.length}）：plume-fit.mjs 最差 p90 与前伸锁没过，按设计停下待「通天大仙」定方案（见 source-notes/smoke/fluid/plume-fit-result.json）` );
	const pick = SLOW ? F.PLUME_FIT.cells : F.PLUME_FIT.cells.filter( ( c ) => ( c.kind === 'torch' && ( ( c.age === 0.22 && c.carry === 0.4 ) || ( c.age === 0.25 && c.carry === 0.5 ) || ( c.age === 0.27 && c.carry === 0.6 ) ) )
		|| ( c.kind === 'brazier' && ( c.age === 0.27 || c.age === 0.33 ) ) );
	const ages = new Map(); // 可见火龄只看静止无风，carry 不影响：同 (种类, cool) 只跑一次
	for ( const c of pick ) {

		const plume = F.plumePreset( c.kind );
		const key = `${c.kind}|${c.cool}`;
		if ( ! ages.has( key ) ) ages.set( key, F.visibleAgeCpu( c.kind, { cool: c.cool, carry: c.carry } ) );
		const va = ages.get( key );
		assert.ok( Math.abs( va.age - c.age ) <= 0.01, `${c.kind} ${c.age} 火龄 ${va.age}` );
		const e = F.plumeEnvelopeError( { cool: c.cool, carry: c.carry }, c.script, { mix: plume.mix, rise: plume.rise, spread: plume.spread, hot: c.age } );
		assert.ok( e.p90 <= 0.1 && Math.abs( e.p90 - c.p90 ) <= 0.01, `${c.kind} ${c.age} ${c.script} carry ${c.carry} p90 ${e.p90}（存 ${c.p90}）` );

	}

} );

// 2026-12-13 主会话裁定：原半值对照误计了静止火焰本身的热区半宽。
// 同一场景关掉运动，在相同 0.4 s 窗口分别量两端最大热区半宽。仅相对判据扣基线，绝对判据仍用毛前伸。
test( '#27 前伸锁：毛前伸 ≥ 0.2 m，净前伸严格递增且 carry 0 不到 0.5 档的一半', () => {

	const { cool } = F.PLUME_FIT.cells.find( ( c ) => c.kind === 'torch' && c.age === 0.25 && c.carry === 0.5 );
	const plume = { ...PLUME, hot: 0.25 };
	const still = F.plumeTrace( { cool, carry: 0.5 }, 'sweep', { stationary: true } );
	assert.ok( still.steps.every( ( r ) => r.Fe[ 0 ] === 0 && r.ct[ 0 ] === 0 ), '基线须全程静止' );
	const ref = F.trackerError( still, plume );
	const half = { cpu: ref.halfCpu, tracker: ref.halfTracker };
	const window = still.steps.filter( ( r ) => r.afterStop );
	assert.equal( half.cpu, Math.max( ...window.map( ( r ) => ( r.hi - r.lo ) / 2 ) ) );
	assert.ok( Math.abs( half.tracker - ( still.rSrc + plume.spread * Math.sqrt( plume.hot ) ) ) < 1e-6 );
	const reach = {};
	for ( const carry of [ 0, 0.5, 1 ] ) {

		const e = F.plumeEnvelopeError( { cool, carry }, 'sweep', plume );
		reach[ carry ] = { cpu: e.reachCpu, tracker: e.reachTracker };

	}

	console.log( '#27 前伸读数', JSON.stringify( { cool, plume, half, reach } ) );
	for ( const key of [ 'cpu', 'tracker' ] ) {

		const [ zero, mid, full ] = [ 0, 0.5, 1 ].map( ( c ) => reach[ c ][ key ] - half[ key ] );
		assert.ok( reach[ 0.5 ][ key ] >= 0.2, `${key} 毛前伸 ${reach[ 0.5 ][ key ]} < 0.2 m` );
		assert.ok( zero < mid && mid < full, `${key} 净前伸应随 carry 严格增加` );
		assert.ok( zero < 0.5 * mid, `${key} 净前伸 ${zero} 应小于 ${mid} 的一半` );

	}

} );
