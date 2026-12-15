// D13「风刃 + 尘卷」纯函数与公共接缝测试（ART-D13 · FLUID-DESIGN §14.5）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..', '..' );
const VENDOR = join( ROOT, 'demo', 'vendor' );
const MAP = {
	'three': 'three/build/three.webgpu.js', 'three/webgpu': 'three/build/three.webgpu.js', 'three/tsl': 'three/build/three.tsl.js',
	'three.quarks': 'three.quarks/dist/three.quarks.esm.js', 'three.quarks/webgpu': 'three.quarks/dist/three.quarks.webgpu.esm.js',
	'quarks.core': 'quarks.core/dist/quarks.core.esm.js'
};
registerHooks( {
	resolve( spec, ctx, next ) {
		if ( MAP[ spec ] ) return { url: pathToFileURL( join( VENDOR, MAP[ spec ] ) ).href, format: 'module', shortCircuit: true };
		if ( spec.startsWith( 'three/addons/' ) ) return { url: pathToFileURL( join( VENDOR, 'three', 'examples', 'jsm', spec.slice( 13 ) ) ).href, format: 'module', shortCircuit: true };
		return next( spec, ctx );
	}
} );
const W = await import( pathToFileURL( join( ROOT, 'code/threejs/recipes/wind-core.js' ) ).href );
const imp = ( p ) => import( pathToFileURL( join( ROOT, p ) ).href );
const THREE = await import( 'three/webgpu' );
const { VFXDirector } = await imp( 'code/threejs/director.js' );
const { lintLayers } = await imp( 'code/threejs/layer-lint.js' );
const F06 = await imp( 'code/threejs/recipes/F06-wind-wake.js' );
const F07 = await imp( 'code/threejs/recipes/F07-dust-devil.js' );
const { DEMOS } = await imp( 'demo/engine/demos/index.js' );
const { D13 } = await imp( 'demo/engine/demos/d13.js' );
const { gridFor, tierParams } = await imp( 'code/threejs/fluid/fluid-core.js' );

const FAKE_RENDERER = {
	backend: { isWebGPUBackend: true }, outputColorSpace: THREE.SRGBColorSpace,
	getRenderTarget: () => null, setRenderTarget: () => {}, getMRT: () => null, setMRT: () => {}, render: () => {}, autoClear: true,
	info: { render: { frame: 0, drawCalls: 0 } }
};

function makeDirector( tier = 'high' ) {

	const scene = new THREE.Scene();
	scene.add( new THREE.HemisphereLight( 0xffffff, 0x404040, 0.4 ) );
	const camera = new THREE.PerspectiveCamera( 40, 16 / 9, 0.1, 100 );
	camera.position.set( 0, 2, 8 ); camera.lookAt( 0, 1, 0 ); camera.updateMatrixWorld();
	const d = new VFXDirector( FAKE_RENDERER, scene, camera, { tier, seed: 7 } );
	d.usePipeline( { mrt: true, distortion: true } );
	return d;

}

test( '节拍：风刃 0.25 s 以 14 m/s 甩出，约 0.85 s 命中；尘卷与刮痕 7 s 收净', () => {

	assert.equal( W.D13_CYCLE, 7.0 );
	assert.equal( W.D13_BEATS.bladeRelease, 0.25 );
	assert.equal( W.D13_BEATS.bladeHit, 0.85 );
	assert.equal( W.D13_BEATS.devilStart, 3.0 );
	assert.equal( W.D13_BEATS.devilFull, 3.8 );
	assert.equal( W.D13_BEATS.devilBreak, 5.8 );
	assert.equal( W.D13_BEATS.devilEnd, 6.6 );
	assert.equal( W.D13_BEATS.scarEnd, 7.0 );
	assert.equal( W.bladeState( 0.1 ).phase, 'windup' );
	assert.equal( W.bladeState( 0.25 ).phase, 'flight' );
	assert.equal( W.bladeState( 0.85 ).phase, 'hit' );
	assert.equal( W.bladeState( 1.0 ).phase, 'wake' );
	assert.equal( W.bladeState( 2.7 ).phase, 'done' );
	const p = W.bladeState( 0.85 );
	assert.ok( Math.abs( p.distance - 8.4 ) < 1e-9 );
	assert.equal( p.height, 0.5 );
	assert.equal( W.scarAlpha( 7.0 ), 0 );

} );

