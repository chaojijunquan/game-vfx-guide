// fluid-slab.test.mjs —— FluidSlab / 显示材质 / FluidLight 的 Node 单测（FLUID-DESIGN v1.6 §12.1 #29、§4.3、§7.1、§9.2）。
// 照 d8.test.mjs 的 vendor 钩子在 Node 里建 VFXDirector（假渲染器）与 CPU 后端的 FluidSlab；不碰 GPU。
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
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
const { VFXDirector, VFXInstance } = await imp( 'code/threejs/director.js' );
const { vfxMrtOn, markVfxMaterial } = await imp( 'code/threejs/post.js' );
const { RENDER_ORDER } = await imp( 'code/threejs/shade-core.js' );
const { createFluidSim } = await imp( 'code/threejs/fluid/fluid-sim.js' );
const { FluidSlab, SLAB_ORDER } = await imp( 'code/threejs/fluid/fluid-billboard.js' );
const M = await imp( 'code/threejs/fluid/fluid-material.js' );
const { FluidLight, fluidLightModel, FLUID_LIGHT } = await imp( 'code/threejs/fluid/fluid-light.js' );
const C = await imp( 'code/threejs/fluid/fluid-core.js' );

const FAKE_RENDERER = { backend: { isWebGPUBackend: true }, outputColorSpace: THREE.SRGBColorSpace };
const H = 1 / 60;
const TORCH = { size: [ 1.4, 1.3 ], tier: 'high', channels: 'fire', high: { cellsPerM: 16 }, med: { cellsPerM: 12 }, low: { cellsPerM: 8 } };
const SRC = [ { at: [ 0, 0.16 ], r: [ 0.08, 0.05 ], fuel: 3, heat: 1.6, velocity: [ 0, 1.0 ], noise: 0.45 } ];

function scene() {

	const sc = new THREE.Scene();
	const cam = new THREE.PerspectiveCamera( 50, 16 / 9, 0.1, 100 );
	cam.position.set( 0, 1.2, 4 );
	cam.lookAt( 0, 0.8, 0 );
	cam.updateMatrixWorld();
	return { sc, cam };

}

function makeSlab( o = {} ) {

	const sim = createFluidSim( null, Object.assign( { backend: 'cpu', director: o.director || {} }, TORCH, o.sim || {} ) );
	sim.reset( 3 );
	const slab = new FluidSlab( sim, Object.assign( { renderer: FAKE_RENDERER, director: o.director || null }, o.slab || {} ) );
	return { sim, slab };

}

/** 在 Node 里打桩 generateUUID 计数（three 建对象会调）。 */
function uuidCounter() {

	const orig = THREE.MathUtils.generateUUID;
	let n = 0;
	THREE.MathUtils.generateUUID = function () {

		n ++;
		return orig.apply( this, arguments );

	};
	return { get n() {

		return n;

	}, restore() {

		THREE.MathUtils.generateUUID = orig;

	} };

}

