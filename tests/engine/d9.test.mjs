// D9「流体篝火盆 + 火把（环穿火）」（ART-D9）纯函数、核心复核与实例单测（FLUID-DESIGN v1.6 §12.2、§14.1）
//
// 运行：node --test tests/engine/d9.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..', '..' );
const VENDOR = join( ROOT, 'demo', 'vendor' );
const MAP = {
	'three': 'three/build/three.webgpu.js',
	'three/webgpu': 'three/build/three.webgpu.js',
	'three/tsl': 'three/build/three.tsl.js',
	'three.quarks': 'three.quarks/dist/three.quarks.esm.js',
	'three.quarks/webgpu': 'three.quarks/dist/three.quarks.webgpu.esm.js',
	'quarks.core': 'quarks.core/dist/quarks.core.esm.js'
};
registerHooks( {
	resolve( spec, ctx, next ) {

		if ( MAP[ spec ] ) return { url: pathToFileURL( join( VENDOR, MAP[ spec ] ) ).href, format: 'module', shortCircuit: true };
		if ( spec.startsWith( 'three/addons/' ) ) return { url: pathToFileURL( join( VENDOR, 'three', 'examples', 'jsm', spec.slice( 13 ) ) ).href, format: 'module', shortCircuit: true };
		return next( spec, ctx );

	}
} );

const imp = ( p ) => import( pathToFileURL( join( ROOT, p ) ).href );
const THREE = await import( 'three/webgpu' );
const { VFXDirector } = await imp( 'code/threejs/director.js' );
const { vfxMrtOn } = await imp( 'code/threejs/post.js' );
const { FLUID_TIERS, SMOKE_LOOK, FIRE_RAMP_S4, gridFor, vramKB, passPlan, smokeShadeCpu } = await imp( 'code/threejs/fluid/fluid-core.js' );
const { visibleAgeCpu, plumeEnvelopeError, PLUME_FIT } = await imp( 'code/threejs/fluid/fluid-cpu.js' );
const { createFluidSim } = await imp( 'code/threejs/fluid/fluid-sim.js' );
const { SLAB_ORDER } = await imp( 'code/threejs/fluid/fluid-billboard.js' );
const { fluidLightModel } = await imp( 'code/threejs/fluid/fluid-light.js' );
const C = await imp( 'code/threejs/recipes/fire-fluid-core.js' );
const F01 = await imp( 'code/threejs/recipes/F01-fluid-fire.js' );
const { DEMOS } = await imp( 'demo/engine/demos/index.js' );

const FAKE_RENDERER = {
	backend: { isWebGPUBackend: true },
	outputColorSpace: THREE.SRGBColorSpace,
	getRenderTarget: () => null,
	setRenderTarget: () => {},
	getMRT: () => null,
	setMRT: () => {},
	render: () => {},
	autoClear: true,
	info: { render: { frame: 0, drawCalls: 0 } }
};
const near = ( a, b, e = 1e-6 ) => Math.abs( a - b ) <= e;
const dot3 = ( a, b ) => a[ 0 ] * b[ 0 ] + a[ 1 ] * b[ 1 ] + a[ 2 ] * b[ 2 ];

test( '节拍与点燃：只首轮 0–0.8 s 点燃，后续各轮无重新点燃；拨火棍 5.9 s 才进', () => {

	assert.equal( C.D9_CYCLE, 8.0 );
	assert.equal( C.D9_BEATS.igniteEnd, 0.8 );
	assert.equal( C.igniteScale( 0 ), 0 );
	assert.ok( C.igniteScale( 0.4 ) > 0.2 && C.igniteScale( 0.4 ) < 0.8 );
	assert.equal( C.igniteScale( 0.8 ), 1 );
	assert.equal( C.igniteScale( 8.0 ), 1, '第二轮起点不重新点燃' );
	assert.equal( C.igniteScale( 8.2 ), 1, '第二轮 0.2 s 保持满燃' );
	assert.equal( C.igniteScale( 16.0 ), 1 );
	assert.equal( C.pokerPose( 5.85 ).active, false, '5.9 s 前拨火棍未入场' );
	assert.equal( C.pokerPose( 5.95 ).active, true, '5.9 s 后拨火棍入场' );
	assert.equal( C.pokerPose( 6.65 ).active, false, '6.6 s 后拨火棍离场' );

} );

