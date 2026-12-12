// D4 返修（ART-D4-FIX / FIX3）里要真建实例才测得到的三条：
//   1. C07 碎屑的受光是每个实例一份（原来是模块级共享 uniform，两个格挡实例同时在场时后起的会改掉先起的）；
//   2. 格挡组的发射器数按档裁剪到上限内（PC high / med / low 8 / 6 / 4，手机 high 4）：low 档不建拖尾丝、碎屑，
//      运行中切到更高档时补建；墨烟的代码已删（ART-D4-FIX3）；
//   3. 热浪只跟放行了闪光的那几击（ART-D4-FIX3）：1 秒里第 4 击起闪光被 Director 限流掉，热浪也不出；
//   4. 护盾上的白热、结晶按这一击放行的闪光系数缩放（ART-D4-FIX4）：格挡把 requestFlash 的结果带进 impact，写进护盾该槽的 uniform；
//   5. 同时在场的热浪幅度按个数分摊（ART-D4-FIX4）：几圈叠在一起时总幅度不超过一圈满幅，单独一圈照旧满幅。
// 在 Node 里建真的 VFXDirector + 配方实例：three / three.quarks 走 demo/vendor 里锁定的那一份（和实验室页的 importmap 同一套），
// 用 module.registerHooks 把裸模块名映射过去；渲染器只给一个空壳（这里不画），贴图走 loadAtlasSet 的可换 fetch 读本地文件。
//
// 运行：node --test "tests/engine/*.test.mjs"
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
const { VFXDirector } = await imp( 'code/threejs/director.js' );
const { loadAtlasSet } = await imp( 'code/threejs/atlas.js' );
const C07 = await imp( 'code/threejs/recipes/C07-parry.js' );
const M03 = await imp( 'code/threejs/recipes/M03-shield.js' );

// 本地文件当 fetch（loadAtlasSet 的 fetch 可换，见 atlas.js）
const fileFetch = async ( url ) => {

	const buf = readFileSync( fileURLToPath( url ) );
	return { ok: true, status: 200, json: async () => JSON.parse( buf.toString( 'utf8' ) ), arrayBuffer: async () => buf.buffer.slice( buf.byteOffset, buf.byteOffset + buf.byteLength ) };

};

const TEX_URL = pathToFileURL( join( ROOT, 'demo', 'assets', 'vfx-tex' ) + '/' ).href;
const FAKE_RENDERER = { backend: { isWebGPUBackend: true }, outputColorSpace: THREE.SRGBColorSpace };

/** 一个只模拟、不渲染的 Director：场景里一盏半球光（强度 hemi），注册护盾与格挡两个预设。 */
async function makeDirector( tier, hemi = 0.4 ) {

	await loadAtlasSet( TEX_URL, { tier, fetch: fileFetch } );
	const scene = new THREE.Scene();
	const light = new THREE.HemisphereLight( 0xffffff, 0x404040, hemi );
	scene.add( light );
	const camera = new THREE.PerspectiveCamera( 40, 16 / 9, 0.1, 100 );
	camera.position.set( 0, 1.6, 6 );
	camera.lookAt( 0, 1, 0 );
	const d = new VFXDirector( FAKE_RENDERER, scene, camera, { tier, seed: 1 } );
	d.register( M03.shieldDef( { id: 'shield' } ) );
	d.register( C07.parryDef( { id: 'parry' } ) );
	return { d, scene, light };

}

const instOf = ( d, h ) => d._all.find( ( i ) => i.handle === h );

// PC 三档与手机 high 的单特效发射器上限（skills/game-vfx-budget/scripts/vfx_budget_check.py 的 max_emitters_per_effect）
const EMITTER_LIMIT = { high: 8, med: 6, low: 4 };
const MOBILE_HIGH_EMITTERS = 4;

