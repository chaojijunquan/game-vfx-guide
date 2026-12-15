// D10「溪流冲刷石块（程序化河槽 + 水面）」（ART-D10）纯函数、核心契约与实例单测（FLUID-DESIGN v1.6 §12.2、§14.2）
//
// 运行：node --test tests/engine/d10.test.mjs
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
const { DISTORTION_MAX } = await imp( 'code/threejs/distortion.js' );
const { FLUID_TIERS, gridFor, vramKB, passPlan } = await imp( 'code/threejs/fluid/fluid-core.js' );
const { DEMOS } = await imp( 'demo/engine/demos/index.js' );
const C = await imp( 'code/threejs/recipes/water-core.js' );
const F02 = await imp( 'code/threejs/recipes/F02-water-stream.js' );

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

test( '势流初值 potentialFlowVelocity：离散散度小、石头与岸线内速度严格为 0', () => {

	// 石头内部与岸线外速度必须为 0
	for ( const rock of C.D10_ROCKS ) {

		const v0 = C.potentialFlowVelocity( rock.x, rock.y );
		assert.deepEqual( v0, [ 0, 0 ], `石头中心 (${rock.x}, ${rock.y}) 速度应为 0` );
		const vIn = C.potentialFlowVelocity( rock.x + rock.r * 0.4, rock.y - rock.r * 0.3 );
		assert.deepEqual( vIn, [ 0, 0 ], '石头内部速度应为 0' );

	}

	assert.deepEqual( C.potentialFlowVelocity( 0, 1.55 ), [ 0, 0 ], '上岸线内速度应为 0' );
	assert.deepEqual( C.potentialFlowVelocity( 0, - 1.55 ), [ 0, 0 ], '下岸线内速度应为 0' );

	// 远离障碍物的开阔水域：离散散度极小（≤ 1e-3）且整体沿 +X 流向（≈ 1.2 m/s）
	const eps = 1e-3;
	let maxDiv = 0, tested = 0;
	for ( let x = - 3.4; x <= 3.4; x += 0.35 ) {

		for ( let y = - 0.85; y <= 0.85; y += 0.25 ) {

			if ( C.staticSdf( x, y ) < 0.25 ) continue;
			const vr = C.potentialFlowVelocity( x + eps, y );
			const vl = C.potentialFlowVelocity( x - eps, y );
			const vt = C.potentialFlowVelocity( x, y + eps );
			const vb = C.potentialFlowVelocity( x, y - eps );
			const div = Math.abs( ( vr[ 0 ] - vl[ 0 ] ) / ( 2 * eps ) + ( vt[ 1 ] - vb[ 1 ] ) / ( 2 * eps ) );
			maxDiv = Math.max( maxDiv, div );
			tested ++;

		}

	}

	assert.ok( tested >= 20, `有效开阔水采样点数应 ≥ 20，实得 ${tested}` );
	assert.ok( maxDiv <= 1e-3, `势流初值最大离散散度 ${maxDiv} > 1e-3` );
	const vOpen = C.potentialFlowVelocity( - 3.5, 0 );
	assert.ok( vOpen[ 0 ] > 1.0 && vOpen[ 0 ] < 1.35, `上游来流速度应接近 1.2 m/s，实得 ${vOpen[ 0 ]}` );

} );

