// D8「冰冻 + 火把 + 拾取 + 可交互高亮」（ART-D8）的纯函数与实例测试：
//   冰冻 0.9 s 从脚冻到头顶（front = amount × 1.25 − 0.12、单调）、节拍表都在一轮 5 s 里；火苗数 low × 0.3、光池闪动按周期循环、
//   固定 4 盏光池借满不扩容；呼吸 <= 1 Hz 且整除一轮（首尾帧相同）；反向外壳描边在任何深度都挪恒定 2 px；爆星星芒往外冲、星片快慢拉开、引导线淡入淡出；连放间隔夹取；
//   真建实例（Node 里的 VFXDirector，three / three.quarks 走 demo/vendor）：每个实例自己的 GPU 资源、重复冰冻从已冻到的高度接着爬、
//   闪光被限流时冰冻 / 拾取放行 0、一排火把一个实例（4 支借满 4 盏光）、low 档火苗 1 条且不出火星、光池场景灯数不变、
//   同一个 key 的冰冻 / 爆星随机量相同（整轮循环逐像素相同的前提）、高亮描边网格不进 bloom（自发光权重 0）；
//   示范清单里 D8 已启用；d8.budget.json 的硬读数（同屏特效 <= 4、overdraw 余量）。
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
const { loadAtlasSet } = await imp( 'code/threejs/atlas.js' );
const W = await imp( 'code/threejs/recipes/world-core.js' );
const M10 = await imp( 'code/threejs/recipes/M10-freeze.js' );
const M08 = await imp( 'code/threejs/recipes/M08-torch.js' );
const M14 = await imp( 'code/threejs/recipes/M14-pickup.js' );
const M06 = await imp( 'code/threejs/recipes/M06-outline.js' );

const fileFetch = async ( url ) => {

	const buf = readFileSync( fileURLToPath( url ) );
	return { ok: true, status: 200, json: async () => JSON.parse( buf.toString( 'utf8' ) ), arrayBuffer: async () => buf.buffer.slice( buf.byteOffset, buf.byteOffset + buf.byteLength ) };

};

const TEX_URL = pathToFileURL( join( ROOT, 'demo', 'assets', 'vfx-tex' ) + '/' ).href;
const FAKE_RENDERER = { backend: { isWebGPUBackend: true }, outputColorSpace: THREE.SRGBColorSpace };
const near = ( a, b, e = 1e-9 ) => Math.abs( a - b ) <= e;

test( '冰冻：0.9 s 从脚冻到头顶；front = amount × 1.25 − 0.12（0 时 −0.12 整个没冻、1 时 1.13 盖过头顶）、单调；节拍都在一轮 5 s 里', () => {

	const F = W.FREEZE, B = W.D8_BEATS;
	assert.equal( F.duration, 0.9 );
	assert.equal( W.freezeAmount( 0 ), 0 );
	assert.ok( near( W.freezeAmount( 0.9 ), 1 ) && near( W.freezeAmount( 2 ), 1 ) );
	assert.ok( W.freezeAmount( 0.85 ) < 1, '0.9 s 才冻满' );
	let prev = - 1;
	for ( let t = 0; t <= 1; t += 1 / 120 ) {

		const a = W.freezeAmount( t );
		assert.ok( a >= prev - 1e-12 );
		prev = a;
		assert.ok( near( W.freezeFront( a ), a * 1.25 - 0.12, 1e-12 ) );

	}

	assert.ok( near( W.freezeFront( 0 ), - 0.12 ) && near( W.freezeFront( 1 ), 1.13 ) );
	assert.ok( ! W.frozenAt( 0, 0 ) && W.frozenAt( 1, 1 ) );
	// 头顶（归一化 1）在 0.9 s 时刚好冻上，之前没有
	// 头顶（归一化 1）连前沿的噪声起伏（± wobble / 2）一起，0.9 s 时整个盖住；0.6 s 时还没到头顶
	assert.ok( W.freezeFront( W.freezeAmount( 0.9 ) ) - F.wobble / 2 >= 1 - 1e-9 );
	assert.ok( ! W.frozenAt( 1, W.freezeAmount( 0.6 ) ) );
	assert.equal( B.cycle, W.D8_CYCLE );
	for ( const k of [ 'freeze', 'thaw', 'pickup', 'guideIn', 'respawn', 'hoverOn', 'hoverOff' ] ) assert.ok( B[ k ] >= 0 && B[ k ] < B.cycle, k );
	assert.ok( B.thaw > F.duration && B.thaw + F.thaw + F.shards.life <= B.cycle, '解冻、碎冰落地都在本轮里' );
	assert.ok( B.guideIn < B.pickup && B.pickup < B.respawn && B.hoverOn < B.hoverOff );

} );