test( '圆环姿态 ringPose：2.6 s 在火中央，法线仰角 55° 绕竖轴翻 180°，任意 0–30° 俯角面片夹角 ≥ 25°，默认机位 2.6 s ≈ 45° ± 5°', () => {

	const mid = C.ringPose( 2.6 );
	assert.equal( mid.active, true );
	assert.ok( near( mid.x, 0, 1e-6 ), `2.6 s 横向在火中央 ${mid.x}` );
	assert.ok( near( mid.y, C.D9_BRAZIER.source.at[ 1 ] + 0.43, 1e-6 ), `环心在火根上方 0.43 m：${mid.y}` );
	assert.equal( C.ringPose( 1.9 ).active, false );
	assert.equal( C.ringPose( 3.7 ).active, false );
	// 法线仰角恒为 55° 且绕世界竖轴翻 180°
	const start = C.ringPose( 2.0 );
	const end = C.ringPose( 3.6 );
	assert.ok( near( Math.asin( start.normal[ 1 ] ) * 180 / Math.PI, 55, 1e-4 ) );
	assert.ok( near( Math.asin( mid.normal[ 1 ] ) * 180 / Math.PI, 55, 1e-4 ) );
	assert.ok( near( Math.asin( end.normal[ 1 ] ) * 180 / Math.PI, 55, 1e-4 ) );
	const azDiff = Math.abs( end.azimuth - start.azimuth );
	assert.ok( near( azDiff, Math.PI, 1e-4 ), `绕竖轴翻转 180°：${azDiff}` );
	// 2.4–2.9 s 对任意面片法线仰角 0–30°、任意方位，夹角 ≥ 25°
	for ( let t = 2.4; t <= 2.9001; t += 0.05 ) {

		const rp = C.ringPose( t );
		for ( const pitchDeg of [ 0, 10, 20, 30 ] ) {

			const el = pitchDeg * Math.PI / 180;
			for ( let azDeg = 0; azDeg < 360; azDeg += 15 ) {

				const az = azDeg * Math.PI / 180;
				const sn = [ Math.cos( el ) * Math.sin( az ), Math.sin( el ), Math.cos( el ) * Math.cos( az ) ];
				const ang = Math.acos( Math.min( 1, Math.abs( dot3( rp.normal, sn ) ) ) ) * 180 / Math.PI;
				assert.ok( ang >= 25 - 1e-4, `t=${t} pitch=${pitchDeg} az=${azDeg} ang=${ang}` );

			}

		}

	}

	// 默认机位（cam=mid，俯角 9°）2.6 s 时夹角约 45° ± 5°
	const elDef = C.D9_DEFAULT_CAM_PITCH_DEG * Math.PI / 180;
	const azDef = C.D9_DEFAULT_CAM_AZIMUTH;
	const snDef = [ Math.cos( elDef ) * Math.sin( azDef ), Math.sin( elDef ), Math.cos( elDef ) * Math.cos( azDef ) ];
	const defAng = Math.acos( Math.min( 1, Math.abs( dot3( mid.normal, snDef ) ) ) ) * 180 / Math.PI;
	assert.ok( defAng >= 40 && defAng <= 50, `默认机位 2.6 s 夹角应在 45° ± 5°，实得 ${defAng}` );

} );

test( '火把速度剖面与路径 torchPath：横扫 3.0 m/s 背离火盆，S 形 2.6 m/s 从 0 起步，两次急停 ≤ 0.05 s 且避开阵风；全程间距 ≥ 2.4 m、周期闭合连续', () => {

	// 1.0–1.55 s 横扫：背离火盆（负向），峰值 3.0 m/s，急停 0.05 s
	assert.equal( C.torchPath( 1.0 ).v, 0 );
	assert.ok( near( C.torchPath( 1.3 ).v, - 3.0, 1e-6 ) );
	assert.ok( near( C.torchPath( 1.5 ).v, - 3.0, 1e-6 ) );
	assert.equal( C.torchPath( 1.55 ).v, 0 );
	assert.ok( near( C.torchPath( 1.55 ).x - C.torchPath( 1.0 ).x, - 1.35, 1e-4 ) );
	assert.ok( near( C.torchPath( 1.55 ).x, - 3.90, 1e-4 ) );
	// 6.7–7.35 s S 形：6.7 s 速度 0、峰值 2.6 m/s、7.3 s 处于峰值、7.35 s 急停归 0
	assert.ok( near( C.torchPath( 6.7 ).v, 0, 1e-6 ) );
	assert.ok( near( C.torchPath( 6.82 ).v, 2.6, 1e-4 ) );
	assert.ok( near( C.torchPath( 7.06 ).v, - 2.6, 1e-4 ) );
	assert.ok( near( C.torchPath( 7.3 ).v, 2.6, 1e-4 ) );
	assert.ok( near( C.torchPath( 7.35 ).v, 0, 1e-6 ) );
	// 两次挥动都在阵风时段（4.4–6.0 s）之外
	assert.ok( C.D9_BEATS.sweepEnd < C.D9_BEATS.gustStart );
	assert.ok( C.D9_BEATS.swingStart > C.D9_BEATS.gustEnd );
	// 站位约束：全程间距 ≥ 2.4 m，走动段 ≤ 0.8 m/s 且不落在读数窗内，速度连续，8 s 周期闭合且边界静止
	let minDist = Infinity, maxWalkV = 0, prevV = C.torchPath( 0 ).v;
	for ( let i = 0; i <= 1600; i ++ ) {

		const t = i / 200;
		const p = C.torchPath( t );
		minDist = Math.min( minDist, Math.abs( p.x ) );
		const inSweep = t >= 1.0 && t <= 1.55;
		const inSwing = t >= 6.7 && t <= 7.35;
		if ( ! inSweep && ! inSwing ) maxWalkV = Math.max( maxWalkV, Math.abs( p.v ) );
		if ( ( t > 1.55 && t <= 1.95 ) || ( t > 7.35 && t <= 7.75 ) || ( t >= 4.4 && t <= 6.0 ) ) {

			assert.ok( Math.abs( p.v ) < 1e-9, `t=${t} 读数窗/阵风内火把应静止，v=${p.v}` );

		}

		// 速度连续（dt = 0.005 s，最大加速度 3 / 0.05 = 60 m/s² → 步间差 ≤ 0.35）
		assert.ok( Math.abs( p.v - prevV ) <= 0.35, `t=${t} 速度跳变 ${prevV} → ${p.v}` );
		prevV = p.v;

	}

	assert.ok( minDist >= 2.4, `最小间距 ${minDist} < 2.4 m` );
	assert.ok( maxWalkV <= 0.8, `走动段峰值 ${maxWalkV} > 0.8 m/s` );
	assert.ok( near( C.torchPath( 0 ).x, C.torchPath( 8 ).x, 1e-6 ), '8 s 周期闭合' );
	assert.equal( C.torchPath( 0 ).v, 0 );
	assert.equal( C.torchPath( 8 ).v, 0 );

} );

