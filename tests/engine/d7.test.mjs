// D7「像素冲刺斩」（ART-D7）的纯函数与实例测试：
//   4×4 Bayer 表与着色器解析式逐项相同、发光色阶（X05）没有近黑档、色阶取档（X03）、30 fps 步进（X07）、新月宽度（X09）、
//   刀光 sweep / hold / trail 0.06 / 0.06 / 0.24、残影强度与上限（X08：7 个、low 3 个）、冲刺节拍与 N10 / N5 / N1 时长窗、冲刺那段本体不画、
//   连放间隔夹取、像素格对齐（X01）；
//   真建实例（Node 里的 VFXDirector，three 走 demo/vendor）：scale ≠ 1、每个实例自己的 GPU 资源、整招按 3 份申请闪光（1 秒最多放行 1 发）、
//   被拒的一发刀光收细线不出回声弧 / 白主帧、火花 3 颗、震屏 0.2 倍；命中只发一次 hit 事件；示范清单里 D7 已启用；d7.budget.json 的硬读数。
//
// 运行：node --test "tests/engine/*.test.mjs"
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
const PC = await imp( 'code/threejs/recipes/pixel-core.js' );
const X08 = await imp( 'code/threejs/recipes/X08-dash-slash.js' );

const FAKE_RENDERER = { backend: { isWebGPUBackend: true }, outputColorSpace: THREE.SRGBColorSpace };
const N = { N10: [ 1.4, 2.3 ], N1: [ 0.3, 0.9 ] };
const near = ( a, b, e = 1e-9 ) => Math.abs( a - b ) <= e;

test( 'X03：4×4 Bayer 表 = 着色器里的解析式 4·b2(x & 1, y & 1) + b2((x >> 1) & 1, (y >> 1) & 1)；阈值 (v + 0.5) / 16 落在 (0, 1)', () => {

	for ( let y = 0; y < 4; y ++ ) for ( let x = 0; x < 4; x ++ ) {

		const v = 4 * PC.bayer2( x & 1, y & 1 ) + PC.bayer2( ( x >> 1 ) & 1, ( y >> 1 ) & 1 );
		assert.equal( v, PC.BAYER4[ y * 4 + x ], `${x},${y}` );
		assert.ok( near( PC.bayerAt( x, y ), ( v + 0.5 ) / 16 ) );

	}

	assert.deepEqual( [ ...PC.BAYER4 ].sort( ( a, b ) => a - b ), [ ...Array( 16 ).keys() ] );

} );

test( 'X05 / X03：发光色阶 6 档、逐档变亮、最暗一档也不近黑（相对亮度 >= 0.05）；取档：l <= 0 不画，抖动 0.55 时同一亮度最多相差一档', () => {

	const R = PC.D7_RAMP;
	assert.equal( R.length, PC.PIXEL_STYLE.levels );
	for ( let i = 1; i < R.length; i ++ ) assert.ok( PC.relLum( R[ i ] ) > PC.relLum( R[ i - 1 ] ), `档 ${i}` );
	assert.ok( PC.relLum( R[ 0 ] ) >= 0.05, `最暗档 ${PC.relLum( R[ 0 ] )}` );
	assert.equal( PC.rampLevel( 0, 6, 0.5, 0.55 ), - 1 );
	assert.equal( PC.rampLevel( - 0.2, 6, 0.5, 0.55 ), - 1 );
	assert.equal( PC.rampLevel( 1, 6, 1, 0.55 ), 5 );
	for ( const l of [ 0.1, 0.3, 0.5, 0.7, 0.9 ] ) {

		const lv = [ ...Array( 16 ).keys() ].map( ( i ) => PC.rampLevel( l, 6, ( i + 0.5 ) / 16, 0.55 ) );
		assert.ok( Math.max( ...lv ) - Math.min( ...lv ) <= 1, `l ${l}` );

	}

} );