test( '火把：火苗数 high / med 3、low × 0.3 → 1；光池闪动按 2.5 s 周期循环且整除一轮；相位折回；星点亮度 0.05 / d − 0.1', () => {

	assert.equal( W.torchTongues( 'high' ), 3 );
	assert.equal( W.torchTongues( 'med' ), 3 );
	assert.equal( W.torchTongues( 'low' ), 1 );
	const P = W.TORCH.period;
	assert.ok( Number.isInteger( W.D8_CYCLE / P ) );
	for ( const ph of [ 0, 0.31, 0.58 ] ) for ( let t = 0; t < P; t += 0.07 ) {

		assert.ok( near( W.torchFlicker( t, ph ), W.torchFlicker( t + P, ph ), 1e-9 ) );
		assert.ok( near( W.torchFlicker( t, ph ), W.torchFlicker( t + W.D8_CYCLE, ph ), 1e-9 ) );
		const f = W.torchFlicker( t, ph );
		assert.ok( f > 0.85 && f < 1.15, '闪动幅度 <= ±11%' );

	}

	for ( const s of W.TORCH.scroll ) assert.ok( Number.isInteger( s ), '噪声滚动的圈数是整数' );
	assert.ok( near( W.loopPhase( 0.3 ), W.loopPhase( 0.3 + P ), 1e-12 ) );
	assert.ok( near( W.sparkleFalloff( 0.25 ), 0.1 ) && W.sparkleFalloff( 0.5 ) === 0 );

} );

test( '固定光池：4 个槽，借满返回 −1 不扩容；同一个对象重复借拿到同一个槽；还了能再借', () => {

	const s = new W.LoopLightSlots();
	assert.equal( s.size, 4 );
	const who = [ {}, {}, {}, {}, {} ];
	assert.deepEqual( who.slice( 0, 4 ).map( ( w ) => s.acquire( w ) ), [ 0, 1, 2, 3 ] );
	assert.equal( s.acquire( who[ 4 ] ), - 1 );
	assert.equal( s.acquire( who[ 2 ] ), 2 );
	assert.equal( s.used, 4 );
	s.release( who[ 1 ] );
	assert.equal( s.acquire( who[ 4 ] ), 1 );

} );

test( '高亮：呼吸 <= 1 Hz 且一轮里是整数次（循环首尾相同）；开关淡入 0.15 s；自动演示的悬停时段；轮廓光 p = 3', () => {

	const H = W.HOVER;
	assert.ok( H.breathHz > 0 && H.breathHz <= 1 );
	assert.ok( near( ( W.D8_CYCLE * H.breathHz ) % 1, 0, 1e-9 ) );
	for ( let t = 0; t < 2; t += 0.05 ) {

		assert.ok( near( W.breath( t ), W.breath( t + W.D8_CYCLE ), 1e-9 ) );
		assert.ok( W.breath( t ) >= 0 && W.breath( t ) <= 1 );

	}

	let lv = 0, n = 0;
	while ( lv < 1 ) {

		lv = W.hoverStep( lv, true, 1 / 60 );
		n ++;

	}

	assert.ok( n >= 8 && n <= 10, `淡入 ${n} 步` );
	assert.equal( W.hoverStep( 0.05, false, 1 / 60 ), 0 );
	assert.ok( ! W.autoHover( 0.5 ) && W.autoHover( 1 ) && ! W.autoHover( 4.6 ) );
	// 复审 P2：时钟按 1/60 浮点累加，节拍正好落在步上（0.55 = 33 步、4.45 = 267 步）；每一轮的开 / 关必须落在同一步（否则第二轮淡入晚一帧，t 与 t + 5 s 不同）
	{

		let t = 0;
		const seq = [];
		for ( let s = 1; s <= 1200; s ++ ) {

			t += 1 / 60;
			seq.push( W.autoHover( t - Math.floor( t / W.D8_CYCLE + 1e-9 ) * W.D8_CYCLE ) );

		}

		for ( let s = 0; s < 300; s ++ ) for ( const k of [ 1, 2, 3 ] ) assert.equal( seq[ s ], seq[ s + 300 * k ], `悬停开关第 ${s + 1} 步 vs 第 ${k + 1} 轮` );
		assert.ok( seq[ 32 ] && ! seq[ 31 ] && ! seq[ 266 ] && seq[ 265 ], '0.55 s（第 33 步）开、4.45 s（第 267 步）关' );

	}

	assert.equal( H.rimPower, 3 );
	assert.ok( near( W.rimFresnel( 0 ), 1 ) && near( W.rimFresnel( 1 ), 0 ) && near( W.rimFresnel( 0.5 ), 0.125 ) );
	assert.ok( H.rim[ 1 ] < 1, '轮廓光峰值 < 1（不刺眼）' );

} );