test( '新月路径：两端收尖、最宽 1.6 m、前缘与尾缘不共线', () => {

	const pts = W.crescentPath( 32, 1.6 );
	assert.equal( pts.length, 33 );
	assert.ok( Math.abs( pts[ 0 ].width ) < 1e-9 );
	assert.ok( Math.abs( pts.at( - 1 ).width ) < 1e-9 );
	const maxWidth = Math.max( ...pts.map( ( p ) => p.width ) );
	assert.ok( Math.abs( maxWidth - 1.6 ) < 1e-9 );
	assert.ok( maxWidth > 0 );
	assert.ok( pts.some( ( p ) => p.leading[ 1 ] !== p.trailing[ 1 ] ) );

} );

test( 'dustLiftCpu：只在 |v| > 1.5 注入，注入随速度单调，原状态不被改写', () => {

	const at = ( x, y ) => W.dustLiftCpu( { state: [ 0.1, 0.2, 0.3, 0.4 ], velocity: [ x, y ], dt: 1 / 60, params: [ 1 ] } );
	assert.deepEqual( at( 1.5, 0 ), [ 0.1, 0.2, 0.3, 0.4 ] );
	assert.deepEqual( at( - 1.2, 0.9 ), [ 0.1, 0.2, 0.3, 0.4 ] );
	const a = at( 2, 0 )[ 0 ], b = at( 3, 0 )[ 0 ], c = at( 3, 4 )[ 0 ];
	assert.ok( a > 0.1 && b > a && c > b, `${a} ${b} ${c}` );
	assert.equal( W.dustLiftCpu( { state: [ 0, 0, 0, 0 ], velocity: [ 4, 0 ], dt: 0, params: [ 1 ] } )[ 0 ], 0 );

} );

test( '漏斗：底窄上宽，颈宽 < 顶宽 × 0.75，脚下尘裙 > 颈宽 × 1.6', () => {

	for ( const t of [ 4.2, 4.8, 5.6 ] ) {

		const rows = Array.from( { length: 46 }, ( _, i ) => W.funnelProfile( ( i + 0.5 ) * 0.1, t ) );
		const neck = Math.min( ...rows.slice( 0, 15 ).map( ( p ) => p.width ) );
		const top = rows.slice( 34 ).reduce( ( s, p ) => s + p.width, 0 ) / 12;
		const skirt = W.funnelProfile( 0.1, t ).skirtWidth;
		assert.ok( neck < top * 0.75, `t=${t}: neck ${neck} top ${top}` );
		assert.ok( skirt > neck * 1.6, `t=${t}: skirt ${skirt} neck ${neck}` );
		assert.ok( rows.at( - 1 ).width > rows[ 4 ].width );

	}

} );

test( '漏斗生命周期连续：3–3.8 s 成长，5.8–6.6 s 收细摇摆断开，之后归零', () => {

	assert.equal( W.funnelProfile( 2, 2.9 ).gain, 0 );
	assert.ok( W.funnelProfile( 2, 3.4 ).gain > 0 );
	assert.equal( W.funnelProfile( 2, 4.2 ).gain, 1 );
	assert.ok( W.funnelProfile( 2, 6.2 ).width < W.funnelProfile( 2, 5.6 ).width );
	assert.ok( W.funnelProfile( 2, 6.2 ).sway > 0 );
	assert.equal( W.funnelProfile( 2, 6.6 ).gain, 0 );
	let prev = W.funnelProfile( 2, 3.0 ).gain;
	for ( let t = 3.01; t <= 6.6; t += 0.01 ) {

		const gain = W.funnelProfile( 2, t ).gain;
		assert.ok( Math.abs( gain - prev ) < 0.04, `t=${t} gain jump ${prev} → ${gain}` );
		prev = gain;

	}

} );

