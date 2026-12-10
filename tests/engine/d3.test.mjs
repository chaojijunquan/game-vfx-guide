// D3「溶解消失」的纯函数单测（ART-D3）：进度曲线、阈值起止、噪声采样器、CPU 溶解键、表面撒点表、带区间二分、BandEmitter 发射形状、发射率
//
// 运行：node --test "tests/engine/*.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { decodePng } from '../../code/threejs/png-data.js';
import {
	DISSOLVE, dissolveProgress, dissolveSpeed, thresholdRange, thresholdAt, noiseSampler, triplanarWeights, dissolveKey, seededRandom,
	surfaceTable, lowerBound, bandRange, bandRate, BandEmitter, bandHeight
} from '../../code/threejs/recipes/dissolve-core.js';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..', '..' );
const TEX = join( ROOT, 'demo', 'assets', 'vfx-tex' );
const near = ( a, b, eps = 1e-9 ) => Math.abs( a - b ) <= eps;

// 一个小向量（quarks 粒子的 position / velocity 只用到 set / multiplyScalar）
class V3 {

	constructor() {

		this.x = this.y = this.z = 0;

	}

	set( x, y, z ) {

		this.x = x;
		this.y = y;
		this.z = z;
		return this;

	}

	multiplyScalar( s ) {

		this.x *= s;
		this.y *= s;
		this.z *= s;
		return this;

	}

}

/** 竖着的圆柱侧面（非索引三角形，法线朝外），高 0..h、半径 r。 */
function cylinder( { h = 1.8, r = 0.2, seg = 16, rings = 12 } = {} ) {

	const pos = [], nrm = [];
	for ( let j = 0; j < rings; j ++ ) {

		for ( let i = 0; i < seg; i ++ ) {

			const a0 = i / seg * Math.PI * 2, a1 = ( i + 1 ) / seg * Math.PI * 2, y0 = j / rings * h, y1 = ( j + 1 ) / rings * h;
			const p = ( a, y ) => [ Math.cos( a ) * r, y, Math.sin( a ) * r ], n = ( a ) => [ Math.cos( a ), 0, Math.sin( a ) ];
			for ( const [ a, y ] of [ [ a0, y0 ], [ a1, y0 ], [ a1, y1 ], [ a0, y0 ], [ a1, y1 ], [ a0, y1 ] ] ) {

				pos.push( ...p( a, y ) );
				nrm.push( ...n( a ) );

			}

		}

	}

	return { position: new Float32Array( pos ), normal: new Float32Array( nrm ) };

}

const noisePng = await decodePng( readFileSync( join( TEX, 'dissolve_noise_256.png' ) ), { flipY: true } );
const sample = noiseSampler( noisePng.data, noisePng.width, noisePng.height );

test( '参数照设计书 §3.2 D3：1.6 s、边缘自发光宽 0.06；key 两项权重和为 1；N9 模板 1.6–3.6 s 装得下主体 + 粒子尾巴', () => {

	assert.equal( DISSOLVE.duration, 1.6 );
	assert.equal( DISSOLVE.edge, 0.06 );
	assert.ok( near( DISSOLVE.height + DISSOLVE.noise, 1 ) );
	assert.ok( DISSOLVE.height > DISSOLVE.noise, '从头往下：高度项占大头' );
	assert.ok( DISSOLVE.duration + DISSOLVE.tail >= 1.6 && DISSOLVE.duration + DISSOLVE.tail <= 3.6 );
	assert.ok( DISSOLVE.samples.low < DISSOLVE.samples.med && DISSOLVE.samples.med < DISSOLVE.samples.high );

} );

