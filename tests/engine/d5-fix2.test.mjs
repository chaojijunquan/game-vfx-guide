// D5 第二轮小修（ART-D5-FIX2）里要真建实例才测得到的：spawn 的 scale ≠ 1 时，P04 屏幕冲击波的波峰仍落在冲击环前沿上。
// 波峰的地面半径 = waveState(t).front × 实例的 waveNorm；环前沿 = ringRadius(t) × scale（M13 update 写进地面 uniform ringR）。
// 原来 waveNorm 没乘 scale，scale 1.5 时波峰停在 ringRadius(t)（比环前沿少一半），波离开环。
// 测试框架同 d4-fix.test.mjs：Node 里建真的 VFXDirector，three / three.quarks 走 demo/vendor 锁定的那一份。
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
const M13 = await imp( 'code/threejs/recipes/M13-ground-slam.js' );

// 本地文件当 fetch（loadAtlasSet 的 fetch 可换，见 atlas.js）
const fileFetch = async ( url ) => {

	const buf = readFileSync( fileURLToPath( url ) );
	return { ok: true, status: 200, json: async () => JSON.parse( buf.toString( 'utf8' ) ), arrayBuffer: async () => buf.buffer.slice( buf.byteOffset, buf.byteOffset + buf.byteLength ) };

};

const TEX_URL = pathToFileURL( join( ROOT, 'demo', 'assets', 'vfx-tex' ) + '/' ).href;
const FAKE_RENDERER = { backend: { isWebGPUBackend: true }, outputColorSpace: THREE.SRGBColorSpace };

test( 'scale = 1.5：冲击波波峰与环前沿的地面距离 < 0.1 m（落地后整段环寿命）', async () => {

	const tier = 'high';
	await loadAtlasSet( TEX_URL, { tier, fetch: fileFetch } );
	const scene = new THREE.Scene();
	scene.add( new THREE.HemisphereLight( 0xffffff, 0x404040, 0.4 ) );
	const camera = new THREE.PerspectiveCamera( 40, 16 / 9, 0.1, 100 );
	camera.position.set( 0, 3, 7 );
	camera.lookAt( 0, 0, 0 );
	const d = new VFXDirector( FAKE_RENDERER, scene, camera, { tier, seed: 1 } );
	d.register( M13.groundSlamDef( { id: 'slam' } ) );
	const S = 1.5;
	const h = d.spawn( 'slam', { position: new THREE.Vector3( 0, 0, 0 ), floorY: 0, scale: S } );
	const inst = d._all.find( ( i ) => i.handle === h );
	assert.ok( inst && inst.scale === S, '实例 scale = 1.5' );
	const step = 1 / 120;
	let checked = 0, worst = 0;
	for ( let k = 0; k < 240 && inst.slot; k ++ ) {

		d.tick( step );
		if ( ! inst.waveLive() ) continue;
		const st = M13.waveState( inst.waveTime );
		if ( ! ( st.amp > 0 ) ) continue;
		const crest = st.front * inst.waveNorm; // 波峰（波带中心）的地面半径，米
		const ring = inst.U.ringR.value; // 环前沿的地面半径，米（已乘 scale）
		assert.ok( Math.abs( ring - M13.ringRadius( Math.max( 0, inst.t ) ) * S ) < 1e-6, '环前沿 = ringRadius × scale' );
		worst = Math.max( worst, Math.abs( crest - ring ) );
		checked ++;

	}

	assert.ok( checked >= 10, `量到的帧数 ${ checked }` );
	assert.ok( worst < 0.1, `波峰离环前沿最远 ${ worst.toFixed( 3 ) } m（应 < 0.1 m）` );

} );