test( '#29 换材质同步 MRT：usePipeline 换档后 swapMaterial 换上的材质与 director._mrt 一致；直接赋值的对照必红；swapMaterial 不新建 three 对象', () => {

	const { sc, cam } = scene();
	const d = new VFXDirector( FAKE_RENDERER, sc, cam, { tier: 'high', seed: 1 } );
	d.usePipeline( { mrt: true } );
	const { sim, slab } = makeSlab( { director: d } );
	const mats = M.fluidFireMaterials( sim );
	slab.setMaterials( mats ); // 先设材质再 addMesh（addMesh 在登记那一刻挂 MRT）
	// 模拟配方在实例里 addMesh：登记时按 director._mrt 挂 MRT
	d.register( { id: 'fluid-test', maxPool: 1, preload: 1, budget: { maxParticles: 0 }, factory: ( dir, def ) => {

		const inst = new VFXInstance( dir, def );
		inst.addMesh( slab.smokeMesh );
		inst.addMesh( slab.fireMesh );
		return inst;

	} } );
	d.preload( 'fluid-test', 1 );
	d.usePipeline( { mrt: false } ); // 读数关 + low
	d.usePipeline( { mrt: true } );
	assert.equal( vfxMrtOn( mats.fire ), true, '挂着的材质随管线同步' );
	const debugMat = M.fluidDebugMaterial( sim );
	markVfxMaterial( debugMat );
	d.usePipeline( { mrt: false } );
	const u = uuidCounter();
	try {

		slab.swapMaterial( slab.fireMesh, debugMat );
		assert.equal( vfxMrtOn( debugMat ), d._mrt, '换上的调试材质 MRT = director._mrt（关）' );
		d.usePipeline( { mrt: true } );
		slab.swapMaterial( slab.fireMesh, mats.fire );
		assert.equal( vfxMrtOn( mats.fire ), d._mrt, '换回原材质后与管线一致（开）' );
		// 奇偶步两份显示材质的退路同测
		const odd = M.fluidFireMaterials( sim ).fire;
		markVfxMaterial( odd );
		d.usePipeline( { mrt: false } );
		const n0 = u.n;
		slab.swapMaterial( slab.fireMesh, mats.fire );
		assert.equal( u.n, n0, 'swapMaterial 不调 generateUUID' );
		assert.equal( vfxMrtOn( mats.fire ), false );
		slab.swapMaterial( slab.fireMesh, odd );
		assert.equal( vfxMrtOn( odd ), false );
		// 对照：直接赋值（不经 swapMaterial）时不一致——这条读数必红
		d.usePipeline( { mrt: true } );
		const raw = M.fluidDebugMaterial( sim );
		markVfxMaterial( raw );
		slab.fireMesh.material = raw;
		assert.notEqual( vfxMrtOn( raw ), d._mrt, '对照：直接赋值不同步 MRT' );

	} finally {

		u.restore();

	}

} );

test( '显示材质：只设 colorNode / opacityNode（不设 fragmentNode）；火烟均按覆盖率合成；renderOrder 烟 0 < 火 5 < 盖片 6（= RENDER_ORDER.body + 1）', () => {

	const { sim, slab } = makeSlab( { slab: { cap: true } } );
	const mats = M.fluidFireMaterials( sim );
	slab.setMaterials( mats );
	for ( const m of [ mats.fire, mats.smoke, M.fluidSmokeOnlyMaterial( sim ), M.fluidDustMaterial( sim ), M.fluidDebugMaterial( sim ) ] ) {

		assert.equal( m.fragmentNode ?? null, null, `${m.name} 不设 fragmentNode` );
		assert.ok( m.colorNode, `${m.name} 有 colorNode` );

	}

	assert.equal( mats.fire.blending, THREE.NormalBlending );
	assert.notEqual( mats.smoke.blending, THREE.AdditiveBlending );
	assert.equal( slab.smokeMesh.renderOrder, RENDER_ORDER.smoke );
	assert.equal( slab.fireMesh.renderOrder, RENDER_ORDER.body );
	assert.equal( slab.cap.renderOrder, RENDER_ORDER.body + 1 );
	assert.deepEqual( [ SLAB_ORDER.smoke, SLAB_ORDER.fire, SLAB_ORDER.cap ], [ 0, 5, 6 ] );
	assert.ok( slab.smokeMesh.renderOrder < slab.fireMesh.renderOrder && slab.fireMesh.renderOrder < slab.cap.renderOrder );

} );

test( '烟在火锋内让位（第 5 次返修）：smokeAlphaCpu = (1 − e^(−κ·soot)) × (1 − hotMask · smoothstep(FIRE_GLOW, FIRE_GLOW + front, T))；缺省让位，显式 false 关闭', () => {

	const k = C.SMOKE_LOOK.kappa, f = 0.12;
	const base = 1 - Math.exp( - k * 0.8 );
	assert.ok( Math.abs( C.smokeAlphaCpu( { soot: 0.8, T: 0, front: f, hotMask: 1 } ) - base ) < 1e-12, '冷烟不变' );
	assert.ok( Math.abs( C.smokeAlphaCpu( { soot: 0.8, T: C.FIRE_GLOW, front: f, hotMask: 1 } ) - base ) < 1e-12, '发光阈值处不变' );
	assert.equal( C.smokeAlphaCpu( { soot: 0.8, T: C.FIRE_GLOW + f, front: f, hotMask: 1 } ), 0, '火锋满值处烟透明' );
	const mid = C.smokeAlphaCpu( { soot: 0.8, T: C.FIRE_GLOW + f / 2, front: f, hotMask: 1 } );
	assert.ok( Math.abs( mid - base * 0.5 ) < 1e-12, `火锋中点烟 α 减半：${mid}` );
	assert.ok( Math.abs( C.smokeAlphaCpu( { soot: 0.8, T: 2, front: f, hotMask: 0 } ) - base ) < 1e-12, 'hotMask 0 时等于原公式' );
	assert.equal( C.smokeAlphaCpu( { soot: 0.8, T: 2, front: f } ), 0, '缺省热区让位' );
	const { sim } = makeSlab();
	assert.equal( M.fluidFireMaterials( sim ).uniforms.hotMask.value, 1, '材质缺省让位' );
	assert.equal( M.fluidFireMaterials( sim, { smokeHotMask: false } ).uniforms.hotMask.value, 0 );
	assert.equal( M.fluidFireMaterials( sim, { smokeHotMask: true } ).uniforms.hotMask.value, 1 );

} );