test( '进度曲线：0 → 1 单调，起步斜率 = lin（起势慢一点）、中段最快、收尾放慢；斜率函数和数值差分一致，区间外为 0', () => {

	assert.equal( dissolveProgress( 0 ), 0 );
	assert.equal( dissolveProgress( 1 ), 1 );
	assert.equal( dissolveProgress( - 1 ), 0 );
	assert.equal( dissolveProgress( 2 ), 1 );
	let prev = - 1;
	for ( let i = 0; i <= 100; i ++ ) {

		const p = dissolveProgress( i / 100 );
		assert.ok( p >= prev );
		prev = p;

	}

	assert.ok( near( dissolveSpeed( 0 ), DISSOLVE.ease.lin ) && near( dissolveSpeed( 1 ), DISSOLVE.ease.lin ) );
	assert.ok( dissolveSpeed( 0.5 ) > 1.2 && dissolveSpeed( 0.5 ) > dissolveSpeed( 0.2 ) );
	for ( const u of [ 0.1, 0.37, 0.8 ] ) {

		const d = ( dissolveProgress( u + 1e-6 ) - dissolveProgress( u - 1e-6 ) ) / 2e-6;
		assert.ok( near( d, dissolveSpeed( u ), 1e-5 ) );

	}

	assert.equal( dissolveSpeed( - 0.1 ), 0 );
	assert.equal( dissolveSpeed( 1.1 ), 0 );

} );

test( '阈值起止：起点低于 kMin − 边缘带（第一帧前沿还没进表面），终点高于 kMax + 细颗粒（全部吃掉、不留残片）；中间按进度曲线插值', () => {

	const r = thresholdRange( 0.1, 0.95 );
	assert.ok( r[ 0 ] < 0.1 - DISSOLVE.edge - DISSOLVE.detail.amp );
	assert.ok( r[ 1 ] > 0.95 + DISSOLVE.detail.amp );
	assert.equal( thresholdAt( 0, r ), r[ 0 ] );
	assert.equal( thresholdAt( DISSOLVE.duration, r ), r[ 1 ] );
	assert.equal( thresholdAt( 99, r ), r[ 1 ] );
	assert.ok( near( thresholdAt( 0.8, r ), r[ 0 ] + ( r[ 1 ] - r[ 0 ] ) * dissolveProgress( 0.5 ) ) );

} );

test( '噪声采样器：纹素中心取到原字节、四方连续（u / v 平移 1 不变）、双线性在两个纹素之间线性插值；仓里的溶解噪声贴图三个通道都铺满 0..1', () => {

	const w = 4, h = 2, data = new Uint8Array( w * h * 4 );
	for ( let i = 0; i < w * h; i ++ ) data[ i * 4 ] = i * 30;
	const s = noiseSampler( data, w, h );
	assert.ok( near( s( 0.5 / w, 0.5 / h ), 0 ) && near( s( 1.5 / w, 0.5 / h ), 30 / 255 ) && near( s( 0.5 / w, 1.5 / h ), 120 / 255 ) );
	assert.ok( near( s( 1 / w, 0.5 / h ), 15 / 255 ) );
	assert.ok( near( s( 0.3, 0.7 ), s( 1.3, - 0.3 ), 1e-12 ) );
	assert.equal( noisePng.width, 256 );
	for ( let ch = 0; ch < 3; ch ++ ) {

		let lo = 255, hi = 0;
		for ( let i = 0; i < noisePng.width * noisePng.height; i ++ ) {

			lo = Math.min( lo, noisePng.data[ i * 4 + ch ] );
			hi = Math.max( hi, noisePng.data[ i * 4 + ch ] );

		}

		assert.ok( lo <= 5 && hi >= 250, `通道 ${ ch }：${ lo }..${ hi }` );

	}

	// 四方连续：左右两列、上下两行的差和相邻列的差同一量级（没有接缝）
	const at = ( x, y ) => noisePng.data[ ( y * 256 + x ) * 4 ];
	let seam = 0, inner = 0;
	for ( let y = 0; y < 256; y ++ ) {

		seam += Math.abs( at( 0, y ) - at( 255, y ) );
		inner += Math.abs( at( 128, y ) - at( 127, y ) );

	}

	assert.ok( seam < inner * 2 + 256, `接缝 ${ seam } / 内部 ${ inner }` );

} );