test( 'X07：30 fps 步进（同一步内取值不变）；X09 新月宽度两头为 0、峰值 = W、峰在 v ≈ 0.73', () => {

	assert.equal( PC.frameTime( 0.0499, 30 ), 1 / 30 );
	assert.equal( PC.frameTime( 0.0333, 30 ), 0 );
	assert.ok( near( PC.frameTime( 1 / 30, 30 ), 1 / 30 ) );
	assert.equal( PC.crescentWidth( 0, 0.22 ), 0 );
	assert.ok( PC.crescentWidth( 1, 0.22 ) < 1e-6 );
	let best = 0, at = 0;
	for ( let i = 0; i <= 1000; i ++ ) {

		const w = PC.crescentWidth( i / 1000, 0.22 );
		if ( w > best ) { best = w; at = i / 1000; }

	}

	assert.ok( near( best, 0.22, 1e-4 ) );
	assert.ok( Math.abs( at - Math.pow( 0.5, 1 / 2.2 ) ) < 0.01 );

} );

test( 'X09：刀光 sweep 0.06 → hold 0.06 → trail 0.24；trail 段尾追头、亮度降档、尾部断开；总长 0.36', () => {

	const S = PC.SLASH;
	assert.equal( S.sweep, 0.06 );
	assert.equal( S.hold, 0.06 );
	assert.equal( S.trail, 0.24 );
	assert.ok( near( PC.SLASH_LIFE, 0.36 ) );
	assert.equal( PC.slashState( - 0.01 ).phase, 'idle' );
	assert.equal( PC.slashState( 0.03 ).phase, 'sweep' );
	assert.equal( PC.slashState( 0 ).head, S.from );
	const h = PC.slashState( 0.09 );
	assert.equal( h.phase, 'hold' );
	assert.equal( h.head, S.to );
	assert.equal( h.tail, S.from );
	assert.equal( h.k, 1 );
	const a = PC.slashState( 0.15 ), b = PC.slashState( 0.3 );
	assert.equal( a.phase, 'trail' );
	assert.ok( b.k < a.k && b.cut > a.cut );
	assert.ok( Math.abs( b.tail - S.from ) > Math.abs( a.tail - S.from ) );
	assert.equal( PC.slashState( 0.36 ).phase, 'done' );

} );

test( 'X08：残影强度 0.5·(1 − age / 0.16)；上限 high / med 7、low 3；落点间距 low 档更开', () => {

	assert.ok( near( PC.ghostIntensity( 0 ), 0.5 ) );
	assert.ok( near( PC.ghostIntensity( 0.08 ), 0.25 ) );
	assert.equal( PC.ghostIntensity( 0.16 ), 0 );
	assert.equal( PC.ghostIntensity( - 0.01 ), 0 );
	assert.equal( PC.GHOST.every, 1 / 30 );
	assert.equal( PC.ghostCap( 'high' ), 7 );
	assert.equal( PC.ghostCap( 'med' ), 7 );
	assert.equal( PC.ghostCap( 'low' ), 3 );
	assert.ok( PC.ghostGap( 'low' ) > PC.ghostGap( 'high' ) );

} );

test( '冲刺节拍：蹲身 0.24 → 冲刺 0.16 → 挥刀在冲刺最后 0.06 s、挥完即命中（0.40）→ 回到原位在 N10 窗（1.4–2.3 s）；火花 <= N1 上限；冲刺那段本体不画', () => {

	const T = PC.dashTimes();
	assert.ok( near( T.dash, 0.24 ) && near( T.stop, 0.4 ) && near( T.hit, 0.4 ) );
	assert.ok( near( T.hit - T.slash, PC.SLASH.sweep ) );
	assert.ok( T.home >= N.N10[ 0 ] && T.home <= N.N10[ 1 ], `home ${T.home}` );
	assert.ok( PC.DASH.sparkLife <= N.N1[ 1 ] && PC.DASH.sparkLife >= N.N1[ 0 ] );
	assert.equal( PC.dashProgress( 0.1 ), 0 );
	assert.equal( PC.dashProgress( 0.5 ), 1 );
	assert.equal( PC.dashProgress( T.home + 0.05 ), 0 );
	// 位置 30 fps 步进：同一步里不变
	assert.equal( PC.dashProgress( 0.2501 ), PC.dashProgress( 0.2666 ) );
	assert.equal( PC.heroVisible( 0.2 ), true );
	assert.equal( PC.heroVisible( 0.3 ), false );
	assert.equal( PC.heroVisible( 0.41 ), false ); // 命中那一帧（顿帧时本体时钟停在这里）
	assert.equal( PC.heroVisible( 0.44 ), true );
	// 姿势 12 fps：蹲身 → 冲刺 → 挥刀 → 收招 → 退步
	assert.equal( PC.POSES[ PC.poseAt( 0.3 ) ], 'dash' );
	assert.equal( PC.POSES[ PC.poseAt( 0.45 ) ], 'slash' );
	assert.equal( PC.POSES[ PC.poseAt( 1.0 ) ], 'back' );
	// 连放（不蹲身）：间隔夹到 [0.25, 4]
	assert.equal( PC.dashGap( '0.1' ), 0.25 );
	assert.equal( PC.dashGap( '9' ), 4 );
	assert.equal( PC.dashGap( 'x' ), 0 );
	assert.equal( PC.dashGap( null ), 0 );

} );

