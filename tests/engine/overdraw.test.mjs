// overdraw 诊断模式的统计函数（meters.js overdrawStats，只喂数组，不碰 GPU）。
// 口径：source-notes/skill-content-plan.md §3.4「overdraw（诊断模式）」行（covered / (w·h)、fragments / covered、max）
// 与 §5.1 预算表 overdraw 行（预算口径 = 特效覆盖区域内逐像素层数的 p95，不取单像素最大值）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { overdrawStats, OVERDRAW_CONSTANTS } from '../../code/threejs/meters.js';

const map = ( w, h, fn ) => {

	const a = new Uint8Array( w * h );
	for ( let y = 0; y < h; y ++ ) for ( let x = 0; x < w; x ++ ) a[ y * w + x ] = fn( x, y );
	return a;

};

test( 'overdraw 常量：1/4 分辨率（宽高各 1/2）、p95、可见判据与 vfxMask 同口径', () => {

	assert.equal( OVERDRAW_CONSTANTS.scale, 0.5 );
	assert.equal( OVERDRAW_CONSTANTS.percentile, 0.95 );
	assert.equal( OVERDRAW_CONSTANTS.visible_min, 0.02 ); // post.js vfxMrtNode 的 visible：max(a, r, g, b) > 0.02
	assert.equal( OVERDRAW_CONSTANTS.max_layers, 255 ); // 8 位通道，每层 1/255

} );

test( '全空：覆盖 0，平均 / 最大 / p95 都是 0（真读数 0，不是 N/A）', () => {

	const s = overdrawStats( new Uint8Array( 12 ), 4, 3 );
	assert.deepEqual( { covered: s.covered, coveredPct: s.coveredPct, fragments: s.fragments, fragmentsPerCovered: s.fragmentsPerCovered, max: s.max, p95: s.p95, saturated: s.saturated },
		{ covered: 0, coveredPct: 0, fragments: 0, fragmentsPerCovered: 0, max: 0, p95: 0, saturated: false } );
	assert.equal( s.w, 4 );
	assert.equal( s.h, 3 );

} );

test( '单像素：p95 只在覆盖区域里取，不被大片空白拉成 0', () => {

	const s = overdrawStats( map( 10, 10, ( x, y ) => ( x === 3 && y === 7 ? 3 : 0 ) ), 10, 10 );
	assert.equal( s.covered, 1 );
	assert.equal( s.coveredPct, 1 );
	assert.equal( s.fragments, 3 );
	assert.equal( s.fragmentsPerCovered, 3 );
	assert.equal( s.max, 3 );
	assert.equal( s.p95, 3 );

} );

test( '全覆盖：均匀 2 层 → 覆盖 100%、平均 2、p95 2、最大 2', () => {

	const s = overdrawStats( new Uint8Array( 64 ).fill( 2 ), 8, 8 );
	assert.equal( s.covered, 64 );
	assert.equal( s.coveredPct, 100 );
	assert.equal( s.fragmentsPerCovered, 2 );
	assert.equal( s.p95, 2 );
	assert.equal( s.max, 2 );

} );

test( 'p95 取最近秩（第 ceil(0.95·covered) 个），和单像素最大值分开', () => {

	// 100 个覆盖像素：94 个 1 层、6 个 9 层 → 第 95 个是 9
	let k = 0;
	const a = map( 10, 10, () => ( k ++ < 94 ? 1 : 9 ) );
	const s = overdrawStats( a, 10, 10 );
	assert.equal( s.p95, 9 );
	assert.equal( s.max, 9 );
	// 96 个 1 层、4 个 9 层 → 第 95 个是 1；最大值仍是 9（预算口径取 p95，不取最大值）
	k = 0;
	const b = map( 10, 10, () => ( k ++ < 96 ? 1 : 9 ) );
	const t = overdrawStats( b, 10, 10 );
	assert.equal( t.p95, 1 );
	assert.equal( t.max, 9 );
	assert.equal( t.fragments, 96 + 36 );
	assert.ok( Math.abs( t.fragmentsPerCovered - 1.32 ) < 1e-12 );

} );

test( '半覆盖：coveredPct 分母是整张目标，fragments / covered 分母只算覆盖像素', () => {

	const s = overdrawStats( map( 4, 4, ( x ) => ( x < 2 ? 4 : 0 ) ), 4, 4 );
	assert.equal( s.coveredPct, 50 );
	assert.equal( s.fragmentsPerCovered, 4 );

} );

test( 'RGBA 读回（stride 4）：只读 R 通道', () => {

	const px = new Uint8Array( 4 * 4 );
	px[ 0 ] = 5; px[ 1 ] = 99; px[ 2 ] = 99; px[ 3 ] = 99; // 第 0 个像素 R = 5，其余通道不算
	px[ 4 * 2 ] = 1;
	const s = overdrawStats( px, 2, 2, { stride: 4 } );
	assert.equal( s.covered, 2 );
	assert.equal( s.fragments, 6 );
	assert.equal( s.max, 5 );

} );

test( '255 层顶满：标 saturated（8 位通道数不下去）', () => {

	const s = overdrawStats( new Uint8Array( [ 255, 1, 0, 0 ] ), 2, 2 );
	assert.equal( s.saturated, true );
	assert.equal( s.max, 255 );

} );

test( '尺寸不符直接抛错，不静默给出读数', () => {

	assert.throws( () => overdrawStats( new Uint8Array( 5 ), 2, 2 ), /尺寸/ );

} );