test( '岸线 SDF 与石头 SDF：岸外负、河中正、3 块石头均在河道内且互不重叠', () => {

	assert.equal( C.D10_ROCKS.length, 3 );
	for ( let x = - 3.8; x <= 3.8; x += 0.4 ) {

		const yc = C.channelCenterY( x );
		const hw = C.bankHalfWidth( x );
		assert.ok( hw >= 0.75 && hw <= 1.38, `x=${x} 河道半宽 ${hw} 应在合理范围` );
		assert.ok( C.bankSdf( x, yc ) > 0.7, '河道中心应在水内' );
		assert.ok( C.bankSdf( x, yc + hw + 0.15 ) < 0, '上岸应为负' );
		assert.ok( C.bankSdf( x, yc - hw - 0.15 ) < 0, '下岸应为负' );

	}

	for ( let i = 0; i < C.D10_ROCKS.length; i ++ ) {

		const a = C.D10_ROCKS[ i ];
		assert.ok( C.bankSdf( a.x, a.y ) > a.r + 0.15, `石头 ${i} 应在河道内且不压岸` );
		assert.ok( C.staticSdf( a.x, a.y ) < 0, `石头 ${i} 中心 staticSdf 应为负` );
		for ( let j = i + 1; j < C.D10_ROCKS.length; j ++ ) {

			const b = C.D10_ROCKS[ j ];
			const d = Math.hypot( a.x - b.x, a.y - b.y );
			assert.ok( d > a.r + b.r + 0.6, `石头 ${i} 与 ${j} 间距 ${d} 应有足够绕流空间` );

		}

	}

} );

test( '河床深度函数与水色映射单调：岸上 0、向河心递增，深水更暗更饱和', () => {

	const x = 0.0;
	const yc = C.channelCenterY( x );
	const hw = C.bankHalfWidth( x );
	assert.equal( C.waterDepth( x, yc + hw + 0.2 ), 0, '干岸水深必须为 0' );
	let prevD = - 1;
	for ( const frac of [ 1.05, 0.95, 0.75, 0.45, 0.0 ] ) {

		const d = C.waterDepth( x, yc + hw * frac );
		assert.ok( d >= prevD - 1e-6, `向河心移动水深应单调不减：frac=${frac}, d=${d}, prev=${prevD}` );
		prevD = d;

	}

	assert.ok( prevD >= 0.18 && prevD <= 0.30, `河心水深 ${prevD} m 应在浅溪范围` );

	// 水色随深度单调变深（亮度单调不增）
	for ( const noon of [ 0, 1 ] ) {

		let prevLum = Infinity;
		for ( const dep of [ 0.0, 0.04, 0.10, 0.16, 0.22 ] ) {

			const c = C.waterColorForDepth( dep, noon );
			const lum = 0.2126 * c[ 0 ] + 0.7152 * c[ 1 ] + 0.0722 * c[ 2 ];
			assert.ok( lum <= prevLum + 1e-6, `noon=${noon} dep=${dep} 亮度 ${lum} 应随深度单调变暗（prev=${prevLum}）` );
			prevLum = lum;

		}

	}

} );

