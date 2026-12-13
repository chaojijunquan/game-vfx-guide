// D4 第六轮小修（ART-D4-FIX6）里要真建实例才测得到的几条：
//   1. 闪光定格：游戏执行顿帧时（sparks 时钟冻住），星芒、闪光圈、白热芯、圈里的雾和冲击纹的包络停在接触后 PARRY_LOOK.flash.hold 秒，
//      火花喷出那一步起接着播（雾和冲击纹按 flash.puffAfter 倍速散）—— 一次格挡星芒只暗下去一次（原来星芒 +0.07 s 先暗、
//      火花 +0.15 s 又亮一下，近景闪光计数成两次）；热浪定格那一段不出，放开后从真实时间的位置接着扫；
//      不执行顿帧时火花接触后下一步就喷，包络和原来一模一样；顿帧没续上、火花晚 hitStop 秒发的那一击也停到火花喷出；low 档不定格；
//   2. 亮场景（sceneLit）星芒、闪光圈、拖尾丝、热浪按 PARRY_LOOK.lit 减量，暗场不变；
//   3. 顿帧不续上的间隔 stopRest 0.2 → 0.15 s：0.25 s 一下时放行的每一击都给顿帧（原来 85 / 0 / 85 ms 一击有一击没有），
//      连挡 0.1 s 一下仍只冻第一击，0.2 s 一下隔一击给一次。
// 建实例的办法同 d4-fix5.test.mjs（Node 里建真的 VFXDirector + 配方实例，three / three.quarks 走 demo/vendor 锁定的那一份）。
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
const { DISTORTION_MAX } = await imp( 'code/threejs/distortion.js' );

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
	scene.add( new THREE.HemisphereLight( 0xffffff, 0x404040, hemi ) );
	const camera = new THREE.PerspectiveCamera( 40, 16 / 9, 0.1, 100 );
	camera.position.set( 0, 1.6, 6 );
	camera.lookAt( 0, 1, 0 );
	const d = new VFXDirector( FAKE_RENDERER, scene, camera, { tier, seed: 1 } );
	d.register( M03.shieldDef( { id: 'shield' } ) );
	d.register( C07.parryDef( { id: 'parry' } ) );
	return d;

}

/** 像实验室 hitfeel-demo 那样执行顿帧：hit 事件给的 hitStop 取大的，每步开头告诉 Director 冻不冻 sparks 时钟。 */
function executeHitStop( d ) {

	let left = 0;
	d.on( 'hit', ( e ) => { left = Math.max( left, e.hitStop ); } );
	d.onStep( ( h ) => {

		const active = left > 1e-9;
		if ( left > 0 ) left = Math.max( 0, left - h );
		d.setHitStop( active );

	} );

}

const instOf = ( d, h ) => d._all.find( ( i ) => i.handle === h );
const HIT = () => ( { point: new THREE.Vector3( - 0.5, 1.1, 0.3 ), dir: new THREE.Vector3( 1, - 0.1, - 0.2 ), grade: 'perfect' } );
const G = C07.PARRY.grades.perfect;
const L = C07.PARRY_LOOK;
const near = ( a, b, eps = 1e-6 ) => Math.abs( a - b ) <= eps * Math.max( 1, Math.abs( b ) );

/** 逐步记一个实例的星芒亮度、闪光圈不透明度、雾（puff）、热浪幅度、火花喷没喷。 */
function record( d, inst, steps ) {

	const rows = [];
	for ( let k = 0; k < steps; k ++ ) {

		d.advance( 1 );
		rows.push( { t: inst.t, gain: inst.FU.starGain.value, ringA: inst.FU.ringA.value, puff: inst.FU.puff.value, amp: inst.wave.uniforms.amp.value, burst: inst.burst } );

	}

	return rows;

}

// 原来（不定格）的雾、热浪幅度：t 秒时（单独一圈热浪）
const puffAt = ( t, fk ) => Math.min( 1, fk * 1.2 * Math.exp( - t / 0.05 ) / 1.2 );
const hazeAmpAt = ( t, ta, fadeIn = 0.03 ) => DISTORTION_MAX * L.haze.amp * Math.pow( 1 - t / L.haze.life, 1.2 ) * Math.min( 1, ta / fadeIn );