test( 'C07 碎屑受光每个实例一份：两个格挡实例同时在场、场景光不同，后起的不改先起的', async () => {

	const { d, light } = await makeDirector( 'high', 0.15 );
	const hit = { point: new THREE.Vector3( - 0.5, 1.1, 0.3 ), dir: new THREE.Vector3( 1, - 0.1, - 0.2 ), grade: 'perfect' };
	const ha = d.spawn( 'parry', hit );
	const a = instOf( d, ha );
	assert.ok( a, '实例 A 出场' );
	assert.equal( typeof a.inkLight, 'number', '受光值挂在实例上（每个实例一份）' );
	const la = a.inkLight;
	assert.equal( a.ink, undefined, '墨烟代码已删（ART-D4-FIX3）；受光只写碎屑发射器' );
	const debA = a.debris.ps.startColor.color.toArray();
	// 场景变亮（例如过场切到正午），第二个格挡实例出场；A 还在场
	light.intensity = 3.5;
	d.invalidateAmbient();
	const hb = d.spawn( 'parry', hit );
	const b = instOf( d, hb );
	assert.ok( b && b !== a && a.slot && b.slot, '两个实例同时在场' );
	assert.ok( b.inkLight > la + 0.1, `B 按更亮的场景受光：${ b.inkLight } vs ${ la }` );
	assert.equal( a.inkLight, la, 'A 的受光值没被 B 改掉' );
	assert.deepEqual( a.debris.ps.startColor.color.toArray(), debA, 'A 的碎屑发射器带的受光没被 B 改掉' );
	assert.notDeepEqual( b.debris.ps.startColor.color.toArray(), debA, 'B 的碎屑发射器带的是自己的受光' );
	// 解码回来等于各自的受光值（粒子颜色带着受光进着色器，同一个批材质、不同实例各是各的）
	assert.ok( Math.abs( C07.decodeInkLight( a.debris.ps.startColor.color.x, C07.inkLightMode( d ) ) - la ) < 1e-3 );
	assert.ok( Math.abs( C07.decodeInkLight( b.debris.ps.startColor.color.x, C07.inkLightMode( d ) ) - b.inkLight ) < 1e-3 );
	// 模块里不再有共享的受光 uniform
	assert.equal( C07.INK_LIGHT, undefined );

} );

test( '格挡组发射器按档裁剪到上限内：low 档只建火花、电弧碎光、暗火花（<= 4，留余量）；切到 high 补建拖尾丝、碎屑（墨烟代码已删）', async () => {

	const counts = {};
	for ( const tier of [ 'high', 'med', 'low' ] ) {

		const { d } = await makeDirector( tier );
		d.preload( 'parry', 1 );
		d.preload( 'shield', 1 );
		const parry = d._all.find( ( i ) => i.def.id === 'parry' );
		const shield = d._all.find( ( i ) => i.def.id === 'shield' );
		counts[ tier ] = parry.systems.length;
		assert.ok( parry.systems.length <= EMITTER_LIMIT[ tier ], `${ tier } 格挡组发射器 ${ parry.systems.length } > ${ EMITTER_LIMIT[ tier ] }` );
		assert.ok( shield.systems.length <= EMITTER_LIMIT[ tier ], `${ tier } 护盾组发射器 ${ shield.systems.length }` );
		assert.equal( d.footprint( 'parry' ).emitters, parry.systems.length, '预算 JSON 读的足迹和实例结构一致' );

	}

	assert.ok( counts.low < EMITTER_LIMIT.low, `low 档要留余量：${ counts.low }` );
	assert.ok( counts.low <= MOBILE_HIGH_EMITTERS );
	assert.equal( counts.high, 5 );
	// 加载时是 low，运行中切到 high：补建（之后精防就有拖尾丝、碎屑）；再切回 low 不拆（只是不发）
	const { d } = await makeDirector( 'low' );
	d.preload( 'parry', 1 );
	const p = d._all.find( ( i ) => i.def.id === 'parry' );
	assert.equal( p.strands, null );
	assert.equal( p.ink, undefined );
	assert.equal( p.debris, null );
	d.setTier( 'high' );
	assert.ok( p.strands && p.debris, '切到 high 后补建' );
	assert.equal( p.ink, undefined, '墨烟代码已删' );
	assert.equal( p.systems.length, 5 );
	d.setTier( 'low' );
	assert.equal( p.systems.length, 5 );

} );

test( '热浪只跟放行了闪光的那几击（ART-D4-FIX3）：同一秒里 4 次精防，前 3 次放行闪光、开热浪，第 4 次闪光被限流、热浪不出', async () => {

	const { d } = await makeDirector( 'high' );
	const hit = { point: new THREE.Vector3( - 0.5, 1.1, 0.3 ), dir: new THREE.Vector3( 1, - 0.1, - 0.2 ), grade: 'perfect' };
	const got = [];
	for ( let k = 0; k < 4; k ++ ) {

		const inst = instOf( d, d.spawn( 'parry', hit ) );
		got.push( [ inst.flash > 0, inst.hazeOn ] );

	}

	assert.deepEqual( got, [ [ true, true ], [ true, true ], [ true, true ], [ false, false ] ] );
	// med 档本来就不出热浪（放行了闪光也不出）
	const { d: dm } = await makeDirector( 'med' );
	const im = instOf( dm, dm.spawn( 'parry', hit ) );
	assert.ok( im.flash > 0 && im.hazeOn === false );

} );