test( '反向外壳描边：任何深度（clip.w）、任何法线方向、任何分辨率，屏幕上都挪恒定 2 px', () => {

	for ( const size of [ [ 960, 540 ], [ 1920, 1080 ], [ 640, 360 ] ] ) for ( const w of [ 0.5, 3, 12, 40 ] ) for ( const n of [ [ 1, 0 ], [ 0, 1 ], [ 0.6, - 0.8 ], [ - 3, 2 ] ] ) {

		const c = [ 0.1 * w, - 0.2 * w, 0.5 * w, w ];
		const o = W.hullClipOffset( c, n, size );
		const dx = ( o[ 0 ] - c[ 0 ] ) / w * size[ 0 ] / 2, dy = ( o[ 1 ] - c[ 1 ] ) / w * size[ 1 ] / 2;
		assert.ok( near( Math.hypot( dx, dy ), 2, 1e-9 ), `${size} w=${w} n=${n}` );
		assert.equal( o[ 2 ], c[ 2 ] );
		assert.equal( o[ 3 ], c[ 3 ] );

	}

	assert.equal( W.HOVER.px, 2 );

} );

test( '拾取：爆星星芒从中心附近往外冲、只增不减；星片快慢拉开（不排成一圈）、飞出后收小；引导线 0.35 s 淡入、拾取后 0.2 s 收掉；宝石重新冒出 outBack 落回 1；连放间隔夹到 [0.25, 2]', () => {

	let prev = 0;
	for ( let t = 0; t <= 0.4; t += 0.01 ) {

		const r = W.burstRay( t );
		assert.ok( r >= prev - 1e-12 );
		prev = r;

	}

	assert.ok( W.burstRay( 0 ) > 0 && near( W.burstRay( 1 ), W.PICKUP.burst.rays.radius ) );
	assert.equal( W.PICKUP.burst.ring, undefined, '不画白环（近景读成徽章）' );
	const lo = W.burstStarSeed( 0, () => 0 ), hi = W.burstStarSeed( 0, () => 0.999 );
	assert.ok( hi.speed / lo.speed >= 2, `星片快慢差 ${hi.speed / lo.speed}` );
	// 复审 P2：7 颗星同色、同大小读成贴纸 —— 大小差 >= 2.5 倍、色调至少 4 种（每颗星按序号取）、星的勾边不是暗褐
	assert.ok( hi.size / lo.size >= 2.5, `星片大小差 ${hi.size / lo.size}` );
	const tints = W.PICKUP.burst.tints;
	assert.ok( Array.isArray( tints ) && tints.length >= W.PICKUP.burst.stars && new Set( tints.map( ( x ) => x[ 0 ] ) ).size >= 4, '星片色调 >= 4 种' );
	for ( const [ , rim ] of tints ) assert.ok( ( ( rim >> 16 ) & 255 ) >= 0xa0, `星片勾边不压成暗褐 ${rim.toString( 16 )}` );
	const seed = W.burstStarSeed( 0, () => 0.5 );
	assert.ok( W.burstStarPose( seed, 0.5 ).r > W.burstStarPose( seed, 0.1 ).r );
	assert.ok( W.burstStarPose( seed, 1 ).s <= 1e-9 );
	const B = W.D8_BEATS;
	assert.equal( W.guideAlpha( B.guideIn - 0.01 ), 0 );
	assert.ok( near( W.guideAlpha( B.guideIn + W.PICKUP.guide.fadeIn ), 1 ) );
	assert.ok( near( W.guideAlpha( 1.5 ), 1 ) );
	assert.ok( W.guideAlpha( B.pickup + 0.1 ) > 0 && W.guideAlpha( B.pickup + 0.1 ) < 1 );
	assert.equal( W.guideAlpha( B.pickup + 0.25 ), 0 );
	assert.ok( near( W.outBack( 1 ), 1 ) && W.outBack( 0.7 ) > 1 );
	assert.ok( Number.isInteger( W.D8_CYCLE / W.PICKUP.gem.bobPeriod ) );
	assert.equal( W.rapidGap( null ), 0 );
	assert.equal( W.rapidGap( '0.1' ), 0.25 );
	assert.equal( W.rapidGap( '5' ), 2 );
	assert.equal( W.rapidGap( '0.3' ), 0.3 );

} );

