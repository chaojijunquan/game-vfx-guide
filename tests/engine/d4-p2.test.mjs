// D4 复审 PASS 后收口 P2（ART-D4-P2）：
//   1. 顿帧压进间隔：放行的那一击离上一个放行的一击不到 hitStop + stopRest 秒时，顿帧不再直接给 0，取 min(hitStop, 间隔 − stopRest)
//      （原来上一次顿帧结束后 stopRest 秒以内再来的一击给 0：0.22 s 一下读 85 / 0 / 85 ms、0.24 s 一下 85 / 85 / 0 ms，一击有一击没有）。
//      间隔 ≤ stopRest（连挡 0.1 s、0.15 s 一下）照旧不给，那一击的火花照旧晚 hitStop 秒发；0.25 s 及以上照旧每击满额。
// 建实例的办法同 d4-fix6.test.mjs。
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

const HIT = ( grade = 'perfect' ) => ( { point: new THREE.Vector3( - 0.5, 1.1, 0.3 ), dir: new THREE.Vector3( 1, - 0.1, - 0.2 ), grade } );
const L = C07.PARRY_LOOK;

/** 按 gapSteps 步一下连着格挡 n 次，记每一击的接触时刻、放行系数和 hit 事件的顿帧建议值。 */
async function rhythm( gapSteps, grade = 'perfect', n = 6 ) {

	const d = await makeDirector( 'high' );
	const ev = [];
	d.on( 'hit', ( e ) => ev.push( e.hitStop ) );
	const rows = [];
	for ( let k = 0; k < n; k ++ ) {

		if ( k ) d.advance( gapSteps );
		const t = d.time;
		const h = d.spawn( 'parry', HIT( grade ) );
		const inst = d._all.find( ( i ) => i.handle === h );
		rows.push( { t, go: inst.flash > 0, burstAfter: inst.burstAfter } );

	}

	rows.forEach( ( r, k ) => { r.stop = ev[ k ]; } );
	return rows;

}

/** 期望值：放行的一击离上一个放行的一击 gap 秒 → min(hitStop, gap − stopRest)，≤ 0 给 0；第一击满额；没放行的给 0。 */
function expected( rows, hitStop ) {

	let last = null;
	return rows.map( ( r ) => {

		if ( ! r.go ) return 0;
		const s = last === null ? hitStop : Math.min( hitStop, r.t - last - L.stopRest );
		last = r.t;
		return s > 1e-9 ? s : 0;

	} );

}

const near = ( a, b ) => Math.abs( a - b ) <= 1e-6;

test( '顿帧压进间隔（ART-D4-P2）：0.22 / 0.24 s 一下放行的每一击都有顿帧，取 min(hitStop, 间隔 − stopRest)，不再一击有一击没有', async () => {

	const H = C07.PARRY.grades.perfect.hitStop;
	for ( const steps of [ 13, 14 ] ) { // 0.2167 / 0.2333 s（实验室 ?vgap=0.22 / 0.24 按整步落下的间隔）

		const rows = await rhythm( steps );
		const want = expected( rows, H );
		rows.forEach( ( r, k ) => assert.ok( near( r.stop, want[ k ] ), `${ steps } 步一下第 ${ k + 1 } 击：顿帧 ${ r.stop } ≠ ${ want[ k ] }` ) );
		const granted = rows.filter( ( r ) => r.go );
		assert.ok( granted.length >= 3, `${ steps } 步一下放行 ${ granted.length } 击` );
		for ( const r of granted ) assert.ok( r.stop > 0, `${ steps } 步一下放行的一击顿帧 ${ r.stop }（不能是 0）` );
		// 紧跟在放行的一击后面的放行几击顿帧一样长（压进间隔的那个值），火花跟着顿帧走（不再晚发）；
		// 被限流的几击后面那一击离上一个放行的一击隔得远，照给满额
		const later = rows.filter( ( r, k ) => k > 0 && r.go && rows[ k - 1 ].go ).map( ( r ) => +r.stop.toFixed( 6 ) );
		assert.ok( later.length >= 2, `${ steps } 步一下连着放行的 ${ later.length } 击` );
		assert.equal( new Set( later ).size, 1, `${ steps } 步一下后几击顿帧不一致：${ later }` );
		assert.ok( later[ 0 ] < H && near( later[ 0 ], Math.min( H, steps / 60 - L.stopRest ) ), `${ steps } 步一下压到 ${ later[ 0 ] }` );
		for ( const r of granted ) assert.equal( r.burstAfter, 0, '有顿帧的那一击火花随顿帧结束发，不再另外晚发' );

	}

} );

test( '普通档 0.22 s 一下（ART-D4-P2）：间隔 − stopRest 已经够 65 ms，放行的每一击满额', async () => {

	const H = C07.PARRY.grades.normal.hitStop;
	const rows = await rhythm( 13, 'normal' );
	for ( const r of rows.filter( ( x ) => x.go ) ) assert.ok( near( r.stop, H ), `顿帧 ${ r.stop }` );

} );

test( '间隔 ≤ stopRest 照旧不给（ART-D4-P2）：连挡 0.1 s、0.15 s 一下只有第一击冻，后面放行的几击火花晚 hitStop 秒发；0.25 / 0.4 s 照旧每击满额', async () => {

	const H = C07.PARRY.grades.perfect.hitStop;
	for ( const steps of [ 6, 9 ] ) {

		const rows = await rhythm( steps );
		assert.ok( near( rows[ 0 ].stop, H ) );
		for ( const r of rows.slice( 1 ) ) {

			assert.equal( r.stop, 0, `${ steps } 步一下：${ rows.map( ( x ) => x.stop ) }` );
			if ( r.go ) assert.ok( near( r.burstAfter, H ), '没给顿帧的放行一击火花照旧晚 hitStop 秒' );

		}

	}

	for ( const steps of [ 15, 24 ] ) {

		const rows = await rhythm( steps );
		for ( const r of rows ) assert.ok( near( r.stop, r.go ? H : 0 ), `${ steps } 步一下：${ rows.map( ( x ) => x.stop ) }` );

	}

} );

test( '时间倒回（重放 / seek）后第一击照旧满额（ART-D4-P2）', async () => {

	const H = C07.PARRY.grades.perfect.hitStop;
	const d = await makeDirector( 'high' );
	const ev = [];
	d.on( 'hit', ( e ) => ev.push( e.hitStop ) );
	d.spawn( 'parry', HIT() );
	d.advance( 13 );
	d.spawn( 'parry', HIT() );
	d.reset( 1 );
	d.advance( 13 );
	d.spawn( 'parry', HIT() );
	assert.ok( near( ev[ 0 ], H ) && ev[ 1 ] > 0 && ev[ 1 ] < H && near( ev[ 2 ], H ), `${ ev }` );

} );