test( '三向投影权重：和为 1，正对某个轴时全给那一面；CPU 溶解键落在 0..1，头顶比脚下小（从头往下）', () => {

	const w = triplanarWeights( 0.3, 0.5, 0.8 );
	assert.ok( near( w[ 0 ] + w[ 1 ] + w[ 2 ], 1 ) );
	assert.deepEqual( triplanarWeights( 0, 1, 0 ), [ 0, 1, 0 ] );
	const b = { yMin: 0, yMax: 1.8 };
	let top = 0, bot = 0;
	for ( let i = 0; i < 64; i ++ ) {

		const a = i / 64 * Math.PI * 2, x = Math.cos( a ) * 0.2, z = Math.sin( a ) * 0.2;
		const kt = dissolveKey( x, 1.75, z, Math.cos( a ), 0, Math.sin( a ), b, sample );
		const kb = dissolveKey( x, 0.05, z, Math.cos( a ), 0, Math.sin( a ), b, sample );
		assert.ok( kt >= 0 && kt <= 1 && kb >= 0 && kb <= 1 );
		top += kt;
		bot += kb;

	}

	assert.ok( top / 64 < 0.35 && bot / 64 > 0.65, `头顶 ${ top / 64 } / 脚下 ${ bot / 64 }` );

} );

test( '表面撒点表：点数、按 key 排好、同一 seed 逐字节一致、按面积分配（两块面积 1 : 3 的三角形分到约 1 : 3 的点）', () => {

	const cyl = cylinder();
	const t = surfaceTable( cyl, 800, sample );
	assert.equal( t.count, 800 );
	assert.equal( t.pos.length, 2400 );
	for ( let i = 1; i < t.count; i ++ ) assert.ok( t.key[ i ] >= t.key[ i - 1 ] );
	assert.equal( t.kMin, t.key[ 0 ] );
	assert.equal( t.kMax, t.key[ 799 ] );
	assert.ok( near( t.bounds.yMin, 0, 1e-6 ) && near( t.bounds.yMax, 1.8, 1e-6 ) );
	const t2 = surfaceTable( cyl, 800, sample );
	assert.deepEqual( [ ...t2.key ], [ ...t.key ] );
	assert.deepEqual( [ ...t2.pos ], [ ...t.pos ] );
	// 点都在圆柱面上，法线是单位向量
	for ( let i = 0; i < t.count; i ++ ) {

		const r = Math.hypot( t.pos[ i * 3 ], t.pos[ i * 3 + 2 ] );
		assert.ok( r > 0.19 && r <= 0.2 + 1e-6 );
		assert.ok( near( Math.hypot( t.nrm[ i * 3 ], t.nrm[ i * 3 + 1 ], t.nrm[ i * 3 + 2 ] ), 1, 1e-5 ) );

	}

	// 面积：x < 1 的三角形面积 0.5，x > 1 的面积 1.5（索引几何）
	const quad = { position: new Float32Array( [ 0, 0, 0, 1, 0, 0, 1, 1, 0, 1, 0, 0, 4, 0, 0, 4, 1, 0 ] ), normal: new Float32Array( 18 ).fill( 0 ).map( ( _, i ) => ( i % 3 === 2 ? 1 : 0 ) ), index: [ 0, 1, 2, 3, 4, 5 ] };
	const q = surfaceTable( quad, 400, sample );
	let left = 0;
	for ( let i = 0; i < q.count; i ++ ) if ( q.pos[ i * 3 ] < 1 ) left ++;
	assert.ok( Math.abs( left - 100 ) <= 2, `左边 ${ left } 个，应约 100` );
	assert.notEqual( seededRandom( 1 )(), seededRandom( 2 )() );

} );

