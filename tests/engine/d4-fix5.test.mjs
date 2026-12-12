// D4 第五轮小修（ART-D4-FIX5）里要真建实例才测得到的几条：
//   1. 闪光被 Director 限流掉的那一击（1 秒里第 4 击起）：火花、电弧碎光、拖尾丝（亮层）的颗数乘放行系数 = 0，暗火花、碎屑（暗层）照出；
//      hit 事件照发，震屏、顿帧建议值给 0（连挡时 trauma 叠到 0.7）；放行的那几击火花不变；
//      顿帧不续上：上一次顿帧结束后 stopRest 秒以内再来的一击顿帧给 0（连挡时一串顿帧把前几击的火花冻到最后一起喷），它的火花按顿帧时长晚发；
//   2. 实验室 D4 示范的 ?vgap= 间隔参数：没给 / 不是正数 = 0（不改原行为），夹到 [0.05, 0.5]。
// 建实例的办法同 d4-fix.test.mjs（Node 里建真的 VFXDirector + 配方实例，three / three.quarks 走 demo/vendor 锁定的那一份）。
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

test( '被限流的那一击（ART-D4-FIX5）：同一步 4 次精防，第 4 次火花 / 电弧碎光 / 拖尾丝 0 颗、暗火花和碎屑照出，hit 事件的震屏与顿帧建议值为 0', async () => {

	const { d } = await makeDirector( 'high' );
	const events = [];
	d.on( 'hit', ( e ) => events.push( { shake: e.shake, hitStop: e.hitStop, role: e.role } ) );
	const hit = { point: new THREE.Vector3( - 0.5, 1.1, 0.3 ), dir: new THREE.Vector3( 1, - 0.1, - 0.2 ), grade: 'perfect' };
	const insts = [];
	for ( let k = 0; k < 4; k ++ ) insts.push( instOf( d, d.spawn( 'parry', hit ) ) );
	// 不执行顿帧：火花时钟接触后下一步就走；后两击落在第 1 击的顿帧里（顿帧不续上），火花按顿帧时长晚发。逐步记每个系统的颗数峰值
	const G = C07.PARRY.grades.perfect;
	const n = ( e ) => ( e ? e.ps.particleNum : - 1 );
	const got = insts.map( ( i ) => ( { flash: i.flash > 0, sparks: 0, arcs: 0, strands: 0, ink: 0, debris: 0 } ) );
	const at2 = [];
	for ( let k = 0; k < 10; k ++ ) {

		d.advance( 1 );
		insts.forEach( ( i, j ) => {

			const g = got[ j ];
			g.sparks = Math.max( g.sparks, n( i.sparks ) );
			g.arcs = Math.max( g.arcs, n( i.arcs ) );
			g.strands = Math.max( g.strands, n( i.strands ) );
			g.ink = Math.max( g.ink, n( i.inkSparks ) );
			g.debris = Math.max( g.debris, n( i.debris ) );

		} );
		if ( k === 1 ) insts.forEach( ( i ) => at2.push( n( i.sparks ) ) );

	}

	// 两步（0.033 s）时：第 1 击已经喷了，后两击还没（晚 hitStop 秒）
	assert.ok( at2[ 0 ] > 0 && at2[ 1 ] === 0 && at2[ 2 ] === 0, `两步时的火花：${ at2 }` );
	assert.deepEqual( got.map( ( g ) => g.flash ), [ true, true, true, false ] );
	for ( const g of got.slice( 0, 3 ) ) {

		assert.ok( Math.abs( g.sparks - G.sparks ) <= 1, `放行的那几击火花照旧 ${ G.sparks }：${ g.sparks }` );
		assert.ok( g.arcs > 0 && g.strands > 0, `放行的那几击电弧碎光、拖尾丝照出：${ JSON.stringify( g ) }` );

	}

	const z = got[ 3 ];
	assert.equal( z.sparks, 0, '被限流的那一击不喷火花' );
	assert.equal( z.arcs, 0, '不出电弧碎光' );
	assert.equal( z.strands, 0, '不出拖尾丝' );
	assert.ok( z.ink > 0 && z.debris > 0, `暗层照出：${ JSON.stringify( z ) }` );
	assert.equal( events.length, 4, 'hit 事件照发' );
	// 放行的 3 击震屏照给；顿帧只给第 1 击（后两击落在它的顿帧里，不续上，见下一条）
	assert.deepEqual( events.slice( 0, 3 ).map( ( e ) => [ e.shake, e.hitStop ] ), [ [ G.shake, G.hitStop ], [ G.shake, 0 ], [ G.shake, 0 ] ] );
	assert.deepEqual( [ events[ 3 ].shake, events[ 3 ].hitStop ], [ 0, 0 ], '被限流的那一击不加震屏、不加顿帧' );
	assert.equal( events[ 3 ].role, 'perfect' );

} );