// ---------------------------------------------------------------------------
// 实例
// ---------------------------------------------------------------------------

function figure() {

	const g = new THREE.CylinderGeometry( 0.25, 0.3, 1.5, 12, 4 );
	g.translate( 0, 0.75, 0 );
	return g;

}

async function makeDirector( tier = 'high' ) {

	await loadAtlasSet( TEX_URL, { tier, fetch: fileFetch } );
	const scene = new THREE.Scene();
	scene.add( new THREE.HemisphereLight( 0xffffff, 0x404040, 0.4 ) );
	const camera = new THREE.PerspectiveCamera( 40, 16 / 9, 0.1, 100 );
	camera.position.set( - 0.7, 2, 3.9 );
	camera.lookAt( 4.3, 1, 0 );
	camera.updateMatrixWorld();
	const d = new VFXDirector( FAKE_RENDERER, scene, camera, { tier, seed: 1 } );
	const geo = figure();
	const pool = new M08.LoopLightPool( scene );
	d.register( M10.freezeDef( { id: 'freeze', geometry: geo } ) );
	d.register( M08.torchDef( { id: 'torch', pool } ) );
	d.register( M14.pickupDef( { id: 'pickup' } ) );
	d.register( M06.hoverDef( { id: 'hover', geometry: new THREE.BoxGeometry( 0.7, 0.5, 0.5 ) } ) );
	const target = new THREE.Mesh( geo, M10.freezeMaterial( { geometry: geo } ) );
	target.position.set( 4, 0, 0 );
	scene.add( target );
	const chest = new THREE.Mesh( new THREE.BoxGeometry( 0.7, 0.5, 0.5 ), M06.hoverMaterial() );
	chest.position.set( 5, 0.25, 0.5 );
	scene.add( chest );
	return { d, scene, pool, target, chest };

}

const instOf = ( d, h ) => d._all.find( ( i ) => i.handle === h );

