// D5「落地冲击波」的纯函数单测（ART-D5）：环半径 ∝ t^0.5 与 0.3–0.45 s、环宽由粗到细、P04 冲击波的时间推进与幅度上限、
// 地裂时间曲线与 C09 布局（4–7 条、可复现）、地裂光栅化的通道约定、碎石闭式运动（反弹一次、缩没、大块慢）、落点偏移、
// 尘冠与阴影的包络、三档开关；卡通尘团图集（toon_dust）的尺寸与通道；d5.budget.json 的硬读数（闪光 0、扭曲 <= 0.06）
//
// 运行：node --test "tests/engine/*.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { decodePng } from '../../code/threejs/png-data.js';
import {
	SLAM, SLAM_TIERS, slamTier, ringRadius, ringWidth, ringFade, crownShape, waveState, wavePeakOffset, waveMaxOffset, shadowAt, crackClock,
	crackLayout, rasterizeCracks, rockSeed, rockPose, landingOffset, seededRng
} from '../../code/threejs/recipes/slam-core.js';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..', '..' );
const TEX = join( ROOT, 'demo', 'assets', 'vfx-tex' );
const near = ( a, b, eps = 1e-9 ) => Math.abs( a - b ) <= eps;

test( '参数照任务书：环 0.3–0.45 s；冲击波 0.05 / 3.5 / 0.2；地裂 4–7 条、揭示 0.22 s、淡出 2.8 s', () => {

	assert.ok( SLAM.ring.life >= 0.3 && SLAM.ring.life <= 0.45 );
	assert.equal( SLAM.wave.amplitude, 0.05 );
	assert.equal( SLAM.wave.speed, 3.5 );
	assert.equal( SLAM.wave.waveSize, 0.2 );
	assert.deepEqual( [ ...SLAM.cracks.count ], [ 4, 7 ] );
	assert.equal( SLAM.cracks.reveal, 0.22 );
	assert.equal( SLAM.cracks.fade, 2.8 );
	// 回收时刻 = 揭示 + 停留 + 淡出
	assert.ok( near( SLAM.duration, SLAM.cracks.reveal + SLAM.cracks.hold + SLAM.cracks.fade, 1e-9 ) );

} );

test( '地面环：半径 ∝ t^0.5（快出慢停），寿命末到最大半径；环宽由粗到细；淡出到 0', () => {

	const R = SLAM.ring.radius, L = SLAM.ring.life;
	assert.equal( ringRadius( - 0.1 ), 0 );
	assert.ok( near( ringRadius( L / 4 ), R / 2, 1e-12 ) );
	assert.ok( near( ringRadius( L ), R, 1e-12 ) );
	assert.ok( near( ringRadius( 2 * L ), R, 1e-12 ) );
	// 前一半时间走完七成以上的路
	assert.ok( ringRadius( L / 2 ) / R > 0.7 );
	let prev = Infinity;
	for ( let t = 0; t <= L; t += L / 20 ) {

		const w = ringWidth( t );
		assert.ok( w <= prev + 1e-12 );
		prev = w;

	}

	assert.ok( near( ringWidth( 0 ), SLAM.ring.width0, 1e-9 ) );
	// 由粗到细，但收尾仍有 0.25 m 以上的厚度（ART-D5-FIX P1：0.2 s 后不能收成一圈细线）
	assert.ok( SLAM.ring.width1 >= 0.25 && ringWidth( L ) >= 0.25 && ringWidth( L ) <= SLAM.ring.width0 * 0.5 );
	assert.ok( ringFade( L ) <= 1e-6 && ringFade( 0.05 ) > 0.5 );
	// 变细的同时淡出：环宽收到一半路程以后，透明度也在往下走；落地后 0.2 s 起（审查看到细线的时段）已经淡了一截
	let fPrev = Infinity;
	for ( let t = 0; t < L; t += L / 40 ) {

		const f = ringFade( t );
		assert.ok( f <= fPrev + 1e-12 );
		fPrev = f;

	}

	assert.ok( ringFade( 0.3 ) < 0.6 && ringFade( 0.38 ) < 0.25 );

} );

test( 'P04 冲击波：波带以环前沿为中心（跟着 ringRadius 走）；名义幅度 <= 0.05、跟环一起淡；减动 0.35 倍；和环同寿命', () => {

	const w = waveState( 0.1 );
	assert.ok( near( w.extent, 1.2, 1e-12 ) );
	assert.ok( w.live && near( w.amp, 0.05 * ringFade( 0.1 ), 1e-12 ) );
	// ART-D5-FIX P1：每一刻波带中心都落在环前沿上（原来按 speed · t 线性走，前 0.2 s 落在坑里）
	for ( const t of [ 0.005, 0.02, 0.05, 0.1, 0.2, 0.3, 0.4 ] ) {

		const s = waveState( t );
		assert.ok( near( ( s.radius + s.waveSize / 2 ) * SLAM.wave.norm, ringRadius( t ), 1e-9 ), `t ${ t }` );
		assert.ok( near( s.front * SLAM.wave.norm, ringRadius( t ), 1e-9 ) );

	}
	const max = waveMaxOffset();
	assert.ok( max > 0.045 && max <= 0.06, `max ${ max }` );
	assert.ok( near( waveMaxOffset( 0.35 ), max * 0.35, 1e-9 ) );
	assert.equal( wavePeakOffset( - 0.01 ), 0 );
	assert.equal( waveState( SLAM.ring.life ).live, false );
	assert.equal( wavePeakOffset( SLAM.ring.life ), 0 );
	assert.ok( waveState( 0.4 ).amp < 0.05 * 0.1 ); // 环收尾时已经淡没
	// 前沿出生时（radius < 0）只推开正半边，不是整屏一起抖
	assert.ok( wavePeakOffset( 0.01 ) < max );

} );