test( 'foamReactionCpu：仅在迎流面、高旋度、上游来流噪声处注入，背流面不注入，B 通道为 |u\'| 与 |curl| 低通', () => {

	const mkCtx = ( over = {} ) => Object.assign( {
		state: [ 0, 0, 0, 0 ],
		velocity: [ 1.2, 0 ],
		ambient: [ 1.2, 0 ],
		frame: [ 0, 0 ],
		curl: 0,
		sdf: 8.0,
		sdfGrad: [ - 1, 0 ],
		pos: [ 0, 0 ],
		world: [ 4.3, 0.26, 0 ],
		dt: 1 / 60,
		step: 10,
		seed: 7,
		hash: () => 0.5,
		params: [ 1, 0, 0, 0, 0, 0, 0, 0 ]
	}, over );

	// 1) 石头迎流面（sdf ∈ (0, 1.72) 且 v · ∇sdf < 0）→ 注入泡沫；超出紧凑带宽（sdf = 2.2）不注入
	const imp = C.foamReactionCpu( mkCtx( { sdf: 1.0, sdfGrad: [ - 1, 0 ], velocity: [ 1.2, 0 ] } ) );
	assert.ok( imp[ 0 ] > 0.01, `迎流面应注入泡沫，实得 ${imp[ 0 ]}` );
	const impFar = C.foamReactionCpu( mkCtx( { sdf: 2.2, sdfGrad: [ - 1, 0 ], velocity: [ 1.2, 0 ] } ) );
	assert.equal( impFar[ 0 ], 0, `超出紧缩迎流带宽（sdf=2.2）不应注入泡沫，实得 ${impFar[ 0 ]}` );

	// 2) 石头背流面（sdf < 2 但 v · ∇sdf > 0，低旋度）→ 不注入泡沫
	const lee = C.foamReactionCpu( mkCtx( { sdf: 1.6, sdfGrad: [ 1, 0 ], velocity: [ 1.2, 0 ], curl: 0.1 } ) );
	assert.equal( lee[ 0 ], 0, `背流面低旋度不应注入泡沫，实得 ${lee[ 0 ]}` );

	// 3) 高旋度区（|curl| 大且越过左入口区）→ 注入泡沫
	const vort = C.foamReactionCpu( mkCtx( { sdf: 6.0, curl: 18.0, pos: [ 0, 0 ] } ) );
	assert.ok( vort[ 0 ] > 0.004, `高旋度区应注入泡沫，实得 ${vort[ 0 ]}` );

	// 4) 开阔平流区（低旋度、非上游、远离障碍）→ 不注入泡沫
	const calm = C.foamReactionCpu( mkCtx( { sdf: 6.0, curl: 0.2, pos: [ 0, 0 ] } ) );
	assert.equal( calm[ 0 ], 0, `开阔平流区不应注入泡沫，实得 ${calm[ 0 ]}` );

	// 5) 上游来流稀疏噪声：hash 高时注入，hash 低时不注入
	const inflowHi = C.foamReactionCpu( mkCtx( { pos: [ - 3.6, 0 ], sdf: 6.0, hash: () => 0.996 } ) );
	const inflowLo = C.foamReactionCpu( mkCtx( { pos: [ - 3.6, 0 ], sdf: 6.0, hash: () => 0.2 } ) );
	assert.ok( inflowHi[ 0 ] > 0, '上游高哈希处应有稀疏来流白沫' );
	assert.equal( inflowLo[ 0 ], 0, '上游低哈希处不注入' );

	// 6) B 通道（index 2）：|u'| 与 |curl| 低通（随扰动增大而升高，且单步平滑逼近而非跳变）
	const bStep = C.foamReactionCpu( mkCtx( { velocity: [ 2.2, 0.8 ], ambient: [ 1.2, 0 ], curl: 3.0, state: [ 0, 0, 0, 0 ] } ) );
	assert.ok( bStep[ 2 ] > 0 && bStep[ 2 ] < 0.5, `B 通道应平滑低通上升，实得 ${bStep[ 2 ]}` );

	// 7) 返修 B-1 / P1-1：迎流面带宽收敛（≤ 1.8 格）且高旋度门槛提高（≥ 10.0）防止满槽铺底白沫
	assert.ok( C.D10_FOAM.sdfOuterHi <= 1.8, `sdfOuterHi=${C.D10_FOAM.sdfOuterHi} 应收紧至 ≤ 1.8 格` );
	assert.ok( C.D10_FOAM.curlThr >= 10.0, `curlThr=${C.D10_FOAM.curlThr} 应提高至 ≥ 10.0 避免开阔水漫灌泡沫` );

	// 8) 返修 B-1：初始稳态泡沫场 initialWaterState（石内/岸内为 0，上游开阔水为 0，石头迎流面与下游尾迹非零）
	assert.equal( typeof C.initialWaterState, 'function', 'water-core 应导出 initialWaterState 消除首帧骤变' );
	const r0 = C.D10_ROCKS[ 0 ];
	const stInRock = C.initialWaterState( r0.x, r0.y );
	assert.deepEqual( stInRock, [ 0, 0, 0, 0 ], '石头内部初始状态必须为 0' );
	const stBank = C.initialWaterState( 0, 1.5 );
	assert.deepEqual( stBank, [ 0, 0, 0, 0 ], '岸上初始状态必须为 0' );
	const stOpen = C.initialWaterState( - 2.8, 0.0 );
	assert.equal( stOpen[ 0 ], 0, '上游开阔水面初始泡沫应为 0（保持清澈）' );
	const stBow = C.initialWaterState( r0.x - r0.r - 0.04, r0.y );
	const stWake = C.initialWaterState( r0.x + r0.r + 0.35, r0.y + 0.14 );
	assert.ok( stBow[ 0 ] > 0.15, `石头迎流面初始泡沫应 > 0.15，实得 ${stBow[ 0 ]}` );
	assert.ok( stWake[ 0 ] > 0.08, `石头下游尾迹初始泡沫应 > 0.08，实得 ${stWake[ 0 ]}` );

} );