test( '闪光定格（ART-D4-FIX6）：执行顿帧时星芒、闪光圈停在 flash.hold，火花喷出那一步起接着播；星芒只暗下去一次', async () => {

	const d = await makeDirector( 'high', 0.02 );
	executeHitStop( d );
	const inst = instOf( d, d.spawn( 'parry', HIT() ) );
	assert.equal( inst.lit, 0, '暗场 sceneLit = 0' );
	const hold = L.flash.hold;
	assert.ok( hold > 1 / 60 && hold < 2 / 60, `hold ${ hold }：60 Hz 一步多一点（不执行顿帧时包络不变）` );
	const rows = record( d, inst, 40 );
	const kb = rows.findIndex( ( r ) => r.burst );
	// 顿帧 85 ms 按整步走冻 6 步：第 7 步（接触后 0.117 s）火花才喷
	assert.equal( kb, 6, `火花喷出的步：${ kb }` );
	const fk = inst.flash;
	const held = C07.flashGain( hold, G.star.life, G.star.hdr ) * fk;
	assert.ok( held > 0.65 * G.star.hdr * fk, `定格的星芒还有七成亮（hdr ${ G.star.hdr }）：${ held }` );
	for ( const r of rows.slice( 1, kb ) ) {

		assert.ok( near( r.gain, held ), `t=${ r.t.toFixed( 3 ) } 星芒停在 hold：${ r.gain } vs ${ held }` );
		assert.ok( near( r.ringA, C07.flashRingFade( hold, G.ring.life ) * G.ring.opacity * fk ), `t=${ r.t.toFixed( 3 ) } 闪光圈停在 hold` );

	}

	const tb = rows[ kb ].t;
	for ( const r of rows.slice( kb ) ) {

		const te = r.t - ( tb - hold );
		assert.ok( near( r.gain, C07.flashGain( te, G.star.life, G.star.hdr ) * fk ), `t=${ r.t.toFixed( 3 ) } 喷出后接着播（te=${ te.toFixed( 3 ) }）` );

	}

	// 圈里的雾和冲击纹：定格时停在 hold，放开后按 puffAfter 倍速散，追上真实时间为止
	for ( const r of rows.slice( 1, kb ) ) assert.ok( near( r.puff, puffAt( hold, fk ) ), `t=${ r.t.toFixed( 3 ) } 雾停在 hold：${ r.puff }` );
	for ( const r of rows.slice( kb ) ) {

		const tp = Math.min( r.t, hold + ( r.t - tb ) * L.flash.puffAfter );
		assert.ok( near( r.puff, puffAt( tp, fk ) ), `t=${ r.t.toFixed( 3 ) } 雾按 ${ L.flash.puffAfter } 倍速散（tp=${ tp.toFixed( 3 ) }）：${ r.puff }` );

	}

	// 热浪：定格那一段幅度 0（不出），放开那一步起 haze.resume 秒淡入，波前按真实时间；淡入完以后和原来一样
	for ( const r of rows.slice( 1, kb ) ) assert.equal( r.amp, 0, `t=${ r.t.toFixed( 3 ) } 定格时热浪不出` );
	for ( const r of rows.slice( kb ) ) {

		if ( r.t >= L.haze.life ) break;
		assert.ok( near( r.amp, hazeAmpAt( r.t, r.t - tb, L.haze.resume ) ), `t=${ r.t.toFixed( 3 ) } 热浪幅度 ${ r.amp }` );

	}

	assert.ok( rows[ kb + 2 ].amp > 0, '放开后热浪接着扫' );

	// 从第 1 步起星芒亮度一路不升：只暗下去一次，火花喷出时不再亮一下
	for ( let k = 1; k < rows.length; k ++ ) assert.ok( rows[ k ].gain <= rows[ k - 1 ].gain + 1e-9, `第 ${ k + 1 } 步星芒又亮了：${ rows[ k - 1 ].gain } → ${ rows[ k ].gain }` );
	// 火花喷出那一刻星芒还亮着（接上火花）
	assert.ok( rows[ kb ].gain > 0.5 * held, `喷出那一步星芒 ${ rows[ kb ].gain }` );

} );

