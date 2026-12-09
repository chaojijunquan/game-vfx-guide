// layer-lint.js（P2C-ENG-1 E8，G6 §8.3 第 11 条）：配方层清单的静态检查。只出问题列表，不抛错。
// 阈值照 G6 §2.2（层数 ≥5、起始时刻 ≥3 档）、§2.3 K5（烟尘不得加法）/ K6（落地类要有地面层）、§3.0 第 5 条（HDR > 4 只能瞬时）、第 9 条（暗层）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	LAYER_ROLES, LAYER_BLENDS, LINT_LIMITS, normalizeLayers, lintLayers
} from '../../code/threejs/layer-lint.js';

const GOOD = [
	{ id: 'star', role: 'flash', start: 0, life: 0.16, blend: 'additive', hdr: 3 },
	{ id: 'core', role: 'core', start: 0, life: 0.32, blend: 'additive', hdr: 2.5 },
	{ id: 'sparks', role: 'sparks', start: 0.02, life: 0.6, blend: 'additive', hdr: 2 },
	{ id: 'smoke', role: 'smoke', start: 0.08, life: 1.8, blend: 'premult', hdr: 0.2 },
	{ id: 'ring', role: 'ground', start: 0.02, life: 0.4, blend: 'additive', hdr: 0.4 },
	{ id: 'light', role: 'light', start: 0, life: 0.33, blend: 'none', hdr: 0 }
];

const codes = ( list ) => list.map( ( p ) => p.code ).sort();

test( '常量：八种 role、四种 blend；阈值具名并与 G6 现行写法一致', () => {

	assert.deepEqual( [ ...LAYER_ROLES ], [ 'flash', 'core', 'body', 'sparks', 'smoke', 'ground', 'light', 'distortion' ] );
	assert.deepEqual( [ ...LAYER_BLENDS ], [ 'additive', 'premult', 'normal', 'none' ] );
	assert.equal( LINT_LIMITS.minLayers, 5 );
	assert.equal( LINT_LIMITS.minStartTiers, 3 );
	assert.equal( LINT_LIMITS.hdrTransient, 4 );
	assert.equal( LINT_LIMITS.hdrTransientLife, 0.25 );

} );

test( '合格的命中清单：没有问题', () => {

	assert.deepEqual( lintLayers( GOOD, { grounded: true } ), [] );

} );

test( '层数按 role 去重计；不足 5 层报 TOO_FEW_LAYERS', () => {

	const few = GOOD.slice( 0, 3 ).concat( [ { id: 'core2', role: 'core', start: 0.1, life: 0.2, blend: 'additive', hdr: 1 } ] );
	assert.ok( codes( lintLayers( few, { dark: false } ) ).includes( 'TOO_FEW_LAYERS' ) );

} );

test( '起始时刻不足 3 档报 FEW_START_TIERS（5 ms 内算同一档）', () => {

	const flat = GOOD.map( ( l ) => Object.assign( {}, l, { start: l.start > 0.05 ? 0.004 : 0 } ) );
	assert.ok( codes( lintLayers( flat, { grounded: true } ) ).includes( 'FEW_START_TIERS' ) );

} );

test( '没有暗层报 NO_DARK_LAYER（dark: false 时不查，例如冰、光）', () => {

	const noSmoke = GOOD.filter( ( l ) => l.role !== 'smoke' ).concat( [ { id: 'body', role: 'body', start: 0.1, life: 0.5, blend: 'additive', hdr: 1 } ] );
	assert.ok( codes( lintLayers( noSmoke, { grounded: true } ) ).includes( 'NO_DARK_LAYER' ) );
	assert.ok( ! codes( lintLayers( noSmoke, { grounded: true, dark: false } ) ).includes( 'NO_DARK_LAYER' ) );

} );

test( '落地类没有地面层报 NO_GROUND_LAYER（K6）', () => {

	const air = GOOD.filter( ( l ) => l.role !== 'ground' ).concat( [ { id: 'body', role: 'body', start: 0.1, life: 0.5, blend: 'additive', hdr: 1 } ] );
	assert.ok( codes( lintLayers( air, { grounded: true } ) ).includes( 'NO_GROUND_LAYER' ) );
	assert.ok( ! codes( lintLayers( air, { grounded: false } ) ).includes( 'NO_GROUND_LAYER' ) );

} );

test( '烟尘层用加法混合报 ADDITIVE_SMOKE（K5）', () => {

	const glow = GOOD.map( ( l ) => ( l.role === 'smoke' ? Object.assign( {}, l, { blend: 'additive' } ) : l ) );
	const p = lintLayers( glow, { grounded: true } ).find( ( x ) => x.code === 'ADDITIVE_SMOKE' );
	assert.ok( p );
	assert.equal( p.layer, 'smoke' );

} );

test( 'HDR > 4 的层寿命超过 0.25 s 报 HDR_TOO_LONG（§3.0 第 5 条②）', () => {

	const hot = GOOD.map( ( l ) => ( l.id === 'core' ? Object.assign( {}, l, { hdr: 6, life: 0.4 } ) : l ) );
	const p = lintLayers( hot, { grounded: true } ).find( ( x ) => x.code === 'HDR_TOO_LONG' );
	assert.ok( p );
	assert.equal( p.value, 0.4 );
	assert.equal( p.limit, 0.25 );
	const brief = GOOD.map( ( l ) => ( l.id === 'core' ? Object.assign( {}, l, { hdr: 6, life: 0.2 } ) : l ) );
	assert.ok( ! codes( lintLayers( brief, { grounded: true } ) ).includes( 'HDR_TOO_LONG' ) );

} );

test( '清单本身有毛病（未知 role / blend、缺字段）报 BAD_LAYER，不抛错', () => {

	const bad = GOOD.concat( [ { id: 'x', role: 'glow', start: 0, life: 1, blend: 'add', hdr: 1 }, { role: 'core' } ] );
	const list = lintLayers( bad, { grounded: true } );
	assert.ok( list.filter( ( p ) => p.code === 'BAD_LAYER' ).length >= 2 );
	assert.doesNotThrow( () => lintLayers( null ) );
	assert.ok( codes( lintLayers( null ) ).includes( 'NO_LAYERS' ) );

} );

test( 'normalizeLayers：补默认值并冻结，返回新数组', () => {

	const n = normalizeLayers( [ { id: 'a', role: 'core', start: 0, life: 0.2, blend: 'additive' } ] );
	assert.equal( n[ 0 ].hdr, 1 );
	assert.ok( Object.isFrozen( n[ 0 ] ) );

} );