test( '阵风 gust：4.4 s 为 0、4.8–5.0 s 满峰值、6.0 s 归 0、连续；5.0 s 前 0°、5.6 s 后 90°；切向分量 0° 全额、90° 为 0', () => {

	const pk = C.D9_BRAZIER.gustPeak;
	assert.equal( C.gust( 4.4, pk ).speed, 0 );
	assert.ok( near( C.gust( 4.8, pk ).speed, pk, 1e-6 ) );
	assert.ok( near( C.gust( 5.0, pk ).speed, pk, 1e-6 ) );
	assert.equal( C.gust( 6.0, pk ).speed, 0 );
	assert.equal( C.gust( 4.9, pk ).dirDeg, 0 );
	assert.ok( near( C.gust( 5.3, pk ).dirDeg, 45, 1e-6 ), `5.30 s 中点须严格匀转 45°，实际 ${C.gust( 5.3, pk ).dirDeg}` );
	assert.ok( near( C.gust( 5.6, pk ).dirDeg, 90, 1e-6 ) );
	assert.ok( near( C.gust( 5.0, pk ).tangent, pk, 1e-6 ) );
	assert.ok( near( C.gust( 5.6, pk ).tangent, 0, 1e-6 ) );
	let prev = 0;
	for ( let t = 4.3; t <= 6.1; t += 0.01 ) {

		const s = C.gust( t, pk ).speed;
		assert.ok( Math.abs( s - prev ) < 0.15, `t=${t} 风速不连续` );
		prev = s;

	}

} );

test( '可见火龄与静止火高（核心 visibleAgeCpu）及火龄—阵风配对表与 anchorShift.hot', () => {

	const b = C.D9_BRAZIER;
	const vb = visibleAgeCpu( 'brazier', { jet: b.source.velocity[ 1 ], buoyancy: b.forces.buoyancy, cool: b.decay.cool, decay: b.decay } );
	assert.ok( vb.height >= 0.65 && vb.height <= 0.90, `火盆静止火高 ${vb.height} 不在 [0.65, 0.90]` );
	assert.ok( vb.age >= 0.27 && vb.age <= 0.50, `火盆火龄 ${vb.age} 不在配对表 [0.27, 0.50]` );
	const expectedPeak = C.gustPeakForAge( vb.age );
	assert.equal( b.gustPeak, expectedPeak, `火盆火龄 ${vb.age} 应配阵风 ${expectedPeak}，实际 ${b.gustPeak}` );
	assert.ok( near( b.anchorShift.hot, Math.round( vb.age * 100 ) / 100, 0.011 ), `火盆 anchorShift.hot=${b.anchorShift.hot} 与实测火龄 ${vb.age}` );

	const tr = C.D9_TORCH;
	const vt = visibleAgeCpu( 'torch', { jet: tr.source.velocity[ 1 ], buoyancy: tr.forces.buoyancy, cool: tr.decay.cool, decay: tr.decay, source: tr.source } );
	assert.ok( vt.age >= 0.22 && vt.age <= 0.27, `火把火龄 ${vt.age} 不在 [0.22, 0.27]` );
	assert.ok( vt.height >= 0.35 && vt.height <= 0.50, `火把静止火高 ${vt.height} 不在 [0.35, 0.50]` );
	assert.ok( near( tr.anchorShift.hot, Math.round( vt.age * 100 ) / 100, 0.011 ), `火把 anchorShift.hot=${tr.anchorShift.hot} 与实测火龄 ${vt.age}` );

} );