test( '解析环波 ringWave：t < 0 为 0、半径单调外扩、振幅单调衰减、环心按 A 平移、静态障碍内为 0', () => {

	const p0 = C.D10_PEBBLE.drop;
	const A = [ C.D10_STREAM_SPEED, 0 ];
	// t <= 0 为 0
	const wNeg = C.ringWave( 0.2, - 0.1 );
	assert.equal( wNeg.height, 0 );
	assert.equal( wNeg.slope, 0 );
	assert.equal( wNeg.amp, 0 );

	// 半径随时间单调外扩，振幅在 t >= 0.05 s 后单调衰减
	let prevR = 0, prevA = Infinity;
	for ( const dt of [ 0.08, 0.18, 0.32, 0.55, 0.90, 1.40 ] ) {

		const w = C.ringWave( 0.2, dt );
		assert.ok( w.radius > prevR, `dt=${dt} 环波半径 ${w.radius} 应单调外扩（prev=${prevR}）` );
		assert.ok( w.amp < prevA, `dt=${dt} 环波振幅 ${w.amp} 应单调衰减（prev=${prevA}）` );
		prevR = w.radius;
		prevA = w.amp;

	}

	// 环心随环境来流 A 平移：center(t) = p0 + A * (t - t0)
	const c05 = C.ringCenter( p0, A, 0.5 );
	assert.ok( near( c05[ 0 ], p0[ 0 ] + A[ 0 ] * 0.5, 1e-6 ) );
	assert.ok( near( c05[ 1 ], p0[ 1 ] + A[ 1 ] * 0.5, 1e-6 ) );

	// 静态障碍（石头与岸线）内为 0，障碍外 1 格内平滑淡入
	const dx = 1 / 30;
	const insideRock = C.ringWaveAt( C.D10_ROCKS[ 0 ].x, C.D10_ROCKS[ 0 ].y, p0, A, 0.35, dx );
	assert.equal( insideRock.height, 0, '石头内环波必须为 0' );
	assert.equal( insideRock.slope, 0, '石头内环波坡度必须为 0' );
	const insideBank = C.ringWaveAt( 0, 1.55, p0, A, 0.35, dx );
	assert.equal( insideBank.height, 0, '岸线内环波必须为 0' );

	// 开阔水面主峰处环波高度与坡度显著非零
	const rPeak = C.ringWave( 0, 0.25 ).radius;
	const ctr = C.ringCenter( p0, A, 0.25 );
	const onCrest = C.ringWaveAt( ctr[ 0 ] + rPeak, ctr[ 1 ], p0, A, 0.25, dx );
	assert.ok( Math.abs( onCrest.height ) > 1e-3 || Math.abs( onCrest.slope ) > 1e-3, '开阔水环峰处环波应显著非零' );

} );