test( '圆柱螺旋：x=±R 得 ±π/2，越界夹紧，相位随时间单调滚动', () => {

	assert.ok( Math.abs( W.spiralTheta( 0.8, 0.8 ) - Math.PI / 2 ) < 1e-9 );
	assert.ok( Math.abs( W.spiralTheta( - 0.8, 0.8 ) + Math.PI / 2 ) < 1e-9 );
	assert.equal( W.spiralTheta( 8, 0.8 ), Math.PI / 2 );
	assert.equal( W.spiralTheta( - 8, 0.8 ), - Math.PI / 2 );
	let prev = W.spiralPhase( 0.2, 1.4, 0.8, 4.2 );
	for ( let t = 4.21; t < 5.2; t += 0.01 ) {

		const p = W.spiralPhase( 0.2, 1.4, 0.8, t );
		assert.ok( p > prev );
		prev = p;

	}
	const s = W.cylindricalSpiral( 0.2, 1.4, 0.8, 4.2 );
	assert.ok( s.band >= - 1 && s.band <= 1 );
	assert.ok( s.near > 0 && s.near <= 1 );

} );

test( '三档螺旋带使用同一角速度方向，符号一致率计算拒绝随机漂移', () => {

	for ( const tier of [ 'high', 'med', 'low' ] ) {

		assert.ok( W.D13_TIERS[ tier ].spiralOmega > 0 );
		const phases = [ 4.2, 4.2 + 1 / 60 ].map( ( t ) => W.spiralPhase( 0.2, 1.4, 0.8, t, { omega: W.D13_TIERS[ tier ].spiralOmega } ) );
		assert.ok( phases[ 1 ] > phases[ 0 ] );

	}
	assert.equal( W.sameSignRatio( [ 1, 2, - 1, 3 ] ), 0.75 );
	assert.equal( W.sameSignRatio( [] ), 0 );

} );

test( 'Rankine 涡：核内刚体旋转、核外 1/r、核半径连续且角速度同号', () => {

	const c = 0.35;
	const a = W.rankineVelocity( c * 0.5, 0, { core: c } );
	const b = W.rankineVelocity( c, 0, { core: c } );
	const d = W.rankineVelocity( c * 2, 0, { core: c } );
	assert.ok( b.speed > a.speed );
	assert.ok( d.speed < b.speed );
	assert.ok( Math.abs( b.speed - d.speed * 2 ) < 1e-9 );
	assert.ok( a.velocity[ 1 ] > 0 && b.velocity[ 1 ] > 0 && d.velocity[ 1 ] > 0 );
	assert.deepEqual( W.rankineVelocity( 0, 0 ).velocity, [ 0, 0 ] );

} );

test( '尘卷源：底部负 expand 汇聚、上部正 expand 张开、0.6 Hz 左右交替', () => {

	const src = W.devilSources( 4.2 );
	assert.ok( src.some( ( s ) => s.expand < 0 && s.at[ 1 ] < 0.5 ) );
	assert.ok( src.some( ( s ) => s.expand > 0 && s.at[ 1 ] > 3.0 ) );
	assert.ok( src.every( ( s ) => s.velocity[ 1 ] > 0 ) );
	const a = W.injectionPhase( 0 ), b = W.injectionPhase( 1 / 1.2 );
	assert.ok( Math.abs( a.side + b.side ) < 1e-9 );
	assert.equal( W.D13_BEATS.rollHz, 0.6 );
	assert.deepEqual( W.devilSources( 6.7 ), [] );

} );

test( '叶片与 CPU 场同缝：同一步同一位置直接 sampleVelocity，积分确定且场误差为零', () => {

	const field = { sampleVelocity( x, y ) { return [ x * 2, y * 3 ]; } };
	const a = W.leafFieldVelocity( field, 0.4, - 0.2 );
	assert.deepEqual( a, [ 0.8, - 0.2 * 3 ] );
	assert.deepEqual( a, field.sampleVelocity( 0.4, - 0.2 ) );
	const leaf = { x: 0.4, z: - 0.2, y: 0.2, vx: 0, vy: 0, vz: 0 };
	const n1 = W.integrateFieldLeaf( leaf, 1 / 60, field );
	const n2 = W.integrateFieldLeaf( leaf, 1 / 60, field );
	assert.deepEqual( n1, n2 );
	assert.equal( n1.fieldError, 0 );

} );