test( 'X01 像素格对齐：焦平面像素尺寸 = 2·d·tan(fov / 2) / 低分辨率高；吸附偏移 <= 半格、吸完是整数倍', () => {

	const s = PC.pixelWorldSize( 6.4, 40, 135 );
	assert.ok( near( s, 2 * 6.4 * Math.tan( 20 * Math.PI / 180 ) / 135 ) );
	for ( const a of [ - 3.217, - 0.01, 0, 0.0172, 5.555 ] ) {

		const o = PC.snapOffset( a, s );
		assert.ok( Math.abs( o ) <= s / 2 + 1e-12 );
		assert.ok( near( ( a + o ) / s, Math.round( ( a + o ) / s ), 1e-9 ) );

	}

	assert.equal( PC.snapOffset( 1, 0 ), 0 );

} );

function makeDirector( tier = 'high' ) {

	const scene = new THREE.Scene();
	scene.add( new THREE.HemisphereLight( 0xffffff, 0x404040, 0.4 ) );
	const camera = new THREE.PerspectiveCamera( 40, 16 / 9, 0.1, 100 );
	camera.position.set( - 0.7, 2, 3.9 );
	camera.lookAt( 4.3, 1, 0 );
	camera.updateMatrixWorld();
	const d = new VFXDirector( FAKE_RENDERER, scene, camera, { tier, seed: 1 } );
	d.register( X08.dashSlashDef( { id: 'dash' } ) );
	return { d, camera };

}

const instOf = ( d, h ) => d._all.find( ( i ) => i.handle === h );
const params = ( camera, extra = {} ) => Object.assign( {
	position: new THREE.Vector3( 0, 0, 0 ), to: new THREE.Vector3( 2.6, 0, 0 ), target: new THREE.Vector3( 3.4, 1.15, 0 ),
	toCam: new THREE.Vector3( 0, 0, 1 ), floorY: 0, viewFrom: camera.position.clone()
}, extra );

test( '实例：scale 1.5 时刀光、命中按比例放大；整招按 3 份申请、放行；命中只发一次 hit（role dash、顿帧 0.17）；残影同时 <= 上限；火花颗数按档', async () => {

	for ( const tier of [ 'high', 'low' ] ) {

		const { d, camera } = makeDirector( tier );
		const hits = [];
		d.on( 'hit', ( e ) => hits.push( { role: e.role, hitStop: e.hitStop, shake: e.shake } ) );
		const S = 1.5;
		const h = d.spawn( 'dash', params( camera, { scale: S } ) );
		const inst = instOf( d, h );
		assert.equal( inst.flash, 1 );
		assert.equal( inst.scale, S );
		assert.ok( near( Math.abs( inst.crescent.scale.x ), S ) );
		assert.ok( near( inst.hit.scale.x, X08.HIT_HALF * 2 * S ) );
		let ghostMax = 0, sparkMax = 0;
		for ( let k = 0; k < 120; k ++ ) {

			d.tick( 1 / 60 );
			if ( ! inst.slot ) break;
			ghostMax = Math.max( ghostMax, inst.ghostsLive );
			sparkMax = Math.max( sparkMax, inst.sparkLive );

		}

		assert.equal( hits.length, 1, tier );
		assert.equal( hits[ 0 ].role, 'dash' );
		assert.equal( hits[ 0 ].hitStop, PC.DASH.hit.hitStop );
		assert.equal( hits[ 0 ].shake, PC.DASH.hit.shake );
		assert.ok( ghostMax >= 1 && ghostMax <= PC.ghostCap( tier ), `${tier} ghosts ${ghostMax}` );
		assert.equal( sparkMax, PC.DASH.sparks[ tier ] );

	}

} );