test( '湿痕曲线 wetMarkCurve：3–6 s 变干、t < 0 为 0；折射幅度限幅支持 scale ≠ 1', () => {

	assert.equal( C.wetMarkCurve( - 0.1 ), 0 );
	assert.equal( C.wetMarkCurve( 0 ), 0 );
	assert.ok( C.wetMarkCurve( 0.2 ) > 0.85, '溅湿后迅速达到峰值' );
	assert.ok( C.wetMarkCurve( 2.0 ) > 0.2, '2 s 时湿痕仍清晰可见' );
	assert.ok( C.wetMarkCurve( 2.0 ) > C.wetMarkCurve( 3.5 ), '湿痕随时间变干' );
	assert.equal( C.wetMarkCurve( 6.0 ), 0, '6 s 内彻底变干' );
	assert.ok( C.D10_WET_DRY_S >= 3.0 && C.D10_WET_DRY_S <= 6.0, `干透时长 ${C.D10_WET_DRY_S} s 必须在 3–6 s` );

	// 折射幅度限幅（scale ≠ 1 同样不超 DISTORTION_MAX 防折叠）
	for ( const sc of [ 0.5, 1.0, 1.8, 3.5, 10.0 ] ) {

		const a = C.refractionAmp( 0.012, sc );
		assert.ok( a > 0 && a <= DISTORTION_MAX + 1e-9, `scale=${sc} 折射幅度 ${a} 超过上限 ${DISTORTION_MAX}` );

	}

} );

test( '三档配置、显存与每步 pass：严格递减、low 关折射/焦散/涡量、显存 ≤ 85% 硬门槛、pass ≤ stepPassBudget', () => {

	const kb = {};
	for ( const tier of [ 'high', 'med', 'low' ] ) {

		const tc = C.D10_TIERS[ tier ];
		const g = gridFor( C.D10_STREAM_SIZE, tier, { cellsPerM: tc.cellsPerM, k: tc.k } );
		kb[ tier ] = vramKB( g, { curl: FLUID_TIERS[ tier ].curl, baked: true } );
		assert.ok( kb[ tier ] <= FLUID_TIERS[ tier ].vramCapKB, `${tier} 显存 ${kb[ tier ]} KB > 85% 硬门槛 ${FLUID_TIERS[ tier ].vramCapKB}` );
		const passes = passPlan( tier ).length;
		assert.ok( passes <= FLUID_TIERS[ tier ].stepPassBudget, `${tier} 每步 pass ${passes} > ${FLUID_TIERS[ tier ].stepPassBudget}` );

	}

	assert.ok( kb.high > kb.med && kb.med > kb.low, '三档显存应严格递减' );
	assert.equal( C.D10_TIERS.high.refraction, true );
	assert.equal( C.D10_TIERS.med.refraction, true );
	assert.equal( C.D10_TIERS.low.refraction, false );
	assert.equal( C.D10_TIERS.high.caustics, true );
	assert.equal( C.D10_TIERS.med.caustics, true );
	assert.equal( C.D10_TIERS.low.caustics, false );
	assert.equal( C.D10_TIERS.low.vorticity, 0, 'low 档涡量应关闭' );
	assert.deepEqual( [ C.D10_TIERS.high.droplets, C.D10_TIERS.med.droplets, C.D10_TIERS.low.droplets ], [ 40, 24, 12 ] );
	for ( const tier of [ 'high', 'med', 'low' ] ) {

		assert.ok( typeof C.D10_TIERS[ tier ].foamGain === 'number' && C.D10_TIERS[ tier ].foamGain > 0,
			`D10_TIERS.${tier}.foamGain 应显式收口进 water-core 常数` );

	}

} );