test( '地裂时间曲线：0.22 s 揭示完；停留后 2.8 s 淡出，到回收那一刻刚好 1', () => {

	assert.equal( crackClock( 0 ).reveal, 0 );
	assert.ok( near( crackClock( 0.22 ).reveal, 1, 1e-12 ) );
	assert.ok( crackClock( 0.11 ).reveal > 0.8 ); // easeOutCubic：一半时间揭示八成以上
	assert.ok( crackClock( SLAM.cracks.reveal + SLAM.cracks.hold ).fade < 1e-9 );
	assert.equal( crackClock( 0.4 ).fade, 0 );
	assert.ok( near( crackClock( SLAM.duration ).fade, 1, 1e-12 ) );

} );

test( 'C09 地裂布局：4–7 条主裂纹、同种子完全一样、有分叉、根粗梢细、从落点外 0.18 m 起', () => {

	const counts = new Set();
	let branched = 0;
	for ( let s = 1; s <= 60; s ++ ) {

		const L = crackLayout( seededRng( s ) );
		assert.ok( L.count >= 4 && L.count <= 7 );
		counts.add( L.count );
		if ( L.segs.some( ( g ) => g.level > 0 ) ) branched ++;
		assert.ok( L.segs.every( ( g ) => g.level <= SLAM.cracks.depth ) );
		assert.ok( L.segs.every( ( g ) => g.wa > 0 && g.wb > 0 && g.wa <= SLAM.cracks.halfWidth[ 1 ] + 1e-9 ) );
		const roots = L.segs.filter( ( g ) => g.level === 0 && near( g.da, 0.18, 1e-9 ) );
		assert.equal( roots.length, L.count );
		for ( const g of roots ) assert.ok( near( Math.hypot( g.ax, g.az ), 0.18, 1e-9 ) );

	}

	assert.ok( counts.size >= 3 ); // 条数确实在变
	assert.ok( branched > 40 ); // 0.72 的分叉概率
	assert.deepEqual( crackLayout( seededRng( 9 ) ), crackLayout( seededRng( 9 ) ) );
	assert.notDeepEqual( crackLayout( seededRng( 9 ) ), crackLayout( seededRng( 10 ) ) );

} );

test( '地裂光栅化：裂纹中线 R≈0、远处 R=255 A=0；G 是到达路程比；尺寸 128 / 256', () => {

	const L = crackLayout( seededRng( 3 ) );
	for ( const size of [ 128, 256 ] ) {

		const d = rasterizeCracks( L, size );
		assert.equal( d.length, size * size * 4 );
		const E = SLAM.cracks.extent, px = size / ( 2 * E );
		const g = L.segs[ 0 ];
		const mx = ( g.ax + g.bx ) / 2, mz = ( g.az + g.bz ) / 2;
		const k = Math.floor( ( mz + E ) * px ) * size + Math.floor( ( mx + E ) * px );
		assert.ok( d[ k * 4 ] < 90, `R ${ d[ k * 4 ] }` );
		assert.ok( d[ k * 4 + 1 ] < 60 ); // 根部段：到达得早
		assert.equal( d[ 0 ], 255 );
		assert.equal( d[ 3 ], 0 );

	}

} );

test( '碎石：抛出 → 落地反弹一次 → 停住；寿命最后 22% 缩没；大块平均比小块慢', () => {

	const rng = seededRng( 5 );
	const rocks = Array.from( { length: 200 }, ( _, i ) => rockSeed( i, rng ) );
	for ( const r of rocks.slice( 0, 30 ) ) {

		const t1 = 2 * r.vy / SLAM.rocks.gravity;
		const a = rockPose( r, r.delay + t1 * 0.5 ), b = rockPose( r, r.delay + t1 + 1e-6 );
		assert.ok( a.y > b.y );
		const bounceTop = rockPose( r, r.delay + t1 + r.vy * SLAM.rocks.bounce / SLAM.rocks.gravity );
		assert.ok( bounceTop.y < a.y + 1e-9 );
		assert.equal( rockPose( r, r.delay + r.life * 0.5 ).s, 1 );
		assert.ok( rockPose( r, r.delay + r.life * 0.95 ).s < 0.5 );
		assert.equal( rockPose( r, r.delay + r.life + 0.01 ).live, false );
		assert.ok( rockPose( r, r.delay + r.life * 0.9 ).y >= 0 );

	}

	const speed = ( r ) => Math.hypot( r.vx, r.vy, r.vz );
	const big = rocks.filter( ( r ) => r.size > 0.09 ), small = rocks.filter( ( r ) => r.size < 0.065 );
	const mean = ( a ) => a.reduce( ( s, r ) => s + speed( r ), 0 ) / a.length;
	assert.ok( big.length > 5 && small.length > 5 );
	assert.ok( mean( big ) < mean( small ) * 0.9 );

} );