test( '不执行顿帧时包络和原来一样（ART-D4-FIX6）：火花接触后下一步就喷，星芒、闪光圈按 core 时间走', async () => {

	const d = await makeDirector( 'high', 0.02 );
	const inst = instOf( d, d.spawn( 'parry', HIT() ) );
	const rows = record( d, inst, 20 );
	assert.equal( rows.findIndex( ( r ) => r.burst ), 0, '第 1 步就喷' );
	const fk = inst.flash;
	for ( const r of rows ) {

		assert.ok( near( r.gain, C07.flashGain( r.t, G.star.life, G.star.hdr ) * fk ), `t=${ r.t.toFixed( 3 ) } 星芒 ${ r.gain }` );
		assert.ok( near( r.ringA, C07.flashRingFade( r.t, G.ring.life ) * G.ring.opacity * fk ), `t=${ r.t.toFixed( 3 ) } 闪光圈 ${ r.ringA }` );
		assert.ok( near( r.puff, puffAt( r.t, fk ) ), `t=${ r.t.toFixed( 3 ) } 雾 ${ r.puff }` );
		assert.ok( near( r.amp, hazeAmpAt( r.t, r.t ) ), `t=${ r.t.toFixed( 3 ) } 热浪 ${ r.amp }` );

	}

} );

test( 'low 档不定格（ART-D4-FIX6，flash.holdLow = false）：执行顿帧时星芒、闪光圈照原样按 core 时间走', async () => {

	assert.equal( L.flash.holdLow, false );
	const d = await makeDirector( 'low', 0.02 );
	executeHitStop( d );
	const inst = instOf( d, d.spawn( 'parry', HIT() ) );
	const rows = record( d, inst, 20 );
	assert.equal( rows.findIndex( ( r ) => r.burst ), 6, '顿帧照冻火花' );
	for ( const r of rows ) {

		assert.ok( near( r.gain, C07.flashGain( r.t, G.star.life, G.star.hdr ) * inst.flash ), `t=${ r.t.toFixed( 3 ) } 星芒 ${ r.gain }` );
		assert.ok( near( r.puff, puffAt( r.t, inst.flash ) ), `t=${ r.t.toFixed( 3 ) } 雾 ${ r.puff }` );

	}

} );

test( '顿帧没续上、火花晚 hitStop 秒发的那一击（ART-D4-FIX6）：星芒也停到它自己的火花喷出', async () => {

	const d = await makeDirector( 'high', 0.02 );
	const first = instOf( d, d.spawn( 'parry', HIT() ) );
	const second = instOf( d, d.spawn( 'parry', HIT() ) );
	assert.ok( first.flash > 0 && second.flash > 0 && second.burstAfter > 0, `第 2 击放行、顿帧没续上：burstAfter ${ second.burstAfter }` );
	const rows = record( d, second, 30 );
	const kb = rows.findIndex( ( r ) => r.burst );
	assert.equal( kb, Math.ceil( G.hitStop * 60 - 1e-6 ) - 1, `晚 hitStop 秒喷：第 ${ kb + 1 } 步` );
	const held = C07.flashGain( L.flash.hold, G.star.life, G.star.hdr ) * second.flash;
	for ( const r of rows.slice( 1, kb ) ) assert.ok( near( r.gain, held ), `t=${ r.t.toFixed( 3 ) } 停在 hold：${ r.gain }` );
	for ( let k = 1; k < rows.length; k ++ ) assert.ok( rows[ k ].gain <= rows[ k - 1 ].gain + 1e-9, `第 ${ k + 1 } 步星芒又亮了` );

} );