test( '收尾与刮痕：风刃尾流 2.6 s 散，尘卷 6.6 s 断，7 s 地面刮痕归零', () => {

	assert.equal( W.wakeAlpha( 0.2 ), 0 );
	assert.ok( W.wakeAlpha( 0.6 ) > 0 );
	assert.equal( W.wakeAlpha( 2.6 ), 0 );
	assert.equal( W.collapseCurve( 5.8 ), 1 );
	assert.equal( W.collapseCurve( 6.6 ), 0 );
	assert.ok( W.scarAlpha( 3.0 ) > W.scarAlpha( 6.9 ) );
	assert.equal( W.scarAlpha( 7.0 ), 0 );

} );

test( '折射限幅：720p 上限 30 px，分辨率与 scale ≠ 1 同步缩放', () => {

	assert.equal( W.limitDistortionPx( 100, 720, 1 ), 30 );
	assert.equal( W.limitDistortionPx( 100, 1440, 1 ), 60 );
	assert.equal( W.limitDistortionPx( 100, 720, 1.7 ), 51 );
	assert.equal( W.limitDistortionPx( - 100, 720, 1.7 ), - 51 );
	assert.equal( W.limitDistortionPx( 12, 720, 2 ), 12 );

} );

test( '赛璐璐色阶与三档：风色固定、尘 3/3/2 峰，叶片 40/24/12、速度线 10/8/6', () => {

	assert.deepEqual( W.WIND_COLORS, [ '#f4fff8', '#7dffc4', '#14a07a' ] );
	assert.equal( W.quantizeBand( 0.49, 3 ), 1 / 3 );
	assert.equal( W.quantizeBand( 0.51, 3 ), 2 / 3 );
	for ( const [ tier, leaves, lines, bands, od ] of [ [ 'high', 40, 10, 3, 4 ], [ 'med', 24, 8, 3, 3 ], [ 'low', 12, 6, 2, 2 ] ] ) {

		assert.equal( W.D13_TIERS[ tier ].leaves, leaves );
		assert.equal( W.D13_TIERS[ tier ].speedLines, lines );
		assert.equal( W.D13_TIERS[ tier ].bands, bands );
		assert.equal( W.D13_TIERS[ tier ].overdraw, od );
		assert.ok( W.D13_TIERS[ tier ].spiralOmega > 0 );

	}
	assert.equal( W.D13_TIERS.high.distortion, true );
	assert.equal( W.D13_TIERS.med.distortion, true );
	assert.equal( W.D13_TIERS.low.distortion, false );
	assert.deepEqual( W.D13_TIERS.high.wakeGrid, [ 96, 24 ] );
	assert.deepEqual( W.D13_TIERS.med.wakeGrid, [ 64, 16 ] );
	assert.deepEqual( W.D13_TIERS.low.wakeGrid, [ 48, 12 ] );

} );

test( '显示开关只解析显示层；handoff=0 忽略，gap 非法值有界', () => {

	assert.deepEqual( W.parseD13Layers( null, '0' ), null );
	assert.deepEqual( W.parseD13Layers( 'wake,devil,bogus', null ), [ 'wake', 'devil' ] );
	assert.equal( W.layerVisible( null, 'wake' ), true );
	assert.equal( W.layerVisible( new Set( [ 'devil' ] ), 'wake' ), false );
	assert.equal( W.clampGap( '-3' ), 0 );
	assert.equal( W.clampGap( '99' ), 12 );
	assert.equal( W.clampGap( 'bad' ), 0 );

} );