test( '落点偏移（rng_vfx）：半径 <= 0.35 m、方向各异；尘冠先冲起再塌；落地前阴影收拢变浓', () => {

	const rng = seededRng( 11 );
	let maxR = 0, sx = 0, sz = 0;
	for ( let i = 0; i < 500; i ++ ) {

		const [ x, z ] = landingOffset( rng );
		maxR = Math.max( maxR, Math.hypot( x, z ) );
		sx += x;
		sz += z;

	}

	assert.ok( maxR <= 0.35 + 1e-12 && maxR > 0.3 );
	assert.ok( Math.abs( sx / 500 ) < 0.05 && Math.abs( sz / 500 ) < 0.05 );
	const C = SLAM.crown;
	assert.ok( near( crownShape( C.rise ).h, C.height, 1e-9 ) );
	assert.ok( crownShape( C.life * 0.9 ).h < C.height );
	assert.deepEqual( crownShape( C.life ), { h: 0, a: 0 } );
	const s0 = shadowAt( - SLAM.lead ), s1 = shadowAt( - 0.01 );
	assert.ok( s1.r < s0.r && s1.a > s0.a );
	assert.equal( shadowAt( 0 ).a, 0 );

} );

test( '三档：low 不出扬尘、不画尘冠、碎石 6 块、地裂贴图 128；未知档按 high', () => {

	assert.deepEqual( { ...SLAM_TIERS.low }, { rocks: 6, dust: false, crown: false, crackTex: 128 } );
	assert.ok( SLAM_TIERS.med.dust && SLAM_TIERS.med.rocks < SLAM_TIERS.high.rocks );
	assert.equal( SLAM_TIERS.high.rocks, SLAM.rocks.count );
	assert.equal( slamTier( 'ultra' ), SLAM_TIERS.high );

} );

test( '卡通尘团图集 toon_dust：2×2、high / med 256、low 128；格边透明、团心不透明', async () => {

	const manifest = JSON.parse( readFileSync( join( TEX, 'manifest.json' ), 'utf8' ) );
	const e = manifest.textures.toon_dust;
	assert.deepEqual( e.grid, [ 2, 2 ] );
	assert.equal( e.color, 'data' );
	for ( const [ tier, size ] of [ [ 'high', 256 ], [ 'med', 256 ], [ 'low', 128 ] ] ) {

		const img = await decodePng( readFileSync( join( TEX, e.files[ tier ] ) ) );
		assert.equal( img.width, size );
		assert.equal( img.height, size );
		const A = ( x, y ) => img.data[ ( y * size + x ) * 4 + 3 ];
		const c = size / 4;
		assert.equal( A( 0, 0 ), 0 );
		assert.equal( A( size / 2, size / 2 ), 0 );
		for ( const [ x, y ] of [ [ c, c ], [ 3 * c, c ], [ c, 3 * c ], [ 3 * c, 3 * c ] ] ) assert.ok( A( x, y ) > 200, `${ tier } ${ x },${ y }` );

	}

} );

test( 'd5.budget.json：闪光 0、扭曲幅度 <= 0.06、overdraw 留余量（high <= 4、low <= 2）', () => {

	const b = JSON.parse( readFileSync( join( ROOT, 'demo', 'engine', 'demos', 'd5.budget.json' ), 'utf8' ) );
	const m = b._meta.d5;
	for ( const tier of [ 'high', 'med', 'low' ] ) {

		assert.ok( m.distortion_amp[ tier ] <= 0.06 );
		assert.equal( m.readings[ tier ].peakFlashesPerS, 0 );

	}

	// 扭曲幅度是实测（坐标码量法，ART-D5-FIX）：每档中景 / 近景都量过、没有折叠、波峰落在环前沿 0.15 m 以内
	const probe = m.distortion_probe;
	assert.ok( probe && Object.keys( probe ).length === 6 );
	for ( const v of Object.values( probe ) ) {

		assert.equal( v.fold_px, 0 );
		assert.ok( v.det_min > 0.15 && v.peak_screen_h <= 0.06 && v.peak_px >= 1.5 && v.front_abs_max_m <= 0.15 );

	}

	const fx = b.effects.find( ( e ) => e.id === 'D5-slam' );
	assert.deepEqual( fx.flash_times_ms, [] );
	assert.ok( fx.overdraw_layers <= 4 );
	assert.ok( m.overdraw_by_cam.low[ 'D5-slam' ].close <= 2 && m.overdraw_by_cam.low[ 'D5-slam' ].mid <= 2 );
	assert.ok( m.overdraw_by_cam.med[ 'D5-slam' ].close <= 3 && m.overdraw_by_cam.med[ 'D5-slam' ].mid <= 3 );

} );