test( '#27 复核：用配方最终 carry / decay / jet / buoyancy 跑核心 plumeEnvelopeError 三段脚本，两端 p90 ≤ 0.1 m', () => {

	const b = C.D9_BRAZIER, tr = C.D9_TORCH;
	const bPlume = Object.assign( { mix: PLUME_FIT.mix, rise: PLUME_FIT.rise, spread: PLUME_FIT.spread }, b.plume || {}, { hot: b.anchorShift.hot } );
	const tPlume = Object.assign( { mix: PLUME_FIT.mix, rise: PLUME_FIT.rise, spread: PLUME_FIT.spread }, tr.plume || {}, { hot: tr.anchorShift.hot } );
	const eb = plumeEnvelopeError( { jet: b.source.velocity[ 1 ], buoyancy: b.forces.buoyancy, cool: b.decay.cool, decay: b.decay, carry: 0.5 }, 'gust', bPlume );
	const esw = plumeEnvelopeError( { jet: tr.source.velocity[ 1 ], buoyancy: tr.forces.buoyancy, cool: tr.decay.cool, decay: tr.decay, carry: tr.frame.carry, source: tr.source }, 'sweep', tPlume );
	const esg = plumeEnvelopeError( { jet: tr.source.velocity[ 1 ], buoyancy: tr.forces.buoyancy, cool: tr.decay.cool, decay: tr.decay, carry: tr.frame.carry, source: tr.source }, 'swing', tPlume );
	assert.ok( eb.p90 <= 0.1, `火盆阵风 p90=${eb.p90} > 0.1` );
	assert.ok( esw.p90 <= 0.1, `火把横扫 p90=${esw.p90} > 0.1` );
	assert.ok( esg.p90 <= 0.1, `火把 S 形 p90=${esg.p90} > 0.1` );

} );

test( '接力烟团限流与映射：只从 exits() 出生、初速取事件 velocity、颜色走 SMOKE_LOOK、限流 ≤ 8 / 5 / 3 每秒', () => {

	for ( const [ tier, cap ] of [ [ 'high', 8 ], [ 'med', 5 ], [ 'low', 3 ] ] ) {

		const th = new C.RelayThrottle( tier );
		let emitted = 0;
		const dt = 1 / 60;
		for ( let s = 0; s < 180; s ++ ) {

			const ev = { world: [ 0.5, 2.0, 0 ], velocity: [ 0.8, 1.2, 0.1 ], age: 0.4, edge: 'top', soot: 0.8, serial: s + 1 };
			const p = th.consume( ev, dt, 0.345 );
			if ( p ) {

				emitted ++;
				assert.deepEqual( p.vel, ev.velocity );
				assert.ok( p.fadeInS >= 0.04 && p.fadeInS <= 0.5, `fadeInS=${p.fadeInS}` );
				if ( tier !== 'low' ) {

					// P1-4: high/med 必须从真实内沿事件 ev.world 起步，不推到面片边外
					assert.ok( Math.hypot( p.pos[ 0 ] - ev.world[ 0 ], p.pos[ 1 ] - ev.world[ 1 ], p.pos[ 2 ] - ev.world[ 2 ] ) < 1e-4, `${tier} 应从内沿出生，实得 ${p.pos}` );

				}

			}

		}

		assert.ok( emitted > 0 && emitted <= cap * 3 + 1, `${tier} 3 秒发出 ${emitted} 个，上限 ${cap}/s` );

	}

	const sh = smokeShadeCpu( { density: 0.6, up: [ 0, 1 ], fireLight: 0.4, ambient: { color: [ 0.3, 0.32, 0.36 ], noon: 0 } } );
	assert.ok( sh[ 3 ] > 0 && SMOKE_LOOK.kappa === 0.65 );

} );

