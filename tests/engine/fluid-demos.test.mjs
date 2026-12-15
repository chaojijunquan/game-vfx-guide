// 流体示范 D9–D13 的占位判定（常驻，任何一步都不删；FLUID-DESIGN §2.2，v1.6 技术复审 T5-B1）：
//   D9–D13 五个条目都在 DEMOS 里；判定只对 id 属于 D9–D13 的条目做（D1 没有 d1.test.mjs，不在判定范围）：
//   带 placeholder === true 的必须 disabled === true、setup() 抛「…车道…」的占位报错；
//   不带 placeholder 的必须 ! disabled 且 tests/engine/<id 小写>.test.mjs 存在。
//   D9 与两条车道整文件替换 dN.js（真实现两个标记都不带）后这条自然转绿。另用两个合成条目自测判定函数。
//
// 运行：node --test "tests/engine/*.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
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

export const FLUID_DEMO_IDS = Object.freeze( [ 'D9', 'D10', 'D11', 'D12', 'D13' ] );

/** 判定一个条目；返回问题列表（空 = 通过）。hasTest(id) 告诉它 tests/engine/<id 小写>.test.mjs 在不在。 */
export function judgeFluidDemo( d, hasTest ) {

	const bad = [];
	if ( d.placeholder === true ) {

		if ( d.disabled !== true ) bad.push( `${d.id}：带 placeholder 却没 disabled` );
		let threw = null;
		try {

			d.setup( { director: null, stage: null } );

		} catch ( e ) {

			threw = e;

		}

		if ( ! threw || ! /车道/.test( String( threw.message ) ) ) bad.push( `${d.id}：占位 setup() 没抛「…车道…」的占位报错` );

	} else {

		if ( d.disabled ) bad.push( `${d.id}：不带 placeholder 却是 disabled` );
		if ( ! hasTest( d.id ) ) bad.push( `${d.id}：不带 placeholder 却没有 tests/engine/${d.id.toLowerCase()}.test.mjs` );

	}

	return bad;

}

const realHasTest = ( id ) => existsSync( join( ROOT, 'tests', 'engine', `${id.toLowerCase()}.test.mjs` ) );

test( '流体示范占位判定：D9–D13 五个条目都在 DEMOS 里，带标记的 disabled 且 setup 抛错，不带的启用且有 dN.test.mjs', async () => {

	const { DEMOS } = await import( pathToFileURL( join( ROOT, 'demo/engine/demos/index.js' ) ).href );
	for ( const id of FLUID_DEMO_IDS ) {

		const d = DEMOS.find( ( x ) => x.id === id );
		assert.ok( d, `${id} 不在 DEMOS 里` );
		assert.deepEqual( judgeFluidDemo( d, realHasTest ), [] );

	}

} );

test( '占位判定函数自测：「带标记却没 disabled」「不带标记却没有测试文件」都判红，合规的两种判绿', () => {

	const thrower = () => {

		throw new Error( 'D99 占位：车道 A 实现' );

	};
	assert.ok( judgeFluidDemo( { id: 'D98', placeholder: true, disabled: false, setup: thrower }, () => true ).length > 0 );
	assert.ok( judgeFluidDemo( { id: 'D99', disabled: false, setup() {} }, () => false ).length > 0 );
	assert.ok( judgeFluidDemo( { id: 'D97', placeholder: true, disabled: true, setup() {} }, () => true ).length > 0, 'setup 不抛也要判红' );
	assert.deepEqual( judgeFluidDemo( { id: 'D96', placeholder: true, disabled: true, setup: thrower }, () => false ), [] );
	assert.deepEqual( judgeFluidDemo( { id: 'D95', disabled: false, setup() {} }, () => true ), [] );

} );