test( 'lowerBound / bandRange：二分找第一个 >= x；带区间 [thr + lo, thr + hi) 正好框住 key 落在里面的点；bandHeight 是带里点的平均高度', () => {

	const a = new Float32Array( [ 0.1, 0.2, 0.2, 0.5, 0.9 ] );
	assert.equal( lowerBound( a, 0 ), 0 );
	assert.equal( lowerBound( a, 0.2 ), 1 );
	assert.equal( lowerBound( a, 0.21 ), 3 );
	assert.equal( lowerBound( a, 2 ), 5 );
	const t = surfaceTable( cylinder(), 600, sample );
	const thr = 0.5, [ i0, i1 ] = bandRange( t, thr, - 0.006, 0.042 );
	for ( let i = 0; i < t.count; i ++ ) {

		const inside = t.key[ i ] >= thr - 0.006 && t.key[ i ] < thr + 0.042;
		assert.equal( inside, i >= i0 && i < i1 );

	}

	assert.ok( i1 > i0 );
	const y = bandHeight( t, i0, i1 );
	assert.ok( y > 0.2 && y < 1.6 );
	assert.equal( bandHeight( t, 5, 5 ), null );

} );

test( 'bandRate：带空时 0，按带里点数的占比 / ref 乘前沿速度，夹到 cap', () => {

	assert.equal( bandRate( 0, 1000, 0.5 ), 0 );
	assert.equal( bandRate( 10, 0, 0.5 ), 0 );
	assert.ok( near( bandRate( 70, 1000, 0, { ref: 0.07 } ), DISSOLVE.ease.lin ) );
	assert.ok( near( bandRate( 1000, 1000, 0.5, { ref: 0.07, cap: 1.6 } ), 1.6 * dissolveSpeed( 0.5 ) ) );
	assert.equal( bandRate( 50, 1000, 1.2 ), 0, '溶解完（u > 1）不再发' );

} );

test( 'BandEmitter：只从当前带里挑点，位置 = 表面点 + 法线 × out，速度 = 法线 × push + 上 × lift + 水平随机，乘 startSpeed；带空时退回全表；clone 带着带区间', () => {

	const t = surfaceTable( cylinder(), 500, sample );
	const e = new BandEmitter( t, { push: [ 0.1, 0.1 ], lift: [ 0.5, 0.5 ], spread: 0, out: 0.01 } );
	assert.equal( e.type, 'dissolve-band' );
	e.setBand( 100, 120 );
	const rnd = seededRandom( 3 ), saved = Math.random;
	Math.random = rnd;
	try {

		for ( let k = 0; k < 50; k ++ ) {

			const p = { position: new V3(), velocity: new V3(), startSpeed: 2 };
			e.initialize( p );
			// 找回是哪个点：位置减掉法线 × out 后和表里某个 100..119 的点重合
			let hit = - 1;
			for ( let i = 100; i < 120; i ++ ) {

				const j = i * 3;
				if ( near( p.position.x, t.pos[ j ] + t.nrm[ j ] * 0.01, 1e-6 ) && near( p.position.y, t.pos[ j + 1 ] + t.nrm[ j + 1 ] * 0.01, 1e-6 ) && near( p.position.z, t.pos[ j + 2 ] + t.nrm[ j + 2 ] * 0.01, 1e-6 ) ) hit = i;

			}

			assert.ok( hit >= 100, '出生点不在带里' );
			const j = hit * 3;
			assert.ok( near( p.velocity.x, t.nrm[ j ] * 0.1 * 2, 1e-6 ) && near( p.velocity.y, ( t.nrm[ j + 1 ] * 0.1 + 0.5 ) * 2, 1e-6 ) );

		}

		e.setBand( 7, 3 ); // 反着给：当成空带
		assert.equal( e.i1, 7 );
		const p = { position: new V3(), velocity: new V3(), startSpeed: 1 };
		e.initialize( p );
		assert.ok( Math.hypot( p.position.x, p.position.z ) > 0.19 );
		const empty = new BandEmitter( null );
		const q = { position: new V3(), velocity: new V3(), startSpeed: 1 };
		empty.initialize( q );
		assert.deepEqual( [ q.position.x, q.position.y, q.position.z ], [ 0, 0, 0 ] );

	} finally {

		Math.random = saved;

	}

	e.setBand( 10, 20 );
	const c = e.clone();
	assert.deepEqual( [ c.i0, c.i1, c.table ], [ 10, 20, t ] );
	assert.deepEqual( e.toJSON(), { type: 'dissolve-band' } );

} );