test( 'low 软火苗惯性弹簧：3 m/s 倾角 35°、急停后前甩 5–15° 再回正，舌长随 |v| 最多 +30%', () => {

	const sp = new C.SoftFlameSpring();
	const dt = 1 / 60;
	for ( let i = 0; i < 180; i ++ ) sp.step( - 3.0, dt );
	assert.ok( near( sp.angleDeg, 35, 1.0 ), `稳态 -3 m/s 倾角应约 +35°，实得 ${sp.angleDeg}` );
	assert.ok( near( sp.lengthScale, 1.3, 0.02 ), `3 m/s 舌长应 +30%，实得 ${sp.lengthScale}` );
	let minOver = 0;
	for ( let i = 0; i < 120; i ++ ) {

		sp.step( 0, dt );
		if ( sp.angleDeg < minOver ) minOver = sp.angleDeg;

	}

	assert.ok( minOver <= - 5 && minOver >= - 15, `急停前甩应在 -15°..-5°，实得 ${minOver}` );
	for ( let i = 0; i < 180; i ++ ) sp.step( 0, dt );
	assert.ok( Math.abs( sp.angleDeg ) < 0.5, `最终回正：${sp.angleDeg}` );

} );

test( '三档递减、每步 pass ≤ stepPassBudget、光源闪动幅度 ≤ ±12%', () => {

	const sizes = [ C.D9_BRAZIER.size, C.D9_TORCH.size ];
	const vrams = {};
	const resB = [];
	for ( const tier of [ 'high', 'med', 'low' ] ) {

		const cfg = C.D9_TIERS[ tier ];
		const gb = gridFor( sizes[ 0 ], tier, { cellsPerM: cfg.cellsPerM } );
		const gt = gridFor( sizes[ 1 ], tier, { cellsPerM: cfg.cellsPerM } );
		resB.push( gb.nx * gb.ny );
		const pb = passPlan( tier, { jacobi: cfg.jacobi, hasObstacles: true } ).length;
		const pt = tier === 'low' ? 0 : passPlan( tier, { jacobi: cfg.jacobi, hasObstacles: false } ).length;
		assert.ok( pb + pt <= FLUID_TIERS[ tier ].stepPassBudget, `${tier} pass ${pb + pt} > ${FLUID_TIERS[ tier ].stepPassBudget}` );
		vrams[ tier ] = vramKB( gb, { curl: FLUID_TIERS[ tier ].curl } ) + ( tier === 'low' ? 0 : vramKB( gt, { curl: FLUID_TIERS[ tier ].curl } ) );
		assert.ok( vrams[ tier ] <= FLUID_TIERS[ tier ].vramCapKB, `${tier} vram ${vrams[ tier ]} > ${FLUID_TIERS[ tier ].vramCapKB}` );

	}

	assert.ok( resB[ 0 ] > resB[ 1 ] && resB[ 1 ] > resB[ 2 ], '三档网格严格递减' );
	assert.ok( vrams.high > vrams.med && vrams.med > vrams.low, '三档显存严格递减' );
	// 光源闪动幅度 ≤ ±12%（相对稳态基准值，90 步后低通已收敛）
	const st = { level: 0 };
	const vals = [];
	for ( let s = 0; s < 300; s ++ ) {

		const r = fluidLightModel( st, [ C.D9_BRAZIER.source ], { dt: 1 / 60, seed: 7, step: s, tier: 'high', ambientScale: 1 } );
		if ( s >= 120 ) vals.push( r.intensity );

	}

	const base = C.D9_BRAZIER.source.fuel * C.D9_BRAZIER.source.heat * 3.2;
	const maxDev = Math.max( ...vals.map( ( v ) => Math.abs( v - base ) / base ) );
	assert.ok( maxDev <= 0.12 + 1e-4, `光源稳态闪动幅度 ${maxDev} > 0.12` );

} );