test( '显示节点换绑（§4.3）：奇数步与偶数步后 state / statePrev 的 .value 都是最新那份，网格 material 引用不变', () => {

	const { sim, slab } = makeSlab();
	const mats = M.fluidFireMaterials( sim );
	slab.setMaterials( mats );
	const mat0 = slab.fireMesh.material;
	const n = sim.displayNodes();
	const seen = [];
	for ( let k = 1; k <= 4; k ++ ) {

		sim.setSources( SRC );
		sim.step( H );
		// CPU 后端：槽 0 = 本步写的那份、槽 1 = 另一份（GPU 后端的奇偶换绑由 fluid_check.py display-nodes 在两后端实测）
		const g = sim.fluid.g, len = g.sx * g.sy * 4;
		assert.deepEqual( Array.from( n.state.value.image.data.subarray( 0, len ) ), Array.from( sim.fluid.stateCur.subarray( 0, len ) ), `第 ${k} 步 state 是最新` );
		assert.deepEqual( Array.from( n.statePrev.value.image.data.subarray( 0, len ) ), Array.from( sim.fluid.statePrev.subarray( 0, len ) ), `第 ${k} 步 statePrev 是上一份` );
		assert.notEqual( n.state.value, n.statePrev.value );
		seen.push( n.state.value );
		assert.equal( slab.fireMesh.material, mat0 );

	}

	assert.equal( n.time.value, sim.time, 'time 节点跟模拟时间' );

} );

/**
 * 不出图的空渲染器：FluidSim（GPU 后端）的 pass 调度只调这些方法；render 什么都不做（Node 里没有 GPU）。
 * 只用来测 GPU 后端的 CPU 侧逻辑（显示 uniform、奇偶换绑），数值由 fluid_check.py 在浏览器两后端测。
 */
function nullGpu() {

	let target = null;
	return { backend: { isWebGPUBackend: true }, info: { render: { frame: 0 } }, autoClear: true,
		getRenderTarget: () => target, setRenderTarget: ( t ) => {

			target = t;

		}, getMRT: () => null, setMRT() {}, render() {} };

}

test( '#18 两步插值落到显示节点（第 2 次返修 P1）：low 推进帧 0.25、不推进帧 0.75 —— 两后端 displayNodes().mixWeight.value 每步都跟 sim.mixWeight（不只看 sim.mixWeight）', () => {

	const seq = ( sim ) => {

		sim.reset( 3 );
		const n = sim.displayNodes(), w = [];
		for ( let i = 0; i < 6; i ++ ) {

			sim.setSources( SRC );
			sim.step( H );
			w.push( [ sim.mixWeight, n.mixWeight.value ] );

		}

		return w;

	};

	const want = [ 0.25, 0.75, 0.25, 0.75, 0.25, 0.75 ];
	const cpu = createFluidSim( null, Object.assign( { backend: 'cpu' }, TORCH, { tier: 'low' } ) );
	const gpu = createFluidSim( nullGpu(), Object.assign( { backend: 'gpu' }, TORCH, { tier: 'low' } ) );
	assert.equal( gpu.backend, 'gpu' );
	for ( const [ name, s ] of [ [ 'cpu', cpu ], [ 'gpu', gpu ] ] ) {

		const w = seq( s );
		assert.deepEqual( w.map( ( x ) => x[ 0 ] ), want, `${name} sim.mixWeight` );
		assert.deepEqual( w.map( ( x ) => x[ 1 ] ), want, `${name} 显示节点 mixWeight（材质里 mix(statePrev, state, w) 读的就是它）` );

	}

	// high（60 Hz）恒为 1；low → high 换档后的第一步也回到 1
	const g2 = createFluidSim( nullGpu(), Object.assign( { backend: 'gpu' }, TORCH, { tier: 'low' } ) );
	g2.reset( 1 );
	g2.step( H );
	assert.equal( g2.displayNodes().mixWeight.value, 0.25 );
	g2.setTier( 'high' );
	g2.step( H );
	assert.equal( g2.displayNodes().mixWeight.value, 1, 'high 推进后显示权重 1' );
	for ( const s of [ cpu, gpu, g2 ] ) s.dispose();

} );