test( '实例：被拒的一发（1 秒里额度已用完）—— 刀光收细线、只到第 1 档、没有回声弧与刀尖高光，没有白主帧，火花 <= 3，震屏 0.2 倍', async () => {

	const { d, camera } = makeDirector( 'high' );
	const hits = [];
	d.on( 'hit', ( e ) => hits.push( e.shake ) );
	const a = instOf( d, d.spawn( 'dash', params( camera ) ) );
	const b = instOf( d, d.spawn( 'dash', params( camera ) ) ); // 同一刻第二发：3 份额度已用光
	assert.equal( a.flash, 1 );
	assert.equal( b.flash, 0 );
	let starB = 0, echoB = 0, glintB = 0, sparkB = 0, hotB = 0, wkB = 1;
	for ( let k = 0; k < 120; k ++ ) {

		d.tick( 1 / 60 );
		if ( ! b.slot ) break;
		const U = b.crescent.material.userData.u;
		starB = Math.max( starB, b.hit.material.userData.u.star.value );
		echoB = Math.max( echoB, U.ek.value );
		glintB = Math.max( glintB, U.glint.value );
		sparkB = Math.max( sparkB, b.sparkLive );
		hotB = Math.max( hotB, U.hot.value );
		wkB = Math.min( wkB, U.wk.value );

	}

	assert.equal( starB, 0 );
	assert.equal( echoB, 0 );
	assert.equal( glintB, 0 );
	assert.ok( sparkB <= 3 && sparkB > 0 );
	assert.ok( hotB <= 0.3 + 1e-9 );
	assert.equal( wkB, X08.DENIED_SLASH_WIDTH );
	assert.deepEqual( hits.slice().sort(), [ PC.DASH.hit.shake * X08.DENIED_SHAKE, PC.DASH.hit.shake ].sort() );

} );

test( '闪光额度：连放每 0.3 s 一发时任意 1 秒最多放行 1 发（整招 3 份，Director 1 秒窗口 3 个名额）', async () => {

	const { d, camera } = makeDirector( 'high' );
	const granted = [];
	for ( let i = 0; i < 10; i ++ ) {

		const inst = instOf( d, d.spawn( 'dash', params( camera ) ) );
		if ( inst.flash > 0 ) granted.push( d.time );
		for ( let k = 0; k < 18; k ++ ) d.tick( 1 / 60 );

	}

	assert.ok( granted.length >= 2 );
	for ( const t of granted ) assert.ok( granted.filter( ( x ) => x >= t && x <= t + 1 + 1e-9 ).length <= 1, `t ${t}` );

} );

test( '实例：每个实例自己的 GPU 资源（姿势几何、材质、uniform），dispose 只释放自己的', async () => {

	const { d } = makeDirector( 'med' );
	const def = d.defs.get( 'dash' );
	const a = new X08.DashSlashInstance( d, def ), b = new X08.DashSlashInstance( d, def );
	assert.notEqual( a.crescent.material, b.crescent.material );
	assert.notEqual( a.crescent.geometry, b.crescent.geometry );
	assert.notEqual( a.hit.material, b.hit.material );
	assert.notEqual( a.ghosts[ 0 ].material, b.ghosts[ 0 ].material );
	assert.notEqual( a.poseGeoms[ 0 ], b.poseGeoms[ 0 ] );
	assert.notEqual( a.crescent.material.userData.u.k, b.crescent.material.userData.u.k );
	let disposed = 0;
	a.poseGeoms[ 3 ].addEventListener( 'dispose', () => disposed ++ );
	b.poseGeoms[ 3 ].addEventListener( 'dispose', () => assert.fail( '另一个实例的几何不该被释放' ) );
	a.crescent.material.addEventListener( 'dispose', () => disposed ++ );
	a.dispose();
	assert.equal( disposed, 2 );

} );