test( '实例：冰冻 0.9 s 冻满、按时解冻；重复冰冻从已冻到的高度接着爬（不从脚底重来）；被限流时放行 0', async () => {

	const { d, target } = await makeDirector( 'high' );
	const h = d.spawn( 'freeze', { target, floorY: 0, thawAt: W.D8_BEATS.thaw } );
	const f = instOf( d, h );
	assert.equal( f.flash, 1 );
	for ( let k = 0; k < 27; k ++ ) d.tick( 1 / 60 ); // 0.45 s
	const half = target.material.userData.freeze.amount.value;
	assert.ok( near( half, W.freezeAmount( 0.45 ), 0.03 ), `0.45 s 冻到 ${half}` );
	// 再冻一次：新实例接着爬
	h.kill();
	const h2 = d.spawn( 'freeze', { target, floorY: 0, thawAt: W.D8_BEATS.thaw } );
	const f2 = instOf( d, h2 );
	assert.ok( target.material.userData.freeze.amount.value >= half - 1e-6, '没有从脚底重来' );
	assert.ok( f2.t > 0.3, `接着冻的起点 ${f2.t}` );
	for ( let k = 0; k < 40; k ++ ) d.tick( 1 / 60 );
	assert.ok( near( target.material.userData.freeze.amount.value, 1, 1e-6 ) );
	let thawed = false;
	for ( let k = 0; k < 400 && f2.slot; k ++ ) {

		d.tick( 1 / 60 );
		if ( f2.phase === 'thaw' ) thawed = true;

	}

	assert.ok( thawed, '到点解冻' );
	// 限流：这 1 秒的名额用完后冰冻、拾取都放行 0
	for ( let i = 0; i < 3; i ++ ) d.requestFlash( 1 );
	const f3 = instOf( d, d.spawn( 'freeze', { target, floorY: 0 } ) );
	const p3 = instOf( d, d.spawn( 'pickup', { base: new THREE.Vector3( 4.5, 0.55, 0 ), floorY: 0 } ) );
	assert.equal( f3.flash, 0 );
	assert.equal( p3.pick( new THREE.Vector3( 4.5, 0.55, 0 ) ), 0 );
	assert.equal( p3.flash, 0 );

} );

test( '实例：每个实例自己的 GPU 资源（材质、uniform、几何），dispose 只释放自己的', async () => {

	const { d, target, chest } = await makeDirector( 'med' );
	const a = new M10.FreezeInstance( d, d.defs.get( 'freeze' ) ), b = new M10.FreezeInstance( d, d.defs.get( 'freeze' ) );
	assert.notEqual( a.shell.material, b.shell.material );
	assert.notEqual( a.U.amount, b.U.amount );
	assert.notEqual( a.patch.material, b.patch.material );
	const t1 = new M08.TorchInstance( d, d.defs.get( 'torch' ) ), t2 = new M08.TorchInstance( d, d.defs.get( 'torch' ) );
	assert.notEqual( t1.flames.flame0.material, t2.flames.flame0.material );
	assert.notEqual( t1.flames.flame0.material, t1.flames.flame1.material, '一排里每支火把各自一份材质' );
	assert.notEqual( t1.U[ 0 ].phase, t2.U[ 0 ].phase );
	const p1 = new M14.PickupInstance( d, d.defs.get( 'pickup' ) ), p2 = new M14.PickupInstance( d, d.defs.get( 'pickup' ) );
	assert.notEqual( p1.U, p2.U );
	assert.notEqual( p1.quad.material, p2.quad.material );
	assert.notEqual( p1.guideLine.material, p2.guideLine.material );
	assert.notEqual( p1.guideLine.geometry, p2.guideLine.geometry );
	assert.notEqual( p1.auraPool.material, p2.auraPool.material );
	const h1 = new M06.HoverInstance( d, d.defs.get( 'hover' ) ), h2 = new M06.HoverInstance( d, d.defs.get( 'hover' ) );
	assert.notEqual( h1.hull.material, h2.hull.material );
	assert.notEqual( h1.hull.geometry, h2.hull.geometry );
	assert.notEqual( h1.U.k, h2.U.k );
	// 两个被冻 / 被高亮的物体各有一份材质 uniform
	assert.notEqual( target.material.userData.freeze.amount, M10.freezeMaterial( { geometry: target.geometry } ).userData.freeze.amount );
	assert.notEqual( chest.material.userData.hover.rim, M06.hoverMaterial().userData.hover.rim );
	let disposed = 0;
	a.shell.material.addEventListener( 'dispose', () => disposed ++ );
	b.shell.material.addEventListener( 'dispose', () => assert.fail( '另一个实例的材质不该被释放' ) );
	a.dispose();
	assert.equal( disposed, 1 );

} );