test( '§4.7 回退阶梯（第 2 次返修 P2）：探测结果 → 级别；第 2 级强制 RGBA16F（全部目标 RGBA、显存按 8 B/像素记、note 写明）；第 3 级自动 CPU（low 网格 30 Hz、HUD「流体：CPU 回退」、不占 GPU pass 预算）', () => {

	const ok = { ok: true, formats: { R: true, RG: true, RGBA: true } };
	const rgbaOnly = { ok: false, formats: { R: false, RG: true, RGBA: true } };
	const none = { ok: false, formats: { R: false, RG: false, RGBA: false } };
	assert.deepEqual( [ C.fluidFallback( ok ).level, C.fluidFallback( rgbaOnly ).level, C.fluidFallback( none ).level ], [ 1, 2, 3 ] );
	assert.equal( C.fluidFallback( null ).level, 0, '没探测过：按第 1 级走、标 0（未探测）' );
	assert.equal( C.fluidFallback( ok ).note, '' );
	assert.equal( C.fluidFallback( none ).note, '流体：CPU 回退' );
	// 第 1 级（探测通过）：GPU 原生格式
	const g1 = createFluidSim( nullGpu(), Object.assign( { detect: ok }, TORCH ) );
	assert.equal( g1.backend, 'gpu' );
	assert.equal( g1.info().fallbackLevel, 1 );
	assert.equal( g1.rt.vel[ 0 ].texture.format, THREE.RGFormat );
	assert.equal( g1.rt.p[ 0 ].texture.format, THREE.RedFormat );
	// 第 2 级：R / RG 不可渲染 → 全部 RGBA16F；强制开关 halfFormats: 'rgba' 同一条路
	const g2 = createFluidSim( nullGpu(), Object.assign( { detect: rgbaOnly }, TORCH ) );
	const g2f = createFluidSim( nullGpu(), Object.assign( { backend: 'gpu', halfFormats: 'rgba' }, TORCH ) );
	for ( const s of [ g2, g2f ] ) {

		assert.equal( s.backend, 'gpu' );
		for ( const rt of [ ...s.rt.vel, ...s.rt.p, s.rt.div, s.rt.curl, s.rt.obs, ...s.rt.state ] ) assert.equal( rt.texture.format, THREE.RGBAFormat );
		// 显存：速度 RG 4 → 8 B、标量 R 2 → 8 B，多出的正好是这些目标的像素数 × 增量（状态、障碍本来就是 RGBA）
		const px = ( rt ) => rt.width * rt.height;
		const extra = ( s.rt.vel.reduce( ( a, rt ) => a + px( rt ) * 4, 0 ) + [ ...s.rt.p, s.rt.div, s.rt.curl ].reduce( ( a, rt ) => a + px( rt ) * 6, 0 ) ) / 1024;
		assert.ok( Math.abs( s.info().allocatedKB - g1.info().allocatedKB - extra ) < 1e-9, `RGBA 显存 ${s.info().allocatedKB} = 原生 ${g1.info().allocatedKB} + ${extra}` );
		assert.match( s.info().note, /RGBA16F/ );

	}

	assert.equal( g2.info().fallbackLevel, 2 );
	// 第 3 级：半浮点都不可渲染 → CpuFluidSim，low 网格、30 Hz，HUD 文本
	const dir = {};
	const c3 = createFluidSim( null, Object.assign( { detect: none, director: dir }, TORCH ) );
	assert.equal( c3.backend, 'cpu' );
	assert.equal( c3.info().note, '流体：CPU 回退' );
	assert.equal( c3.info().fallbackLevel, 3 );
	assert.deepEqual( c3.gridFor( 'high' ), c3.gridFor( 'low' ), '三档都用 low 网格' );
	assert.equal( c3.hzFor( 'high' ), 30 );
	// CPU 后端不占 GPU pass 预算：同一 director 下两个 27 pass 的 GPU sim 照样拿满名额
	const ga = createFluidSim( nullGpu(), Object.assign( { backend: 'gpu', director: dir }, TORCH ) ), gb = createFluidSim( nullGpu(), Object.assign( { backend: 'gpu', director: dir }, TORCH ) );
	const r3 = c3.acquire();
	assert.ok( r3.ok, 'CPU 回退实例照样有名额' );
	assert.deepEqual( [ ga.acquire().jacobi, gb.acquire().jacobi ], [ 20, 20 ], 'CPU 实例不吃 GPU 预算' );
	assert.equal( C.fluidRegistry( dir ).used( 'high' ), 54 );
	for ( const s of [ g1, g2, g2f, c3, ga, gb ] ) s.dispose();

} );