test( '配方契约：maxPool 显式、每实例资源独立、材质先设再 addMesh、onTier 仅调 sim.setTier、?layers= 零随机流漂移、requestFlash 拒绝生效', () => {

	const def = F02.waterStreamDef( { backend: 'cpu' } );
	assert.ok( Number.isInteger( def.maxPool ) && def.maxPool >= 1 && def.maxPool <= 2, `maxPool 必须显式且紧凑，实得 ${def.maxPool}` );

	const scene = new THREE.Scene();
	const camera = new THREE.PerspectiveCamera( 42, 16 / 9, 0.1, 100 );
	camera.position.set( 4.3, 3.2, 6.4 );
	camera.lookAt( 4.3, 0.25, 0 );
	camera.updateMatrixWorld( true );

	const d1 = new VFXDirector( FAKE_RENDERER, scene, camera, { tier: 'high', seed: 7 } );
	d1.usePipeline( { mrt: true, distortion: true } );
	d1.register( F02.waterStreamDef( { id: 'stream', backend: 'cpu' } ) );
	const h1 = d1.spawn( 'stream', { position: new THREE.Vector3( 4.3, 0, 0 ) } );
	const i1 = h1._inst;

	const d2 = new VFXDirector( FAKE_RENDERER, scene, camera, { tier: 'high', seed: 7 } );
	d2.usePipeline( { mrt: true, distortion: true } );
	d2.register( F02.waterStreamDef( { id: 'stream', backend: 'cpu' } ) );
	const h2 = d2.spawn( 'stream', { position: new THREE.Vector3( 4.3, 0, 0 ) } );
	const i2 = h2._inst;

	// 每实例 GPU/uniform 资源完全独立
	assert.notEqual( i1.sim, i2.sim );
	assert.notEqual( i1.waterUniforms.time, i2.waterUniforms.time );
	assert.notEqual( i1.waterMesh.material, i2.waterMesh.material );

	// 材质在 addMesh 前已设好（非默认空材质且已登记进 meshes）
	assert.ok( i1.meshes.includes( i1.waterMesh ), 'waterMesh 应经 addMesh 登记' );
	assert.ok( i1.waterMesh.material && i1.waterMesh.material.colorNode, 'waterMesh 材质应在 addMesh 前设好' );

	// ?layers= 只改可见性，不改变随机流与模拟状态
	i2.setLayerMask( new Set( [ 'water' ] ) );
	for ( let s = 0; s < 12; s ++ ) {

		d1.step();
		d2.step();

	}

	assert.equal( i1.rng.state, i2.rng.state, '?layers= 不得改变实例随机流状态' );
	const st1 = i1.sim.fluid.stateCur, st2 = i2.sim.fluid.stateCur;
	assert.equal( st1.length, st2.length );
	for ( let k = 0; k < st1.length; k ++ ) assert.equal( st1[ k ], st2[ k ], '?layers= 不得改变流体状态' );

	// onTier 显式消费 sim.setTier 返回值 { ok } 并按返回值切显示（P2-1）
	const origSetTier = i1.sim.setTier.bind( i1.sim );
	i1.sim.setTier = () => ( { ok: false, reason: 'quota', restarted: false } );
	i1.onTier( 'low' );
	assert.equal( i1.waterMesh.visible, false, 'sim.setTier 返回 ok=false 时必须隐藏流体水面网格' );
	assert.equal( i1.causticsMesh.visible, false, 'sim.setTier 返回 ok=false 时必须隐藏焦散网格' );
	i1.sim.setTier = origSetTier;
	d1.setTier( 'low' );
	assert.equal( i1.sim.tier, 'low' );
	assert.equal( i1.waterMesh.visible, true, '恢复 ok=true 后水面恢复可见' );
	assert.equal( i1.causticsMesh.visible, false, 'low 档焦散网格必须隐藏' );
	assert.equal( i1.refractMesh.userData.vfxWant, false, 'low 档折射网格必须关闭' );
	d1.setTier( 'high' );
	assert.equal( i1.sim.tier, 'high' );
	assert.equal( i1.causticsMesh.visible, true, '升回 high 档焦散恢复可见' );
	assert.equal( i1.refractMesh.userData.vfxWant, true, '升回 high 档折射恢复开启' );

	// setGlintDisplay 独立切太阳闪点显示（供 d10.py 实测非假绿闪点面积，不改随机流）
	assert.equal( typeof i1.setGlintDisplay, 'function', 'WaterStreamInstance 应提供 setGlintDisplay(on)' );
	const rngBeforeGlint = i1.rng.state;
	i1.setGlintDisplay( false );
	assert.equal( i1.waterUniforms.glintDisplay.value, 0 );
	i1.setGlintDisplay( true );
	assert.equal( i1.waterUniforms.glintDisplay.value, 1 );
	assert.equal( i1.rng.state, rngBeforeGlint, 'setGlintDisplay 不得消耗随机流' );

	// requestFlash 拒绝路径：被拒时闪点/溅光增益压低，常驻水面仍照常可见
	d1.requestFlash = () => 0;
	i1.triggerSplash( 0, 0.35, 5.2 );
	d1.step();
	assert.equal( i1.lastFlashGrant, 0, 'requestFlash 拒绝返回值应被记录与采纳' );
	assert.equal( i1.waterMesh.visible, true, 'requestFlash 拒绝后常驻水流保持可见' );

	d1.dispose();
	d2.dispose();

} );

