// 实验室示范按钮的查询串：只保留通用开关，丢掉上一则示范的专属参数。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SWITCH_URL = new URL( '../../demo/engine/demo-switch.js', import.meta.url );
const LAB_PATH = fileURLToPath( new URL( '../../demo/engine/lab.js', import.meta.url ) );

async function buildDemoSwitchSearch( currentSearch, fxId ) {

	const mod = await import( SWITCH_URL );
	return mod.buildDemoSwitchSearch( currentSearch, fxId );

}

test( '空查询切到 D9，小写 d11 规范成 fx=D11', async () => {

	assert.equal( await buildDemoSwitchSearch( '', 'D9' ), '?fx=D9' );
	assert.equal( await buildDemoSwitchSearch( '?', 'd11' ), '?fx=D11' );
	assert.equal( await buildDemoSwitchSearch( null, ' D9 ' ), '?fx=D9' );
	assert.equal( await buildDemoSwitchSearch( undefined, 'd11' ), '?fx=D11' );
	const params = new URLSearchParams( ( await buildDemoSwitchSearch( '', 'd9' ) ).slice( 1 ) );
	assert.equal( params.get( 'fx' ), 'D9' );

} );

test( '保留通用白名单并替换旧 fx，空值不留', async () => {

	const current = 'hud=0&meter=off&bg=noon&hitfeel=off&reduced=flash&backend=webgl&tier=low&forceWebGL=1&fx=D1';
	assert.equal(
		await buildDemoSwitchSearch( current, 'D9' ),
		'?fx=D9&forceWebGL=1&backend=webgl&tier=low&reduced=flash&hitfeel=off&bg=noon&meter=off&hud=0'
	);
	assert.equal(
		await buildDemoSwitchSearch( '?fx=D3&backend=webgl&hud=&meter=off', 'D2' ),
		'?fx=D2&backend=webgl&meter=off'
	);

} );

test( '丢掉示范专属与截帧参数', async () => {

	const current = '?fx=D8&t=1.25&cam=close&melee=1&crowd=3&once=1&evidence=1&paused=1'
		+ '&demo=caps&grade=perfect&volley=1&d11=compare&d12=1&d13=1&view=sim'
		+ '&layers=flame&handoff=0&gap=0.3&fluidperf=1&seed=7&forceWebGL=1&tier=low';
	const out = await buildDemoSwitchSearch( current, 'D9' );
	assert.equal( out, '?fx=D9&forceWebGL=1&tier=low' );
	const keys = new Set( new URLSearchParams( out.slice( 1 ) ).keys() );
	for ( const dropped of [
		't', 'cam', 'melee', 'crowd', 'once', 'evidence', 'paused', 'demo', 'grade', 'volley',
		'd11', 'd12', 'd13', 'view', 'layers', 'handoff', 'gap', 'fluidperf', 'seed'
	] ) {

		assert.equal( keys.has( dropped ), false, dropped );

	}

} );

test( 'lab.js 在示范按钮上用 buildDemoSwitchSearch 切换', () => {

	const source = readFileSync( LAB_PATH, 'utf8' );
	assert.match( source, /import\s*\{\s*buildDemoSwitchSearch\s*\}\s*from\s*'\.\/demo-switch\.js'/ );
	const start = source.indexOf( "const demoBox = $( 'demos' );" );
	const end = source.indexOf( 'const tierButtons', start );
	assert.ok( start >= 0 && end > start, '找不到 #demos 按钮循环' );
	const loop = source.slice( start, end );
	assert.match( loop, /addEventListener\(\s*'click'/ );
	assert.match( loop, /buildDemoSwitchSearch\(\s*location\.search\s*,\s*d\.id\s*\)/ );
	assert.match( loop, /dataset\.demo\s*=\s*d\.id/ );

} );