test( '层清单：>= 5 种角色（body / core / flash / sparks / smoke）、无 lint 问题', async () => {

	const { d } = makeDirector( 'high' );
	const m = d.layerManifest( 'dash' );
	assert.ok( m );
	assert.deepEqual( m.lint, [] );
	assert.ok( new Set( m.layers.map( ( l ) => l.role ) ).size >= 5 );

} );

test( '示范清单：D7 已启用，导出与 D1–D6 同一形状', async () => {

	const { DEMOS } = await imp( 'demo/engine/demos/index.js' );
	const D7 = DEMOS.find( ( x ) => x.id === 'D7' );
	assert.ok( D7 && ! D7.disabled );
	for ( const k of [ 'name', 'covers', 'style', 'recipes', 'cycle', 'camera', 'effectIds', 'groupMeta', 'preload', 'setup' ] ) assert.ok( k in D7, k );
	assert.equal( D7.covers, 'N10 N5 N1' );
	assert.deepEqual( Object.keys( D7.effectIds ), [ 'dash' ] );

} );

test( 'd7.budget.json：高亮 <= 8%、闪光常规 <= 1 次/秒（连放 <= 3）、没有 bloom 与发射器、overdraw 每档比 PC 上限至少留 1 层（high 5、med 4、low 3）、节奏在 N 窗里、像素格稳定', () => {

	const f = join( ROOT, 'demo', 'engine', 'demos', 'd7.budget.json' );
	assert.ok( existsSync( f ), 'd7.budget.json 已导出' );
	const b = JSON.parse( readFileSync( f, 'utf8' ) );
	const m = b._meta.d7;
	for ( const cam of [ 'mid', 'close' ] ) for ( const tier of [ 'high', 'med', 'low' ] ) {

		const r = m.readings[ cam ][ tier ];
		assert.ok( r.peakBrightPct <= 8 && r.peakFlashesPerS <= 1 && r.alarms === 0, `${cam} ${tier}` );

	}

	assert.ok( Object.keys( m.flash_cases ).length >= 24 );
	for ( const [ k, r ] of Object.entries( m.flash_cases ) ) {

		assert.ok( r.peakBrightPct <= 8 && r.alarms === 0 && r.simT >= 8, k );
		assert.ok( r.peakFlashesPerS <= ( k.includes( 'gap' ) ? 3 : 1 ), k );

	}

	const lim = { high: 5, med: 4, low: 3 };
	for ( const t of [ 'high', 'med', 'low' ] ) {

		for ( const v of Object.values( m.overdraw_by_cam[ t ] ) ) assert.ok( v.mid <= lim[ t ] - 1 && v.close <= lim[ t ] - 1, `overdraw ${t}` );
		const tm = m.timing[ t ];
		assert.ok( tm.home_s >= 1.4 && tm.home_s <= 2.3 && tm.sparks_s >= 0.28 && tm.sparks_s <= 0.9 );
		assert.ok( Math.abs( tm.sweep_s - 0.06 ) <= 1 / 30 + 1e-6 && Math.abs( tm.hold_s - 0.06 ) <= 1 / 30 + 1e-6 );

	}

	const fx = Object.fromEntries( b.effects.map( ( e ) => [ e.id, e ] ) );
	assert.deepEqual( fx[ 'D7-dash' ].flash_times_ms, [ 400 ] );
	assert.equal( fx[ 'D7-dash' ].emitters, 0 );
	assert.equal( fx[ 'D7-dash' ].post_passes, 0 );
	for ( const cam of [ 'mid', 'close' ] ) {

		const on = m.pixel_stability[ `snap-${cam}` ], off = m.pixel_stability[ `nosnap-${cam}` ];
		assert.ok( on.maxSwim <= 0.01 && on.meanSwim <= 0.15 * off.meanSwim, cam );

	}

} );