test( '偏航重投影 yawCos 按本步 dt 算（第 2 次返修 nit：原先写死 1/60）；place 时为 1', () => {

	const { sim, slab } = makeSlab( { slab: { cap: true } } );
	const { cam } = scene();
	slab.place( new THREE.Vector3( 0, 0, 0 ), cam );
	assert.equal( sim.yawCos, 1 );
	cam.position.set( 4, 1.2, 0.5 ); // 相机绕到侧面，偏航开始转
	cam.updateMatrixWorld();
	for ( const dt of [ 1 / 60, 1 / 30, 1 / 60 ] ) {

		slab.orient( cam, dt );
		assert.ok( Math.abs( slab.yaw.rate ) > 0, '偏航在转' );
		assert.equal( sim.yawCos, Math.cos( slab.yaw.rate * dt ), `dt ${dt}` );

	}

} );

test( 'pitchPolicy：yaw 模式带盖片时俯角 55° → 72° 交叉；运动倾斜夹到 ±20°；ground 模式法线朝上', () => {

	const { sim, slab } = makeSlab( { slab: { cap: true } } );
	slab.place( new THREE.Vector3( 0, 0, 0 ) );
	const cam = new THREE.PerspectiveCamera();
	const at = ( deg ) => {

		const r = 3, t = deg * Math.PI / 180;
		cam.position.set( 0, r * Math.sin( t ), r * Math.cos( t ) );
		cam.updateMatrixWorld();
		slab.orient( cam, H );
		return slab.visibilityWeights();

	};

	assert.equal( at( 30 ).cap, 0 );
	assert.equal( at( 80 ).cap, 1 );
	const mid = at( 63.5 );
	assert.ok( mid.cap > 0 && mid.cap < 1 && Math.abs( mid.cap + mid.slab - 1 ) < 1e-12 );
	// 运动倾斜：发射体快速横移，倾角不超 ±20°
	sim.setFrameMotion( [ 0, 0, 30 ] );
	for ( let k = 0; k < 120; k ++ ) slab.orient( cam, H );
	assert.ok( Math.abs( slab.mtilt.tilt ) <= 20 + 1e-9 );
	const g = makeSlab( { sim: { mode: 'ground' } } ).slab;
	g.place( new THREE.Vector3() );
	assert.deepEqual( [ g.N.x, g.N.y, g.N.z ], [ 0, 1, 0 ] );

} );

test( 'plume：exits() 只报本步新进侵蚀带的气团（同一气团只报一次）；sim.epoch 变了（升档 restarted）就清空气团与漂移', () => {

	const { sim, slab } = makeSlab( { slab: { anchorShift: { max: 0.38 }, plume: { preset: 'torch' } } } );
	const { cam } = scene();
	slab.place( new THREE.Vector3( 0, 0, 0 ), cam );
	sim.acquire();
	const seen = new Set();
	let total = 0;
	for ( let k = 0; k < 240; k ++ ) {

		sim.setSources( SRC );
		sim.setAmbient( [ 4, 0, 0 ] ); // 强横风：气团从下风边出去
		slab.orient( cam, H );
		sim.step( H );
		for ( const e of slab.plume.exits() ) {

			// 气团每步发一颗：出生时刻（当前时刻 − 年龄，按步取整）就是它的身份
			const born = Math.round( ( k + 1 ) - e.age / H );
			assert.ok( ! seen.has( born ), `同一气团只报一次（出生于第 ${born} 步）` );
			seen.add( born );
			total ++;

		}

	}

	assert.ok( total > 0, '横风下有出口事件' );
	assert.ok( slab.plume.tracker.n > 0 );
	// 换档关流体再升档 → restarted → epoch + 1 → 下一次 orient 清空
	const sim2 = makeSlab( { sim: { tiers: { low: false } }, slab: { anchorShift: { max: 0.38 }, plume: { preset: 'torch' } } } );
	sim2.slab.place( new THREE.Vector3(), cam );
	sim2.sim.acquire();
	for ( let k = 0; k < 30; k ++ ) {

		sim2.sim.setSources( SRC ); sim2.sim.setFrameMotion( [ 2, 0, 0 ] ); sim2.slab.orient( cam, H ); sim2.sim.step( H );

	}

	assert.ok( sim2.slab.plume.tracker.n > 0 );
	assert.ok( sim2.slab.drift.st.S !== 0 );
	sim2.sim.setTier( 'low' );
	const r = sim2.sim.setTier( 'high' );
	assert.equal( r.restarted, true );
	sim2.slab.orient( cam, 0 );
	assert.equal( sim2.slab.plume.tracker.n, 0, '升档 restarted 后气团清空' );
	assert.deepEqual( [ sim2.slab.drift.st.S, sim2.slab.drift.st.Sdot ], [ 0, 0 ] );

} );