test( '源码静态守卫：F01 与 d9.js 不直接给流体网格赋 .material =、不导入 M08、不用 ../../', () => {

	const f01Src = readFileSync( join( ROOT, 'code/threejs/recipes/F01-fluid-fire.js' ), 'utf8' );
	const coreSrc = readFileSync( join( ROOT, 'code/threejs/recipes/fire-fluid-core.js' ), 'utf8' );
	const d9Src = readFileSync( join( ROOT, 'demo/engine/demos/d9.js' ), 'utf8' );
	assert.ok( ! /M08-torch/.test( f01Src ), 'F01 不得导入 M08' );
	assert.ok( ! /M08-torch/.test( d9Src ), 'd9.js 不得导入 M08' );
	assert.ok( ! /\.\.\/\.\.\//.test( f01Src ), 'F01 不得含 ../../' );
	assert.ok( ! /\.\.\/\.\.\//.test( coreSrc ), 'fire-fluid-core 不得含 ../../' );
	assert.ok( /FIRE_RAMP_S4|fireRamp/.test( f01Src ), 'low 软火苗应复用核心 FIRE_RAMP_S4 / fireRamp' );
	for ( const [ name, src ] of [ [ 'F01', f01Src ], [ 'd9.js', d9Src ] ] ) {

		assert.ok( ! /(smokeMesh|fireMesh|cap)\s*\.\s*material\s*=/.test( src ), `${name} 禁止直接给流体网格赋 .material =` );

	}

} );

function makeTestDirector( tier = 'high' ) {

	const scene = new THREE.Scene();
	scene.add( new THREE.HemisphereLight( 0xffffff, 0x404040, 0.4 ) );
	const camera = new THREE.PerspectiveCamera( 40, 16 / 9, 0.1, 100 );
	camera.position.set( 0, 2.0, 6.4 );
	camera.lookAt( 0, 1.0, 0 );
	camera.updateMatrixWorld();
	const d = new VFXDirector( FAKE_RENDERER, scene, camera, { tier, seed: 7 } );
	d.usePipeline( { mrt: true } );
	d.register( F01.fluidFireDef( { id: 'brazier', kind: 'brazier', backend: 'cpu' } ) );
	d.register( F01.fluidFireDef( { id: 'torch', kind: 'torch', backend: 'cpu' } ) );
	return { d, scene, camera };

}

test( '实例契约：maxPool 显式、资源独立、材质先设再 addMesh（已挂 MRT）、烟与接力非加法、renderOrder 烟 < 火 < 盖片、maxEff 0.30/0.38、tiers 配置', () => {

	const defB = F01.fluidFireDef( { id: 'brazier', kind: 'brazier', backend: 'cpu' } );
	const defT = F01.fluidFireDef( { id: 'torch', kind: 'torch', backend: 'cpu' } );
	assert.equal( defB.maxPool, 1 );
	assert.equal( defT.maxPool, 1 );
	for ( const def of [ defB, defT ] ) {

		for ( const l of def.layerList ) {

			if ( l.role === 'smoke' || l.name === 'smoke' || l.name === 'relay' ) {

				assert.notEqual( l.blend, 'additive', `${def.id}.${l.name} 烟层不得为 additive` );

			}

		}

	}

	const { d } = makeTestDirector( 'high' );
	const b1 = defB.factory( d, defB );
	const b2 = defB.factory( d, defB );
	assert.notEqual( b1.mats.fire, b2.mats.fire );
	assert.notEqual( b1.mats.smoke, b2.mats.smoke );
	assert.notEqual( b1.slab.geometry, b2.slab.geometry );
	assert.equal( vfxMrtOn( b1.slab.fireMesh.material ), true );
	assert.equal( vfxMrtOn( b1.slab.smokeMesh.material ), true );
	assert.equal( b1.slab.smokeMesh.renderOrder, SLAB_ORDER.smoke );
	assert.equal( b1.slab.fireMesh.renderOrder, SLAB_ORDER.fire );
	assert.equal( b1.slab.cap.renderOrder, SLAB_ORDER.cap );
	assert.ok( b1.slab.smokeMesh.renderOrder < b1.slab.fireMesh.renderOrder && b1.slab.fireMesh.renderOrder < b1.slab.cap.renderOrder );
	assert.equal( b1.sim.tierOn( 'low' ), true, '火盆不带 tiers:{low:false}' );
	assert.equal( C.D9_BRAZIER.tiers, undefined, 'P1-6: 火盆不传 tiers 全真配置，只给火把传 tiers:{low:false}' );
	assert.ok( C.D9_TORCH.forces.buoyancy <= 8.0, `P2-3: 火把浮力应 ≤ 8.0，实得 ${C.D9_TORCH.forces.buoyancy}` );
	// P1-6: low 合并材质独立开关 fire / smoke
	const { d: dLow } = makeTestDirector( 'low' );
	const hbLow = dLow.spawn( 'brazier', { position: new THREE.Vector3( 0, 0, 0 ) } );
	hbLow._inst.setLayerSet( new Set( [ 'smoke' ] ) );
	assert.ok( hbLow._inst.uLowFireOn, 'P1-6: low 合并材质须有独立 uLowFireOn 控制' );
	assert.equal( hbLow._inst.uLowFireOn.value, 0, '单开 smoke 时 low 合并材质 fa 必须归零' );
	assert.equal( hbLow._inst.uLowSmokeOn.value, 1 );
	hbLow._inst.setLayerSet( new Set( [ 'fire' ] ) );
	assert.equal( hbLow._inst.uLowFireOn.value, 1 );
	assert.equal( hbLow._inst.uLowSmokeOn.value, 0 );
	hbLow._inst.setLayerSet( new Set( [] ) );
	assert.equal( hbLow._inst.slab.fireMesh.visible, false );
	b1.dispose(); b2.dispose();

	const t1 = defT.factory( d, defT );
	assert.equal( t1.sim.tierOn( 'low' ), false, '火把带 tiers:{low:false}' );
	assert.equal( t1.sim.regrant, 'restart' );
	t1.dispose();

	// 实跑 3 步检查 maxEff
	const hb = d.spawn( 'brazier', { position: new THREE.Vector3( 0, 0, 0 ) } );
	const ht = d.spawn( 'torch', { position: new THREE.Vector3( - 2.55, 1.15, 0 ) } );
	for ( let i = 0; i < 3; i ++ ) d.step();
	assert.ok( near( hb._inst.sim.info().anchorShift.maxEff, 0.30, 1e-6 ) );
	assert.ok( near( ht._inst.sim.info().anchorShift.maxEff, 0.38, 1e-6 ) );

} );

test( '显示开关只改显示（?handoff=0 与 ?layers= 各种组合下 rng、发射计数、流体哈希、气团与出口事件序列逐位相同）', () => {

	const runCombo = ( layers ) => {

		const { d } = makeTestDirector( 'med' );
		const hb = d.spawn( 'brazier', { position: new THREE.Vector3( 0, 0, 0 ), layers } );
		const ht = d.spawn( 'torch', { position: new THREE.Vector3( - 2.55, 1.15, 0 ), layers } );
		const exits = [];
		for ( let s = 0; s < 35; s ++ ) {

			d.step();
			for ( const e of hb._inst.lastExits ) exits.push( [ s, e.edge, +e.world[ 0 ].toFixed( 5 ), +e.world[ 1 ].toFixed( 5 ) ] );

		}

		const bi = hb._inst, ti = ht._inst;
		const hashBuf = ( arr ) => {

			let h = 2166136261;
			const u = new Uint32Array( arr.buffer, arr.byteOffset, arr.byteLength >> 2 );
			for ( let i = 0; i < u.length; i ++ ) h = Math.imul( h ^ u[ i ], 16777619 ) >>> 0;
			return h;

		};

		return {
			rngB: bi.rng.seed, rngT: ti.rng.seed,
			emitB: bi.emitCounts, emitT: ti.emitCounts,
			stateB: hashBuf( bi.sim.fluid.stateCur ), stateT: hashBuf( ti.sim.fluid.stateCur ),
			plumeB: bi.slab.plume.tracker.snapshot(), plumeT: ti.slab.plume.tracker.snapshot(),
			exits
		};

	};

	const base = runCombo( null );
	const noHandoff = runCombo( C.parseLayers( null, '0' ) );
	const fluidOnly = runCombo( C.parseLayers( 'smoke,fire', null ) );
	const fireOnly = runCombo( C.parseLayers( 'fire', null ) );
	assert.deepEqual( noHandoff, base, '?handoff=0 不得影响 rng / 发射 / 流体 / 气团 / 出口' );
	assert.deepEqual( fluidOnly, base, '?layers=smoke,fire 不得影响 rng / 发射 / 流体 / 气团 / 出口' );
	assert.deepEqual( fireOnly, base, '?layers=fire 不得影响 rng / 发射 / 流体 / 气团 / 出口' );

} );

test( 'onTier 只调 sim.setTier 并按返回值切显示（覆盖 tier-off、budget、restarted 三种返回）', () => {

	const { d } = makeTestDirector( 'high' );
	const ht = d.spawn( 'torch', { position: new THREE.Vector3( - 2.55, 1.15, 0 ) } );
	const ti = ht._inst;
	d.step();
	assert.equal( ti.usingSoftFlame, false );
	assert.equal( ti.softMesh.visible, false );
	// 1. tier-off：切到 low
	d.setTier( 'low' );
	assert.equal( ti.sim.info().offReason, 'tier-off' );
	assert.equal( ti.usingSoftFlame, true );
	assert.equal( ti.softMesh.visible, true );
	assert.equal( ti.slab.fireMesh.visible, false );
	// 2. restarted：升回 high
	const epBefore = ti.sim.info().epoch;
	d.setTier( 'high' );
	assert.equal( ti.sim.info().epoch, epBefore + 1 );
	assert.equal( ti.usingSoftFlame, false );
	assert.ok( ti.softFadeT > 0, '升档恢复时软火苗留 0.25 s 淡出' );
	// 3. budget：打桩 setTier 返回 { ok: false, reason: 'budget', jacobi: 0, restarted: false }
	const origSetTier = ti.sim.setTier.bind( ti.sim );
	let called = 0;
	ti.sim.setTier = ( t ) => {

		called ++;
		return { ok: false, jacobi: 0, reason: 'budget', restarted: false };

	};

	ti.onTier( 'med' );
	assert.equal( called, 1 );
	assert.equal( ti.usingSoftFlame, true );
	assert.equal( ti.softMesh.visible, true );
	ti.sim.setTier = origSetTier;

} );

test( 'P1-6 核心 GPU tier-off：probe 渲染目标同步收缩至 1×1，allocatedKB ≤ 1.0 KB，升档恢复 32×32', () => {

	const sim = createFluidSim( FAKE_RENDERER, {
		size: [ 1.4, 1.3 ], anchor: 'bottom', mode: 'yaw', channels: 'fire',
		tiers: { high: true, med: true, low: false }, regrant: 'restart', tier: 'low', backend: 'gpu'
	} );
	assert.equal( sim.info().offReason, 'tier-off' );
	assert.equal( sim.rt.probe.width, 1, 'tier-off 时 probe 应收缩至 1×1' );
	assert.ok( sim.info().allocatedKB <= 1.0, `tier-off GPU allocatedKB=${sim.info().allocatedKB} 应 ≤ 1.0 KB` );
	sim.setTier( 'high' );
	assert.equal( sim.rt.probe.width, 32, '升档 high 时 probe 应恢复 32×32' );
	assert.ok( sim.info().allocatedKB > 100 );
	sim.setTier( 'low' );
	assert.equal( sim.rt.probe.width, 1, '降回 low 时 probe 应再收缩至 1×1' );
	assert.ok( sim.info().allocatedKB <= 1.0, `降档后 GPU allocatedKB=${sim.info().allocatedKB} 应 ≤ 1.0 KB` );
	sim.dispose();

} );

test( 'P1-7 requestFlash 拒绝路径：被拒时禁止瞬时加亮，常驻火焰照常燃烧', () => {

	const { d } = makeTestDirector( 'high' );
	const origReq = d.requestFlash.bind( d );
	let reqCount = 0;
	d.requestFlash = () => { reqCount ++; return 0; };
	const hb = d.spawn( 'brazier', { position: new THREE.Vector3( 0, 0, 0 ), sourceScale: 1 } );
	const bi = hb._inst;
	bi.setSourceScale( 1 );
	d.step();
	assert.ok( reqCount >= 1, '点火阶段应调用 requestFlash' );
	assert.equal( bi._flashGrant, 0, '被拒时许可强度应为 0' );
	assert.equal( bi.sim.active(), true, '常驻火焰被拒后仍应继续运行' );
	assert.equal( bi.slab.fireMesh.visible, true, '常驻火焰被拒后仍应可见' );
	d.requestFlash = origReq;

} );

test( 'P2-N1 low 软火苗首帧防脱杆：start(sourceScale=0) 隐藏且矩阵已对齐锚点，首步后在正确位置显形', () => {

	const { d } = makeTestDirector( 'low' );
	const anchor = new THREE.Vector3( - 2.55, 1.15, 0 );
	const ht = d.spawn( 'torch', { position: anchor, sourceScale: 0 } );
	const ti = ht._inst;
	assert.equal( ti.softMesh.visible, false, 'sourceScale=0 初始帧软火苗必须隐藏，防首帧脱杆' );
	const e0 = ti.softMesh.matrixWorld.elements;
	assert.ok( near( e0[ 12 ], anchor.x, 1e-3 ), `初始矩阵 x=${e0[ 12 ]} 应已对齐锚点 ${anchor.x}` );
	ti.setSourceScale( 0.5 );
	d.step();
	assert.equal( ti.softMesh.visible, true, '点火后软火苗应显形' );
	assert.ok( near( ti.softMesh.matrixWorld.elements[ 12 ], anchor.x, 0.05 ), '首步软火苗位置应贴合火把锚点' );

} );

test( '示范清单：D9 已启用且不带 placeholder', () => {

	const d9 = DEMOS.find( ( x ) => x.id === 'D9' );
	assert.ok( d9, 'DEMOS 里应有 D9' );
	assert.ok( ! d9.disabled, 'D9 应已启用' );
	assert.equal( d9.placeholder, undefined, 'D9 真实现不带 placeholder' );

} );

test( 'd9.budget.json 硬读数（若已生成）', () => {

	const p = join( ROOT, 'demo/engine/demos/d9.budget.json' );
	if ( ! existsSync( p ) ) return;
	const doc = JSON.parse( readFileSync( p, 'utf8' ) );
	assert.equal( doc.platform, 'pc' );
	assert.ok( doc._meta && doc._meta.fluid && doc._meta.fluid.rt_kb && typeof doc._meta.fluid.rt_kb.high === 'number' );
	assert.ok( doc._meta.sprite_kb && typeof doc._meta.sprite_kb.high === 'number' );
	const fx = doc.effects[ 0 ];
	assert.ok( fx.texture_kb <= 4096 * 0.90, `high 合计显存 ${fx.texture_kb} > 90% 上限` );
	for ( const t of [ 'high', 'med', 'low' ] ) {

		const cap = FLUID_TIERS[ t ].fxCapKB;
		const rt = doc._meta.fluid.rt_kb[ t ];
		const sp = doc._meta.sprite_kb[ t ];
		assert.ok( rt <= cap * 0.85 + 1e-6, `${t} 流体显存 ${rt} > 85% 上限` );
		assert.ok( rt + sp <= cap * 0.90 + 1e-6, `${t} 合计显存 ${rt + sp} > 90% 上限` );

	}

} );