test( '亮场景减量（ART-D4-FIX6）：星芒、闪光圈、拖尾丝、热浪按 PARRY_LOOK.lit × sceneLit 减；暗场不变', async () => {

	const runs = {};
	for ( const [ key, hemi ] of [ [ 'dark', 0.02 ], [ 'lit', 3 ] ] ) {

		const d = await makeDirector( 'high', hemi );
		const inst = instOf( d, d.spawn( 'parry', HIT() ) );
		let strands = 0;
		const rows = [];
		for ( let k = 0; k < 20; k ++ ) {

			d.advance( 1 );
			strands = Math.max( strands, inst.strands.ps.particleNum );
			rows.push( [ inst.FU.starGain.value, inst.FU.ringA.value, inst.wave.uniforms.amp.value ] );

		}

		runs[ key ] = { lit: inst.lit, want: M03.sceneLit( d.ambientLight( 0.5 ).lum ), strands, rows };

	}

	const { dark, lit } = runs;
	assert.equal( dark.lit, 0 );
	assert.ok( lit.lit > 0.9 && near( lit.lit, lit.want ), `亮场景 sceneLit ${ lit.lit }（${ lit.want }）` );
	const ks = 1 - L.lit.star * lit.lit, kr = 1 - L.lit.ring * lit.lit, kh = 1 - L.lit.haze * lit.lit;
	lit.rows.forEach( ( [ g, a, h ], k ) => {

		assert.ok( near( g, dark.rows[ k ][ 0 ] * ks ), `第 ${ k + 1 } 步星芒 ${ g } vs 暗场 ${ dark.rows[ k ][ 0 ] } × ${ ks }` );
		assert.ok( near( a, dark.rows[ k ][ 1 ] * kr ), `第 ${ k + 1 } 步闪光圈 ${ a } vs 暗场 ${ dark.rows[ k ][ 1 ] } × ${ kr }` );
		assert.ok( near( h, dark.rows[ k ][ 2 ] * kh ), `第 ${ k + 1 } 步热浪 ${ h } vs 暗场 ${ dark.rows[ k ][ 2 ] } × ${ kh }` );

	} );
	const want = Math.round( dark.strands * ( 1 - L.lit.strands * lit.lit ) );
	assert.ok( dark.strands > 0 && Math.abs( lit.strands - want ) <= 1 && lit.strands < dark.strands, `拖尾丝 暗场 ${ dark.strands } → 亮场景 ${ lit.strands }（约 ${ want }）` );

} );

test( '顿帧不续上的间隔（ART-D4-FIX6，stopRest 0.15 s）：0.25 s 一下放行的每一击都给；连挡 0.1 s 只给第一击；0.2 s 压到 50 ms（ART-D4-P2）', async () => {

	assert.equal( L.stopRest, 0.15 );
	const H = +G.hitStop.toFixed( 4 );
	const run = async ( gapSteps ) => {

		const d = await makeDirector( 'high' );
		const ev = [];
		d.on( 'hit', ( e ) => ev.push( +e.hitStop.toFixed( 4 ) ) );
		for ( let k = 0; k < 6; k ++ ) {

			if ( k ) d.advance( gapSteps );
			d.spawn( 'parry', HIT() );

		}

		return ev;

	};

	// 0.25 s 一下：1 秒里第 4、5 击闪光被限流（顿帧本来就是 0），放行的 4 击都给（原来 85 / 0 / 85 ms 交替）
	assert.deepEqual( await run( 15 ), [ H, H, H, 0, 0, H ] );
	// 0.1 s 一下（连挡）：第 2、3 击离第 1 击的顿帧结束不到 0.15 s，不给
	assert.deepEqual( await run( 6 ), [ H, 0, 0, 0, 0, 0 ] );
	// 0.2 s 一下：原来隔一击给一次（H / 0 / H）；ART-D4-P2 起顿帧压进间隔，放行的每一击都给 min(hitStop, 0.2 − stopRest) = 50 ms（d4-p2.test.mjs）
	assert.deepEqual( ( await run( 12 ) ).slice( 0, 3 ), [ H, +( 0.2 - L.stopRest ).toFixed( 4 ), +( 0.2 - L.stopRest ).toFixed( 4 ) ] );
	// 0.4 s 一下（常规节奏）：每击都给
	assert.deepEqual( await run( 24 ), [ H, H, H, H, H, H ] );

} );