test( '顿帧不续上（ART-D4-FIX5）：上一次顿帧结束后 stopRest 秒以内再来的一击顿帧给 0；常规节奏 0.4 s 一下每击都给；时间倒回（重放）后照给', async () => {

	const { d } = await makeDirector( 'high' );
	const stops = [];
	d.on( 'hit', ( e ) => stops.push( +e.hitStop.toFixed( 4 ) ) );
	const hit = { point: new THREE.Vector3( - 0.5, 1.1, 0.3 ), dir: new THREE.Vector3( 1, - 0.1, - 0.2 ), grade: 'perfect' };
	const G = C07.PARRY.grades.perfect, rest = C07.PARRY_LOOK.stopRest;
	assert.ok( rest >= 0.15 && rest + G.hitStop < 0.4, `stopRest ${ rest }：连挡 0.1 s 一下不续上、常规节奏 0.4 s 一下照给` );
	// 常规节奏：0.4 s 一下（24 步）
	d.spawn( 'parry', hit );
	d.advance( 24 );
	d.spawn( 'parry', hit );
	assert.deepEqual( stops, [ G.hitStop, G.hitStop ] );
	// 0.1 s 之后再一下：落在上一次顿帧结束后的 stopRest 以内，给 0；再过 0.6 s 照给（隔 0.4 s 的话是 1 秒里第 4 击，闪光被限流、顿帧本来就是 0）
	d.advance( 6 );
	d.spawn( 'parry', hit );
	d.advance( 36 );
	d.spawn( 'parry', hit );
	assert.deepEqual( stops.slice( 2 ), [ 0, G.hitStop ] );
	// 时间倒回（重放）：上一次的记录作废
	d.reset( 1 );
	d.spawn( 'parry', hit );
	assert.equal( stops[ stops.length - 1 ], G.hitStop );
	// Director reset 后在同一时刻再来一下（实验室 seek 回去重放同一段）：照给，和第一次一样（确定性）
	d.reset( 1 );
	d.spawn( 'parry', hit );
	assert.equal( stops[ stops.length - 1 ], G.hitStop, 'reset 后同一时刻的第一击照给顿帧' );

} );

test( '减闪模式下（放行系数 0.15）火花跟着降到 0.15 成，震屏、顿帧照给（ART-D4-FIX5）', async () => {

	const { d } = await makeDirector( 'high' );
	d.setSafety( { reducedFlash: true } );
	const events = [];
	d.on( 'hit', ( e ) => events.push( [ e.shake, e.hitStop ] ) );
	const inst = instOf( d, d.spawn( 'parry', { point: new THREE.Vector3( - 0.5, 1.1, 0.3 ), dir: new THREE.Vector3( 1, - 0.1, - 0.2 ), grade: 'perfect' } ) );
	d.advance( 2 );
	const G = C07.PARRY.grades.perfect;
	assert.ok( inst.flash > 0 && inst.flash <= 0.15 + 1e-9, `减闪放行 ${ inst.flash }` );
	assert.ok( Math.abs( inst.sparks.ps.particleNum - Math.round( G.sparks * inst.flash ) ) <= 1, `火花 ${ inst.sparks.ps.particleNum }` );
	assert.deepEqual( events, [ [ G.shake, G.hitStop ] ] );

} );

test( '?vgap= 间隔参数（ART-D4-FIX5）：没给 / 空 / 不是正数 = 0（不改原行为）；夹到 [0.05, 0.5]', async () => {

	const { d4Gap, D4 } = await imp( 'demo/engine/demos/d4.js' );
	for ( const v of [ null, undefined, '', 'abc', '0', '-0.2', 'NaN', 'Infinity' ] ) assert.equal( d4Gap( v ), 0, String( v ) );
	assert.equal( d4Gap( '0.15' ), 0.15 );
	assert.equal( d4Gap( '0.2' ), 0.2 );
	assert.equal( d4Gap( '0.01' ), 0.05 );
	assert.equal( d4Gap( '2' ), 0.5 );
	// 第 6 下落在收场之前
	assert.ok( 0.55 + 5 * d4Gap( '9' ) < 3.15 );
	assert.equal( D4.id, 'D4' );

} );
