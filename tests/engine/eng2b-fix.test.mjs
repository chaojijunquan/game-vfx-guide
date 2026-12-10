// ENG-2b-FIX 第 2 条：overdraw 抗稀释读数（meters.js overdrawStats 的 layersMulti / hotPct，HUD 一行用 layers）。
// layersMulti = max(覆盖区逐像素 p95, 层数 >= 2 的像素的 p95)；层数 >= 2 的像素少于覆盖区的 1% 或少于 64 个时只用前者。
// ENG-2b-FIX2 起它只作参考读数（判定用第 N 高像素的层数 layers，见 eng2b-fix2.test.mjs），这里的断言从 layers / layersFrom 改名到
// layersMulti / layersMultiFrom，数值不变。
// hotPct[k] = 层数 > k 的像素占整张目标的百分比（参考读数，不进判定）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { overdrawStats, OVERDRAW_CONSTANTS } from '../../code/threejs/meters.js';
import { overdrawHudLine } from '../../demo/engine/hud.js';

/** w×h 层数图，fn(x, y) → 层数。 */
function map( w, h, fn ) {

	const a = new Uint8Array( w * h );
	for ( let y = 0; y < h; y ++ ) for ( let x = 0; x < w; x ++ ) a[ y * w + x ] = fn( x, y );
	return a;

}

// 100×100：中心 10×10 是 13 层，外面一圈 30×30（去掉中心）是 3 层
const core = ( x, y ) => x >= 45 && x < 55 && y >= 45 && y < 55;
const ring = ( x, y ) => x >= 35 && x < 65 && y >= 35 && y < 65;
const base = ( x, y ) => ( core( x, y ) ? 13 : ring( x, y ) ? 3 : 0 );

test( '阈值写成常量：层数 >= 2 的像素至少占覆盖区 1%、至少 64 个才参与', () => {

	assert.equal( OVERDRAW_CONSTANTS.multi_min_frac, 0.01 );
	assert.equal( OVERDRAW_CONSTANTS.multi_min_pixels, 64 );
	assert.deepEqual( OVERDRAW_CONSTANTS.hot_limits, [ 3, 4, 5 ] );

} );

test( '① 已有分布上加一层盖住一半画面的 1 层面片：覆盖区 p95 被稀释，layersMulti 不降', () => {

	const a = overdrawStats( map( 100, 100, base ), 100, 100 );
	const b = overdrawStats( map( 100, 100, ( x, y ) => base( x, y ) + ( x < 50 ? 1 : 0 ) ), 100, 100 );
	assert.equal( a.p95, 13 );
	assert.equal( a.layersMulti, 13 );
	assert.ok( b.p95 < a.p95, `覆盖区 p95 应被稀释：${ b.p95 }` );
	assert.ok( b.layersMulti >= a.layersMulti, `layersMulti 不应下降：${ a.layersMulti } → ${ b.layersMulti }` );
	assert.equal( b.layersMultiFrom, 'multi' );
	assert.equal( b.multiCovered, 900 ); // 加的那一层只把原来就 >= 2 层的地方再加 1，自己那一片是 1 层
	assert.equal( b.p95Multi, 14 );

} );

test( '② 层数 >= 2 的小重叠区低于阈值：退回覆盖区 p95', () => {

	// 49 个像素（< 64）
	const a = overdrawStats( map( 100, 100, ( x, y ) => ( x < 7 && y < 7 ? 9 : 1 ) ), 100, 100 );
	assert.equal( a.multiCovered, 49 );
	assert.equal( a.layersMulti, a.p95 );
	assert.equal( a.layersMulti, 1 );
	assert.equal( a.layersMultiFrom, 'covered' );
	assert.equal( a.p95Multi, 9 ); // 照报，只是不参与
	// 100 个像素（>= 64，但 < 覆盖区 20000 的 1%）
	const b = overdrawStats( map( 200, 100, ( x, y ) => ( x < 10 && y < 10 ? 9 : 1 ) ), 200, 100 );
	assert.equal( b.layersMulti, 1 );
	assert.equal( b.layersMultiFrom, 'covered' );

} );

test( '③ 边界：正好 64 个、正好 1% 时参与；少 1 个退回', () => {

	const at = overdrawStats( map( 80, 80, ( x, y ) => ( x < 8 && y < 8 ? 5 : 1 ) ), 80, 80 ); // 覆盖 6400，>= 2 层 64 个 = 1%
	assert.equal( at.multiCovered, 64 );
	assert.equal( at.layersMulti, 5 );
	assert.equal( at.layersMultiFrom, 'multi' );
	const below = overdrawStats( map( 80, 80, ( x, y ) => ( x < 7 && y < 9 ? 5 : 1 ) ), 80, 80 ); // 63 个
	assert.equal( below.layersMulti, 1 );
	const frac = overdrawStats( map( 100, 65, ( x, y ) => ( x < 8 && y < 8 ? 5 : 1 ) ), 100, 65 ); // 覆盖 6500，64 个 < 65
	assert.equal( frac.layersMulti, 1 );
	// 覆盖区 p95 本来就更高时取它（max）
	const hi = overdrawStats( map( 100, 100, ( x, y ) => ( y < 10 ? 2 : y < 20 ? 6 : 0 ) ), 100, 100 );
	assert.equal( hi.p95, 6 );
	assert.equal( hi.layersMulti, 6 );

} );

test( 'hotPct：层数超过 3 / 4 / 5 层的像素占整张目标的百分比；全空时 layersMulti 与 hotPct 都是 0', () => {

	const s = overdrawStats( map( 100, 100, base ), 100, 100 );
	assert.deepEqual( s.hotPct, { 3: 1, 4: 1, 5: 1 } );
	const t = overdrawStats( map( 100, 100, ( x, y ) => ( core( x, y ) ? 13 : ring( x, y ) ? 4 : 0 ) ), 100, 100 );
	assert.deepEqual( t.hotPct, { 3: 9, 4: 1, 5: 1 } );
	const z = overdrawStats( new Uint8Array( 16 ), 4, 4 );
	assert.equal( z.layersMulti, 0 );
	assert.equal( z.p95Multi, 0 );
	assert.deepEqual( z.hotPct, { 3: 0, 4: 0, 5: 0 } );

} );

test( 'HUD 的 overdraw 一行按 layers 定颜色并显示（覆盖区 p95 被稀释也照样变红）', () => {

	const st = ( p95, layers, max = 20 ) => ( { p95, layers, p95Multi: layers, max, fragmentsPerCovered: 2, coveredPct: 40, saturated: false } );
	const live = ( r, pk ) => ( { live: true, available: true, readings: { total: { rasterized: r } }, peaks: { rasterized: pk } } );
	const l = overdrawHudLine( live( st( 2, 11 ), { p95: 2, layers: 11 } ), 'rasterized' );
	assert.equal( l.level, 'bad' );
	assert.match( l.text, /11 层/ );

} );