test( 'wind-core 不 import three；示范占位将在实现后移除；预算若生成必须守 4/3/2', () => {

	const src = readFileSync( join( ROOT, 'code/threejs/recipes/wind-core.js' ), 'utf8' );
	assert.ok( ! /from\s+['"]three/.test( src ) );
	const demo = readFileSync( join( ROOT, 'demo/engine/demos/d13.js' ), 'utf8' );
	assert.ok( ! demo.includes( 'placeholder' ) && ! demo.includes( 'disabled: true' ) );
	const p = join( ROOT, 'demo/engine/demos/d13.budget.json' );
	if ( existsSync( p ) ) {

		const j = JSON.parse( readFileSync( p, 'utf8' ) );
		const tiers = j._meta.tiers;
		assert.ok( tiers.high[ 'D13-wind' ].overdraw_layers <= 4 );
		assert.ok( tiers.med[ 'D13-wind' ].overdraw_layers <= 3 );
		assert.ok( tiers.low[ 'D13-wind' ].overdraw_layers <= 2 );

	}

} );


test( '配方实例契约：maxPool 显式、资源独立、CPU 尾流后端、层清单与反应钩子合法', () => {

	const a = F06.windWakeDef(), b = F07.dustDevilDef( { backend: 'cpu' } );
	assert.ok( Number.isInteger( a.maxPool ) && a.maxPool >= 10 );
	assert.ok( Number.isInteger( b.maxPool ) && b.maxPool >= 24 );
	assert.deepEqual( lintLayers( a.layerList, { grounded: true } ), [] );
	assert.deepEqual( lintLayers( b.layerList, { grounded: true } ), [] );
	assert.equal( F06.dustLiftReaction.cpu, W.dustLiftCpu );
	assert.equal( typeof F06.dustLiftReaction.tsl, 'function' );
	const d = makeDirector();
	const w1 = a.factory( d, a ), w2 = a.factory( d, a ), f1 = b.factory( d, b ), f2 = b.factory( d, b );
	assert.equal( w1.sim.info().backend, 'cpu' );
	assert.notEqual( w1.bladeMesh.material, w2.bladeMesh.material );
	assert.notEqual( w1.bladeMesh.geometry, w2.bladeMesh.geometry );
	assert.notEqual( w1.sim, w2.sim );
	assert.notEqual( f1.devilMesh.material, f2.devilMesh.material );
	assert.notEqual( f1.spiralMesh.geometry, f2.spiralMesh.geometry );
	assert.notEqual( w1.distortMesh.material, w1.bladeMesh.material, '折射边必须是独立网格与材质' );
	for ( const i of [ w1, w2, f1, f2 ] ) i.dispose();

} );

test( '运行时换档 high → med → low → high：两流体分辨率、Jacobi、Hz 与可见性真实切换', () => {

	const d = makeDirector();
	const a = F06.windWakeDef(), b = F07.dustDevilDef( { backend: 'cpu' } );
	const w = a.factory( d, a ), f = b.factory( d, b );
	w.start( { position: new THREE.Vector3(), origin: new THREE.Vector3( - 4.2, 0, 0 ) } );
	f.start( { position: new THREE.Vector3(), bornAt: - 3.2 } );
	const wh = w.sim.info(), fh = f.sim.info();
	assert.equal( wh.res[ 0 ], 96 );
	const wm = w.onTier( 'med' ), fm = f.onTier( 'med' );
	assert.ok( wm.ok && fm.ok );
	assert.ok( w.sim.info().res[ 0 ] < wh.res[ 0 ] && f.sim.info().res[ 0 ] < fh.res[ 0 ] );
	assert.ok( w.sim.info().allocatedKB < wh.allocatedKB && f.sim.info().allocatedKB < fh.allocatedKB );
	const wl = w.onTier( 'low' ), fl = f.onTier( 'low' );
	assert.ok( wl.ok && fl.ok );
	assert.equal( w.sim.info().res[ 0 ], 48 );
	assert.equal( f.sim.info().hz, 30 );
	w.update( 1 / 60 ); f.update( 1 / 60 );
	assert.ok( w.wakeMesh.visible && f.devilMesh.visible, 'low 档流体与螺旋显示仍保留' );
	const wh2 = w.onTier( 'high' ), fh2 = f.onTier( 'high' );
	assert.ok( wh2.ok && fh2.ok );
	assert.equal( w.sim.info().res[ 0 ], 96 );
	assert.equal( f.sim.info().res[ 0 ], fh.res[ 0 ] );
	w.dispose(); f.dispose();

} );

test( '显示开关只改显示：rng、叶片积分和两流体状态逐位相同', () => {

	const hash = ( arr ) => {
		let h = 2166136261;
		const u = new Uint32Array( arr.buffer, arr.byteOffset, arr.byteLength >> 2 );
		for ( let i = 0; i < u.length; i ++ ) h = Math.imul( h ^ u[ i ], 16777619 ) >>> 0;
		return h;
	};
	const run = ( layers ) => {
		const d = makeDirector( 'med' );
		const a = F06.windWakeDef( { id: 'wake' } ), b = F07.dustDevilDef( { id: 'devil', backend: 'cpu' } );
		d.register( a ); d.register( b );
		const set = layers ? new Set( layers ) : null;
		const wh = d.spawn( 'wake', { position: new THREE.Vector3(), origin: new THREE.Vector3( - 4.2, 0, 0 ), layerSet: set } );
		const fh = d.spawn( 'devil', { position: new THREE.Vector3(), bornAt: - 3.2, layerSet: set } );
		for ( let s = 0; s < 40; s ++ ) d.step();
		return {
			rngW: wh._inst.rng.seed, rngF: fh._inst.rng.seed,
			wake: hash( wh._inst.sim.fluid.stateCur ), devil: hash( fh._inst.sim.fluid.stateCur ),
			leaves: wh._inst._leaves.map( ( p ) => [ p.x, p.y, p.z, p.vx, p.vy, p.vz ] )
		};
	};
	const base = run( null );
	assert.deepEqual( run( [ 'devil', 'spiral' ] ), base );
	assert.deepEqual( run( [] ), base );

} );

test( '源码与示范守卫：无占位、无直接材质赋值、onTier 不自行 reset/acquire、D13 已启用', () => {

	for ( const f of [ 'code/threejs/recipes/F06-wind-wake.js', 'code/threejs/recipes/F07-dust-devil.js', 'code/threejs/recipes/wind-core.js', 'demo/engine/demos/d13.js' ] ) {
		const src = readFileSync( join( ROOT, f ), 'utf8' );
		assert.ok( ! src.includes( 'placeholder' ), f );
		if ( ! f.startsWith( 'demo/' ) ) assert.ok( ! src.includes( '../../' ), f );
		assert.ok( ! /\.\s*material\s*=/.test( src ), `${f} 直接赋材质` );
	}
	for ( const f of [ 'code/threejs/recipes/F06-wind-wake.js', 'code/threejs/recipes/F07-dust-devil.js' ] ) {
		const src = readFileSync( join( ROOT, f ), 'utf8' );
		const m = src.match( /onTier\(\s*tier\s*\)\s*\{([\s\S]*?)\n\t\}/ );
		assert.ok( m && m[ 1 ].includes( 'this.sim.setTier( tier )' ) );
		assert.ok( ! m[ 1 ].includes( 'acquire(' ) && ! m[ 1 ].includes( 'this.sim.reset(' ) );
	}
	const demo = DEMOS.find( ( x ) => x.id === 'D13' );
	assert.ok( demo && ! demo.disabled && ! demo.placeholder && demo.cycle === 7 );

} );


test( '特批显式 grid：逐档 96×24 / 64×16 / 48×12；未传 grid 的旧钳位路径逐位不变', () => {

	for ( const [ tier, grid ] of [ [ 'high', [ 96, 24 ] ], [ 'med', [ 64, 16 ] ], [ 'low', [ 48, 12 ] ] ] ) {
		const g = gridFor( [ 10, 2.6 ], tier, { k: 2, grid } );
		assert.deepEqual( [ g.nx, g.ny, g.sx, g.sy ], [ grid[ 0 ], grid[ 1 ], grid[ 0 ] * 2, grid[ 1 ] * 2 ] );
		assert.equal( g.dx, 10 / grid[ 0 ] );
		assert.deepEqual( g.size, [ 10, grid[ 1 ] * 10 / grid[ 0 ] ] );
		assert.equal( g.cellsPerM, grid[ 0 ] / 10 );
		const tp = tierParams( tier, { [ tier ]: { grid, k: 2 } } );
		assert.deepEqual( tp.grid, grid );
	}
	const legacy = gridFor( [ 10, 2.6 ], 'low', { cellsPerM: 4.8, k: 2 } );
	assert.deepEqual( [ legacy.nx, legacy.ny, legacy.cellsPerM ], [ 92, 24, 24 / 2.6 ] );
	const invalid = gridFor( [ 10, 2.6 ], 'low', { cellsPerM: 4.8, k: 2, grid: [ 48, - 12 ] } );
	assert.deepEqual( invalid, legacy );

} );


test( '池复用 start 必须清零显示 uniform：第 0 帧不得残留上一轮风刃、刮痕或尘卷', () => {

	const d = makeDirector();
	const a = F06.windWakeDef(), b = F07.dustDevilDef( { backend: 'cpu' } );
	const w = a.factory( d, a ), f = b.factory( d, b );
	w.start( { position: new THREE.Vector3(), origin: new THREE.Vector3( - 4.2, 0, 0 ) } );
	w.uniforms.alpha.value = 1; w.uniforms.scar.value = 1; w.uniforms.hit.value = 1;
	w.start( { position: new THREE.Vector3(), origin: new THREE.Vector3( - 4.2, 0, 0 ) } );
	assert.equal( w.uniforms.alpha.value, 0 );
	assert.equal( w.uniforms.scar.value, 0 );
	assert.equal( w.uniforms.hit.value, 0 );
	f.start( { position: new THREE.Vector3(), bornAt: - 4.2 } );
	f.uniforms.gain.value = 1; f.uniforms.skirt.value = 1; f.uniforms.sway.value = 0.2;
	f.start( { position: new THREE.Vector3(), bornAt: 0 } );
	assert.equal( f.uniforms.gain.value, 0 );
	assert.equal( f.uniforms.skirt.value, 0 );
	assert.equal( f.uniforms.sway.value, 0 );
	assert.equal( f.devilMesh.visible, false );
	w.dispose(); f.dispose();

} );


test( 'Fix1：三档 0.90 s 风刃、尾流、速度线与飞叶全部真实可见', () => {

	for ( const tier of [ 'high', 'med', 'low' ] ) {
		const d = makeDirector( tier ), def = F06.windWakeDef();
		d.register( def );
		const h = d.spawn( 'wake', { position: new THREE.Vector3(), origin: new THREE.Vector3( - 4.2, 0, 0 ) } );
		for ( let s = 0; s < 54; s ++ ) d.step();
		const w = h._inst;
		assert.ok( w.bladeMesh.visible, `${tier} blade` );
		assert.ok( w.wakeMesh.visible, `${tier} wake` );
		assert.ok( w.speedMesh.visible && w.speedMesh.count === W.D13_TIERS[ tier ].speedLines, `${tier} speed` );
		assert.ok( w.leafMesh.visible && w.leafMesh.count === W.D13_TIERS[ tier ].leaves, `${tier} leaves` );
		assert.equal( w.distortMesh.userData.vfxWant, W.D13_TIERS[ tier ].distortion, `${tier} distortion` );
		w.dispose();
	}

} );

test( 'Fix1：新月不再压扁 84%，叶片与碎屑均为单面两三角形几何', () => {

	const g = F06.createCrescentGeometry(), p = g.getAttribute( 'position' ), uv = g.getAttribute( 'uv' );
	const center = [];
	for ( let i = 0; i < p.count; i ++ ) if ( Math.abs( uv.getX( i ) - 0.5 ) < 0.04 ) center.push( [ p.getX( i ), p.getY( i ) ] );
	let span = 0;
	for ( let i = 0; i < center.length; i ++ ) for ( let j = i + 1; j < center.length; j ++ ) span = Math.max( span, Math.hypot( center[ i ][ 0 ] - center[ j ][ 0 ], center[ i ][ 1 ] - center[ j ][ 1 ] ) );
	assert.ok( span > 0.45, `新月中段厚度 ${span} > 0.45 m` );
	const d = makeDirector(), a = F06.windWakeDef(), b = F07.dustDevilDef( { backend: 'cpu' } );
	const w = a.factory( d, a ), f = b.factory( d, b );
	for ( const mesh of [ w.leafMesh, f.debrisMesh ] ) {
		assert.ok( mesh.geometry.index, '叶片使用索引四边形' );
		assert.equal( mesh.geometry.index.count, 6, '单面两三角形，禁止四面体自叠' );
	}
	w.dispose(); f.dispose();

} );

test( 'Fix1：尘卷有中段连续补源，收尾 6.95 s 彻底清零', () => {

	const src = W.devilSources( 4.2 );
	assert.ok( src.some( ( s ) => s.at[ 1 ] >= 1.0 && s.at[ 1 ] <= 2.8 && s.velocity[ 1 ] > 2.5 ), '中段必须有真实上升补源' );
	assert.equal( typeof W.devilDebrisEnvelope, 'function' );
	assert.ok( W.devilDebrisEnvelope( 6.2 ).fall > W.devilDebrisEnvelope( 5.8 ).fall );
	assert.ok( W.devilDebrisEnvelope( 6.6 ).alpha < 0.2 );
	assert.equal( W.devilDebrisEnvelope( 6.95 ).active, false );
	assert.equal( W.devilDebrisEnvelope( 6.95 ).alpha, 0 );

} );

test( 'Fix1：性能参数单一真源 k=1、Jacobi 6/4/3', () => {

	for ( const [ tier, jacobi, devilJacobi ] of [ [ 'high', 6, 12 ], [ 'med', 4, 8 ], [ 'low', 3, 4 ] ] ) {
		assert.equal( W.D13_TIERS[ tier ].wakeK, 1 );
		assert.equal( W.D13_TIERS[ tier ].wakeJacobi, jacobi );
		assert.equal( W.D13_TIERS[ tier ].devilJacobi, devilJacobi );
	}

} );

test( 'Fix1：真实 D13.setup ?gap=0.3 自动多发，不手改实例时间且计数守恒', () => {

	const d = makeDirector();
	const stage = { scene: d.scene, targetPos: new THREE.Vector3( 4.3, 0, 0 ), floorY: 0, look: 'dark', camera: d.camera };
	const ctl = D13.setup( { director: d, stage, query: new URLSearchParams( 'gap=0.3&d13=blade' ) } );
	ctl.reset();
	for ( let s = 0; s < 150; s ++ ) { d.step(); ctl.hook(); }
	const gate = ctl.inspect().flashGate;
	assert.ok( gate.spawns >= 8, `真实自动 spawn ${gate.spawns}` );
	assert.ok( gate.activeWake >= 4, `独立多发并行 ${gate.activeWake}` );
	assert.ok( gate.casts >= 4 && gate.approved >= 1 );
	assert.ok( gate.approved <= 4, `D13 共享命中冷却须留近景叠层余量，实际获批 ${gate.approved}` );
	assert.equal( gate.approved + gate.rejects, gate.casts );
	assert.ok( gate.lastGrantT >= 0.8, '闪光申请必须发生在真实命中时刻' );
	ctl.dispose();

} );

test( 'Fix1：源码禁止偷关层、解析尘体兜底、1D 竖纹与起手闪光', () => {

	const f06 = readFileSync( join( ROOT, 'code/threejs/recipes/F06-wind-wake.js' ), 'utf8' );
	const f07 = readFileSync( join( ROOT, 'code/threejs/recipes/F07-dust-devil.js' ), 'utf8' );
	assert.ok( ! f06.includes( 'wakeHitHidden' ) && ! f06.includes( 'speedHidden' ) && ! f06.includes( "tier !== 'high'" ) );
	assert.ok( ! f07.includes( 'max( densityA0, body )' ) );
	assert.ok( ! f07.includes( 'const body = gate' ) );
	assert.ok( ! /sin\( q\.x\.mul\( ( 41|73|229 )/.test( f07 ), '禁止 1D 高频竖纹' );
	const start = f06.match( /start\( params = \{\} \) \{([\s\S]*?)\n\t\}/ )?.[ 1 ] || '';
	assert.ok( ! start.includes( 'requestFlash(' ), 'requestFlash 不得在 start' );

} );