test( '源码与自包含守卫：water-core 不导 three、无 ../../ 越级导入、无直接 .material = 赋流体网格', () => {

	const coreSrc = readFileSync( join( ROOT, 'code/threejs/recipes/water-core.js' ), 'utf8' );
	const recipeSrc = readFileSync( join( ROOT, 'code/threejs/recipes/F02-water-stream.js' ), 'utf8' );
	const demoSrc = readFileSync( join( ROOT, 'demo/engine/demos/d10.js' ), 'utf8' );

	assert.ok( ! /from\s+['"]three/.test( coreSrc ), 'water-core.js 严禁 import three' );
	assert.ok( ! coreSrc.includes( '../../' ), 'water-core.js 严禁出现 ../../' );
	assert.ok( ! recipeSrc.includes( '../../' ), 'F02-water-stream.js 严禁出现 ../../' );
	assert.ok( ! /(?:waterMesh|slab\.(?:fireMesh|smokeMesh))\.material\s*=/.test( recipeSrc + '\n' + demoSrc ),
		'运行中换材质必须走 slab.swapMaterial，禁止直接给流体网格赋 .material =' );
	assert.ok( recipeSrc.includes( 'swapMaterial' ), 'F02 应通过 slab.swapMaterial 切换调试材质' );
	assert.ok( ! /sim\.tier\s*===\s*['"]low['"]\s*\?/.test( recipeSrc ),
		'P2-1：禁止在 update() 内硬编码 tier === "low" 泡沫增益三元式，应从 D10_TIERS 读取' );

} );

test( '示范清单与预算 JSON：D10 已启用且不带 placeholder，d10.budget.json 通过硬读数检查', () => {

	const d10 = DEMOS.find( ( d ) => d.id === 'D10' );
	assert.ok( d10, 'D10 应在 DEMOS 清单中' );
	assert.ok( ! d10.disabled, 'D10 真实现不得带 disabled' );
	assert.ok( ! d10.placeholder, 'D10 真实现不得带 placeholder' );

	const bPath = join( ROOT, 'demo/engine/demos/d10.budget.json' );
	assert.ok( existsSync( bPath ), 'demo/engine/demos/d10.budget.json 必须存在' );
	const doc = JSON.parse( readFileSync( bPath, 'utf8' ) );
	const fx = doc.effects.find( ( e ) => e.id === 'D10-stream' );
	assert.ok( fx, 'd10.budget.json 应含 D10-stream' );
	assert.ok( fx.overdraw_layers <= 4, `high overdraw ${fx.overdraw_layers} > 4` );
	assert.ok( fx.texture_kb <= 4096, `high texture_kb ${fx.texture_kb} > 4096` );
	assert.ok( doc._meta && doc._meta.fluid && doc._meta.fluid.rt_kb, '应含 _meta.fluid.rt_kb' );

} );