test( '实例：同一个 key 的冰冻与爆星取同一份随机量（整轮循环逐像素相同的前提）；不给 key 按出生序号 / 拾取次数', async () => {

	const { d, target } = await makeDirector( 'high' );
	const seq = ( key ) => {

		const h = d.spawn( 'freeze', { target, floorY: 0, key } );
		const f = instOf( d, h );
		const s = f.rng.seed;
		h.kill();
		target.material.userData.freeze.amount.value = 0;
		return s;

	};

	const a = seq( 0 ), b = seq( 0 ), c = seq( null ), e = seq( null );
	assert.equal( a, b );
	assert.notEqual( c, e );
	assert.notEqual( a, c );
	const p = instOf( d, d.spawn( 'pickup', { base: new THREE.Vector3( 4.5, 0.55, 0 ), floorY: 0 } ) );
	const pos = new THREE.Vector3( 4.5, 0.55, 0 );
	p.pick( pos, { key: 0 } );
	const s0 = JSON.stringify( p.seeds ), u0 = p.U.seed.value;
	for ( let k = 0; k < 60; k ++ ) d.tick( 1 / 60 );
	p.pick( pos, { key: 0 } );
	assert.equal( JSON.stringify( p.seeds ), s0 );
	assert.equal( p.U.seed.value, u0 );
	p.pick( pos );
	assert.notEqual( JSON.stringify( p.seeds ), s0 );
	assert.equal( d.layerManifest( 'pickup' ).lint.length, 0 );

} );

test( '实例：一排 4 支火把是 1 个实例；只绕 y 轴转、锚点在底边；low 档火苗 1 条、不出火星；4 支借满 4 盏光、场景灯数整段不变', async () => {

	for ( const tier of [ 'high', 'low' ] ) {

		const { d, scene, pool } = await makeDirector( tier );
		const count = () => {

			let n = 0;
			scene.traverse( ( o ) => { if ( o.isLight ) n ++; } );
			return n;

		};

		const n0 = count();
		const positions = [ 0, 1, 2, 3 ].map( ( i ) => new THREE.Vector3( i, 1.2, - 2 ) );
		const h = d.spawn( 'torch', { positions, phases: [ 0, 0.25, 0.5, 0.75 ] } );
		for ( let k = 0; k < 90; k ++ ) d.tick( 1 / 60 );
		assert.equal( d.kernel.activeCount, 1, '一排火把只占 1 个特效' );
		assert.equal( pool.used, 4 );
		assert.equal( count(), n0 );
		const t = instOf( d, h );
		assert.equal( t.inspect().torches, 4 );
		for ( let i = 0; i < 4; i ++ ) {

			const f = t.flames[ 'flame' + i ];
			assert.equal( f.rotation.x, 0 );
			assert.equal( f.rotation.z, 0 );
			f.geometry.computeBoundingBox();
			assert.ok( near( f.geometry.boundingBox.min.y, 0, 1e-6 ), `锚点在底边 ${f.geometry.boundingBox.min.y}` );
			assert.ok( f.position.distanceTo( positions[ i ] ) < 1e-9 );
			assert.equal( t.U[ i ].tongues.value, tier === 'low' ? 1 : 3 );
			assert.equal( t.sparks[ 'sparks' + i ].visible, tier !== 'low' );

		}

		assert.equal( d.layerManifest( 'torch' ).lint.length, 0 );
		h.kill();
		d.tick( 1 / 60 );
		assert.equal( pool.used, 0 );
		assert.equal( count(), n0 );

	}

} );

test( '实例：高亮描边网格、P05 叠加层都不进 bloom（自发光权重 0）；low 档轮廓光关、只留外壳', async () => {

	for ( const tier of [ 'high', 'low' ] ) {

		const { d, chest } = await makeDirector( tier );
		const state = { on: true, mode: 'post' };
		const h = instOf( d, d.spawn( 'hover', { target: chest, state } ) );
		for ( let k = 0; k < 30; k ++ ) d.tick( 1 / 60 );
		const ins = h.inspect();
		assert.equal( ins.hullEmissive, 0 );
		assert.equal( ins.overlayEmissive, 0 );
		assert.equal( ins.level, 1 );
		assert.equal( ins.px, 2 );
		if ( tier === 'low' ) {

			assert.equal( ins.mode, 'hull', 'low 档 P05 退回外壳' );
			assert.equal( ins.rim, 0 );
			assert.ok( ins.hull );

		} else {

			assert.equal( ins.mode, 'post' );
			assert.ok( ins.rim > 0 && ins.rim < 1 );

		}

	}

} );