test( 'FluidLight：光强一阶低通（τ 0.25 s）、闪动 ±12%、位置在源加权中心上方 0.35 m；纯函数确定', () => {

	const st = { level: 0 };
	let r;
	for ( let k = 0; k < 15; k ++ ) r = fluidLightModel( st, SRC, { dt: H, seed: 1, step: k } );
	const target = 3 * 1.6;
	assert.ok( Math.abs( st.level - target * ( 1 - Math.exp( - 15 * H / FLUID_LIGHT.tau ) ) ) < 1e-9 );
	assert.ok( Math.abs( r.offset[ 1 ] - ( 0.16 + FLUID_LIGHT.lift ) ) < 1e-12 );
	const st2 = { level: 0 };
	let r2;
	for ( let k = 0; k < 15; k ++ ) r2 = fluidLightModel( st2, SRC, { dt: H, seed: 1, step: k } );
	assert.deepEqual( r, r2 );
	let lo = Infinity, hi = - Infinity;
	const s3 = { level: target };
	for ( let k = 0; k < 600; k ++ ) {

		const q = fluidLightModel( s3, SRC, { dt: H, seed: 7, step: k } );
		lo = Math.min( lo, q.intensity ); hi = Math.max( hi, q.intensity );

	}

	const base = target * FLUID_LIGHT.gain;
	assert.ok( lo >= base * ( 1 - FLUID_LIGHT.flicker ) - 1e-9 && hi <= base * ( 1 + FLUID_LIGHT.flicker ) + 1e-9, `${lo} ${hi}` );
	const { slab } = makeSlab();
	slab.place( new THREE.Vector3( 1, 0, 2 ) );
	slab.sim.setSources( SRC );
	const L = new FluidLight( slab );
	const out = L.update( H );
	assert.ok( Math.abs( out.world[ 1 ] - ( 0.16 + FLUID_LIGHT.lift ) ) < 1e-9 );
	void C;

} );

test( '顶部接力按模拟内沿触发，烟量估计使用火场的实际 soot 衰减率', () => {

	const { cam } = scene();
	const { sim, slab } = makeSlab( { sim: { decay: { soot: 3.5 }, exit: { band: 0.1, top: { band: 0.15, noise: 0.9 } } },
		slab: { plume: { mix: 0, rise: 1, life: 2 } } } );
	slab.place( new THREE.Vector3(), cam );
	sim.acquire();
	sim.setSources( [ { at: [ 0, 0.16 ], r: [ 0.08, 0.05 ], velocity: [ 0, 0 ], soot: 1 } ] );
	const inner = sim.gridFor().size[ 1 ] - sim.edges().top.bandM;
	let exit;
	for ( let i = 0; i < 120 && ! exit; i ++ ) {

		slab.orient( cam, H );
		exit = slab.plume.exits()[ 0 ];

	}
	assert.equal( exit?.edge, 'top' );
	assert.ok( Math.abs( exit.soot - Math.exp( - 3.5 * exit.age ) ) < 1e-6, `接力估计烟量 ${exit.soot}` );
	assert.ok( Math.abs( 0.16 + exit.age - inner ) <= H + 1e-6 );
	slab.dispose();
	sim.dispose();

} );