test( '护盾上的白热、结晶按放行的闪光系数缩放（ART-D4-FIX4）：同一秒 4 次精防，第 4 次闪光被限流，它那个槽的系数是 0', async () => {

	const { d } = await makeDirector( 'high' );
	const hs = d.spawn( 'shield', { center: [ 0, 1, 0 ], radius: 0.4, height: 1.8 } );
	const sh = M03.shieldOf( hs );
	assert.ok( sh && Array.isArray( sh.flashVecs ) && sh.flashVecs.length === M03.SHIELD.slots, '护盾每槽一份闪光系数（flashVecs）' );
	assert.ok( sh.flashVecs.every( ( v ) => v.x === 0 ), '空槽系数 0' );
	const got = [];
	for ( let k = 0; k < 4; k ++ ) {

		const dir = [ Math.cos( k ), 0.2, Math.sin( k ) ];
		const inst = instOf( d, d.spawn( 'parry', { shield: hs, point: sh.pointAt( dir ), dir: new THREE.Vector3( - dir[ 0 ], 0, - dir[ 2 ] ), grade: 'perfect' } ) );
		got.push( [ inst.flash, sh.flashVecs[ inst.ringSlot ].x ] );

	}

	assert.deepEqual( got.map( ( g ) => g[ 0 ] > 0 ), [ true, true, true, false ] );
	for ( const [ f, k ] of got ) assert.equal( k, f, '槽里的系数 = 格挡放行的闪光' );
	// 游戏直接调 impact（不经格挡）：缺省 1；减闪模式下放行的是 0.15，就写 0.15
	const a = sh.impact( { dir: [ 0, 1, 0 ] } );
	assert.equal( sh.flashVecs[ a.slot ].x, 1 );
	const b = sh.impact( { dir: [ 1, 0, 0 ], flash: 0.15 } );
	assert.equal( sh.flashVecs[ b.slot ].x, 0.15 );

} );

test( '同时在场的热浪幅度按个数分摊（ART-D4-FIX4）：3 圈叠在一起时总幅度 <= 一圈满幅，单独一圈照旧满幅', async () => {

	const { DISTORTION_MAX } = await imp( 'code/threejs/distortion.js' );
	const H = C07.PARRY_LOOK.haze;
	const full = DISTORTION_MAX * H.amp;
	const solo = ( t ) => full * Math.pow( 1 - t / H.life, 1.2 ) * Math.min( 1, t / 0.03 );
	const hit = { point: new THREE.Vector3( - 0.5, 1.1, 0.3 ), dir: new THREE.Vector3( 1, - 0.1, - 0.2 ), grade: 'perfect' };
	const { d } = await makeDirector( 'high' );
	const insts = [];
	for ( let k = 0; k < 3; k ++ ) {

		insts.push( instOf( d, d.spawn( 'parry', hit ) ) );
		d.advance( 6 ); // 0.1 s 一下（连挡的节奏）

	}

	assert.ok( insts.every( ( i ) => i.hazeOn && i.t < H.life ), '3 圈都还在' );
	const amps = insts.map( ( i ) => i.wave.uniforms.amp.value );
	const sum = amps.reduce( ( s, x ) => s + x, 0 );
	assert.ok( sum <= full + 1e-9, `3 圈总幅度 ${ sum } > 一圈满幅 ${ full }` );
	insts.forEach( ( i, k ) => assert.ok( amps[ k ] < solo( i.t ) - 1e-6, `第 ${ k } 圈没有分摊：${ amps[ k ] } vs ${ solo( i.t ) }` ) );
	// 单独一圈：照旧满幅（正常节奏 0.4 s 一下，前一圈 0.42 s 才散完，只在交接那 0.02 s 里分摊一点）
	const { d: d1 } = await makeDirector( 'high' );
	const one = instOf( d1, d1.spawn( 'parry', hit ) );
	d1.advance( 6 );
	assert.ok( Math.abs( one.wave.uniforms.amp.value - solo( one.t ) ) < 1e-9, `单独一圈 ${ one.wave.uniforms.amp.value } vs ${ solo( one.t ) }` );
	// 散完的那圈不再占份额：第一圈散完后，后两圈的份额回升
	d.advance( 9 );
	assert.ok( ! insts[ 0 ].hazeOn || insts[ 0 ].t >= H.life );
	const later = insts.slice( 1 ).map( ( i ) => i.wave.uniforms.amp.value / solo( i.t ) );
	assert.ok( later.every( ( r ) => r > 1 / 3 + 0.05 ), `第一圈散完后份额没回升：${ later }` );

} );