test( '示范清单：D8 已启用，导出与 D1–D6 同一形状', async () => {

	const { DEMOS } = await imp( 'demo/engine/demos/index.js' );
	const D8 = DEMOS.find( ( x ) => x.id === 'D8' );
	assert.ok( D8 && ! D8.disabled );
	for ( const k of [ 'name', 'covers', 'style', 'recipes', 'cycle', 'camera', 'effectIds', 'groupMeta', 'preload', 'setup' ] ) assert.ok( k in D8, k );
	assert.equal( D8.covers, 'N4 N6 N8 N15' );
	assert.equal( D8.cycle, 5 );
	assert.deepEqual( Object.keys( D8.effectIds ), [ 'freeze', 'torch', 'pickup', 'hover' ] );

} );

test( 'd8.budget.json：同屏特效 <= 4、高亮 <= 8%、闪光 0（含正午、连放、多种子）、overdraw 每项比 PC 档上限至少留 1 层（high <= 4、med <= 3、low <= 2）、描边恒定 2 px 且不进 bloom、循环首尾帧全分辨率相同、闪光时刻：冰冻 0、拾取 2000', () => {

	const f = join( ROOT, 'demo', 'engine', 'demos', 'd8.budget.json' );
	assert.ok( existsSync( f ), 'd8.budget.json 已导出' );
	const b = JSON.parse( readFileSync( f, 'utf8' ) );
	const m = b._meta.d8;
	for ( const cam of [ 'mid', 'close' ] ) for ( const tier of [ 'high', 'med', 'low' ] ) {

		const r = m.readings[ cam ][ tier ];
		assert.ok( r.peakBrightPct <= 8 && r.peakFlashesPerS === 0 && r.alarms === 0, `${cam} ${tier}` );

	}

	assert.ok( Object.keys( m.flash_cases ).length >= 8 );
	const seeds = new Set();
	for ( const [ k, r ] of Object.entries( m.flash_cases ) ) {

		assert.ok( r.peakBrightPct <= 8 && r.peakFlashesPerS === 0 && r.alarms === 0, k );
		seeds.add( r.seed );

	}

	assert.ok( seeds.size >= 3, '多种子' );
	assert.ok( b.scene.peak_concurrent_effects <= 4, `同屏特效 ${b.scene.peak_concurrent_effects}` );
	const lim = { high: 4, med: 3, low: 2 };
	for ( const t of [ 'high', 'med', 'low' ] ) {

		assert.ok( m.scene_overdraw_layers[ t ] <= lim[ t ], `scene overdraw ${t}` );
		for ( const [ k, v ] of Object.entries( m.overdraw_by_cam[ t ] ) ) assert.ok( v.mid <= lim[ t ] && v.close <= lim[ t ], `${t} ${k}` );
		const tm = m.timing[ t ];
		assert.ok( tm.freeze_full_s >= 0.85 && tm.freeze_full_s <= 0.95 && tm.breath_hz > 0 && tm.breath_hz <= 1 && tm.lights_used === 4 );

	}

	for ( const [ k, v ] of Object.entries( m.outline ) ) {

		assert.ok( Math.abs( v.median - 2 ) <= 0.6, `描边宽 ${k}` );
		if ( v.hasEmissive ) assert.ok( v.emissiveInRing === 0 && v.emissiveAll > 0, `不进 bloom ${k}` );

	}

	assert.ok( m.loop.length >= 6 && m.loop.every( ( p ) => p.same === true && p.fullRes === true ) );
	assert.ok( m.loop.some( ( p ) => p.mode === 'default' ) && m.loop.some( ( p ) => p.mode === 'loops' ) );
	const fx = Object.fromEntries( b.effects.map( ( e ) => [ e.id, e ] ) );
	assert.deepEqual( fx[ 'D8-freeze' ].flash_times_ms, [ 0 ] );
	assert.deepEqual( fx[ 'D8-pickup' ].flash_times_ms, [ 2000 ] );
	assert.deepEqual( fx[ 'D8-torch' ].flash_times_ms, [] );
	assert.deepEqual( fx[ 'D8-hover' ].flash_times_ms, [] );

} );
