// D4「护盾受击」的纯函数单测（ART-D4）：出场 outBack、椭球半径、受击环形缓冲 6 槽、波纹波前与包络、椭球点 / 法线 / 方向、
// 命中点抽样、70 片碎片布局（不对称、尺寸各异）、碎片闭式运动、闪光包络、两档格挡参数与档位开关、ink_puff 图集（D4 已不用）；
// ART-D4-FIX：碎片轮廓各不相同（shardShapes）、碎裂从最后一击处往外传（crumbleGate）、贴地冲击环、亮场景系数、碎屑受光的编码；
// ART-D4-FIX3：连击让位（rippleYield）、贴地冲击环提早淡完（groundRingFade）、墨烟代码删掉
//
// 运行：node --test "tests/engine/*.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { decodePng } from '../../code/threejs/png-data.js';
import { VfxRng } from '../../code/threejs/rng.js';
import {
	SHIELD, PARRY, parryGrade, parryLayerOn, outBack, shieldPopScale, shieldRadii, rippleFront, rippleGain, HitRing,
	ellipsoidPoint, ellipsoidNormal, ellipsoidDir, angleBetween, pickHitDir, shardLayout, shardOffset, shardScale,
	flashGain, flashRingFade, flashRingRadius, shieldPhase, shatterSpan, shardShapes, crumbleGate, groundRingRadius, groundRingFade, sceneLit,
	rippleYield, encodeInkLight, decodeInkLight, INK_LIGHT_RANGE
} from '../../code/threejs/recipes/shield-core.js';

const ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..', '..' );
const TEX = join( ROOT, 'demo', 'assets', 'vfx-tex' );
const near = ( a, b, eps = 1e-9 ) => Math.abs( a - b ) <= eps;

test( '参数照设计书 §3.2 D4 行：6 槽、0.3 s outBack、70 片；顿帧 65 / 85 ms、火花 70 / 105；N11 格挡 1.0–1.1 s', () => {

	assert.equal( SHIELD.slots, 6 );
	assert.equal( SHIELD.pop, 0.3 );
	assert.equal( SHIELD.shards.count, 70 );
	assert.equal( PARRY.grades.normal.hitStop, 0.065 );
	assert.equal( PARRY.grades.perfect.hitStop, 0.085 );
	assert.equal( PARRY.grades.normal.sparks, 70 );
	assert.equal( PARRY.grades.perfect.sparks, 105 );
	assert.ok( PARRY.duration >= 1.0 && PARRY.duration <= 1.1 );
	// 精防独有：拖尾丝、暗火花（设计书的「暗烟」）、碎屑、热浪；普通档全是 0。墨烟不做（ART-D4-FIX3 删掉参数与代码）
	const N = PARRY.grades.normal, P = PARRY.grades.perfect;
	assert.deepEqual( [ N.strands, N.inkSparks, N.debris, N.haze ], [ 0, 0, 0, false ] );
	assert.ok( P.strands > 0 && P.inkSparks > 0 && P.debris > 0 && P.haze === true );
	assert.ok( ! ( 'ink' in N ) && ! ( 'ink' in P ), '两档都没有墨烟参数' );
	// 精防更亮、更大、更利（波带更窄）
	assert.ok( P.star.size > N.star.size && P.star.hdr > N.star.hdr && P.ring.size > N.ring.size && P.ring.opacity > N.ring.opacity );
	assert.ok( P.ripple > N.ripple && P.rippleWidth < N.rippleWidth );
	assert.equal( parryGrade( 'perfect' ), 'perfect' );
	assert.equal( parryGrade( 'x' ), 'normal' );
	assert.equal( parryGrade( null ), 'normal' );

} );

test( '档位开关：热浪只 high；拖尾丝、碎屑 med 及以上；暗火花三档都出；档位表里没有墨烟（ART-D4-FIX 砍掉、ART-D4-FIX3 删掉代码）', () => {

	assert.deepEqual( [ 'high', 'med', 'low' ].map( ( t ) => parryLayerOn( 'haze', t ) ), [ true, false, false ] );
	assert.deepEqual( [ 'high', 'med', 'low' ].map( ( t ) => parryLayerOn( 'strands', t ) ), [ true, true, false ] );
	assert.deepEqual( [ 'high', 'med', 'low' ].map( ( t ) => parryLayerOn( 'debris', t ) ), [ true, true, false ] );
	assert.deepEqual( [ 'high', 'med', 'low' ].map( ( t ) => parryLayerOn( 'inkSparks', t ) ), [ true, true, true ] );
	assert.deepEqual( Object.keys( PARRY.tiers ).sort(), [ 'debris', 'haze', 'strands' ] );

} );

test( 'outBack 与出场缩放：0 → 1、中途冲过头约 10%；缩放从 0.85 起、0.3 s 到 1', () => {

	assert.ok( near( outBack( 0 ), 0 ) && near( outBack( 1 ), 1 ) );
	let peak = 0;
	for ( let i = 0; i <= 100; i ++ ) peak = Math.max( peak, outBack( i / 100 ) );
	assert.ok( peak > 1.08 && peak < 1.12, `outBack 峰值 ${peak}` );
	assert.ok( near( shieldPopScale( 0 ), 0.85 ) );
	assert.ok( near( shieldPopScale( 0.3 ), 1 ) && near( shieldPopScale( 2 ), 1 ) );
	assert.ok( shieldPopScale( 0.2 ) > 1 ); // 冲过头

} );

test( '椭球（rollshade 口径）：rx = max(半径 × 1.35, 身高 × 0.42)、ry = 身高 × 0.62；点在面上、法线 / 方向往返', () => {

	const r = shieldRadii( { radius: 0.5, height: 2 } );
	assert.ok( near( r.rx, 0.84 ) && near( r.ry, 1.24 ) );
	assert.ok( near( shieldRadii( { radius: 1, height: 1 } ).rx, 1.35 ) );
	const c = [ 4.3, 1, 0 ];
	const rng = new VfxRng( 5 );
	for ( let i = 0; i < 50; i ++ ) {

		const d = [ rng.next() * 2 - 1, rng.next() * 2 - 1, rng.next() * 2 - 1 ];
		const l = Math.hypot( ...d );
		const u = d.map( ( x ) => x / l );
		const p = ellipsoidPoint( c, r, u );
		const k = ( ( p[ 0 ] - c[ 0 ] ) / r.rx ) ** 2 + ( ( p[ 1 ] - c[ 1 ] ) / r.ry ) ** 2 + ( ( p[ 2 ] - c[ 2 ] ) / r.rx ) ** 2;
		assert.ok( near( k, 1, 1e-9 ), '点在椭球面上' );
		const back = ellipsoidDir( c, r, p );
		assert.ok( angleBetween( back, u ) < 1e-6, '方向往返' );
		const n = ellipsoidNormal( r, u );
		assert.ok( near( Math.hypot( ...n ), 1, 1e-12 ) );
		// 法线垂直于面上的切向（数值微分）
		const e = 1e-5, u2 = [ u[ 0 ] + e * u[ 1 ], u[ 1 ] - e * u[ 0 ], u[ 2 ] ];
		const l2 = Math.hypot( ...u2 );
		const p2 = ellipsoidPoint( c, r, u2.map( ( x ) => x / l2 ) );
		const t = [ p2[ 0 ] - p[ 0 ], p2[ 1 ] - p[ 1 ], p2[ 2 ] - p[ 2 ] ];
		const tl = Math.hypot( ...t );
		if ( tl > 1e-9 ) assert.ok( Math.abs( ( t[ 0 ] * n[ 0 ] + t[ 1 ] * n[ 1 ] + t[ 2 ] * n[ 2 ] ) / tl ) < 1e-3 );

	}

} );

test( '受击环形缓冲：6 击用 6 个不同的槽；在播的波纹不被覆盖（放进最老的槽）；6 个都在播时覆盖最老的', () => {

	const ring = new HitRing();
	assert.equal( ring.live(), 0 );
	const slots = [];
	for ( let i = 0; i < 6; i ++ ) {

		slots.push( ring.add( [ 1, i, 0 ], i % 2 ) );
		ring.step( 0.1 );

	}

	assert.equal( new Set( slots ).size, 6 );
	assert.equal( ring.live(), 6 );
	// 第 7 击：6 个都在播（年龄 0.1 … 0.6），覆盖最老的那个（第 1 击的槽）
	assert.equal( ring.add( [ 0, 1, 0 ] ), slots[ 0 ] );
	// 方向归一、档位记下
	const k = slots[ 3 ] * 3;
	assert.ok( near( Math.hypot( ring.dirs[ k ], ring.dirs[ k + 1 ], ring.dirs[ k + 2 ] ), 1 ) );
	assert.equal( ring.grades[ slots[ 3 ] ], 1 );
	// 0.4 s 一下（D4 示范的节奏）：一轮 6 下各占一个槽，没有一次覆盖在播的波纹
	const r2 = new HitRing();
	const used = [];
	for ( let i = 0; i < 6; i ++ ) {

		const s = r2.add( [ 1, 0, i ] );
		assert.ok( r2.ages.every( ( a, j ) => j === s || a >= SHIELD.ripple.life || a === SHIELD.empty || a > 0 ) );
		used.push( s );
		for ( let j = 0; j < 24; j ++ ) r2.step( 1 / 60 );

	}

	assert.equal( new Set( used ).size, 6 );
	// 空槽年龄是哨兵，step 不会让年龄超过哨兵
	r2.reset();
	r2.step( 100 );
	assert.ok( r2.ages.every( ( a ) => a === SHIELD.empty ) );

} );

test( '波纹：波前先快后慢、单调、不超过 reach；亮度起手 0.02 s 升满、life 秒后为 0', () => {

	let prev = - 1;
	for ( let i = 0; i <= 60; i ++ ) {

		const f = rippleFront( i / 60 );
		assert.ok( f > prev && f < SHIELD.ripple.reach );
		prev = f;

	}

	assert.ok( rippleFront( 0.1 ) - rippleFront( 0 ) > rippleFront( 0.9 ) - rippleFront( 0.8 ) );
	assert.equal( rippleGain( - 0.1 ), 0 );
	assert.equal( rippleGain( SHIELD.ripple.life ), 0 );
	assert.equal( rippleGain( SHIELD.empty ), 0 );
	assert.ok( rippleGain( 0.02 ) > 0.9 );
	assert.ok( rippleGain( 0.5 ) < rippleGain( 0.1 ) );

} );

test( '命中点抽样：同一个种子同一串方向；单位向量；仰角在范围内；方位在攻击者一侧；和前两下至少隔 minSep', () => {

	const opts = { toward: [ - 1, 0.3 ], spread: 0.85, elev: [ - 0.12, 0.62 ], minSep: 0.6 };
	const run = ( seed ) => {

		const rng = new VfxRng( seed ), out = [];
		let recent = [];
		for ( let i = 0; i < 6; i ++ ) {

			const d = pickHitDir( rng, Object.assign( { avoid: recent }, opts ) );
			out.push( d );
			recent = [ d, ...recent ].slice( 0, 2 );

		}

		return out;

	};

	const a = run( 11 ), b = run( 11 ), c = run( 12 );
	assert.deepEqual( a, b );
	assert.notDeepEqual( a, c );
	const base = Math.atan2( 0.3, - 1 );
	a.forEach( ( d, i ) => {

		assert.ok( near( Math.hypot( ...d ), 1, 1e-12 ) );
		const el = Math.asin( d[ 1 ] );
		assert.ok( el >= opts.elev[ 0 ] - 1e-9 && el <= opts.elev[ 1 ] + 1e-9 );
		let daz = Math.atan2( d[ 2 ], d[ 0 ] ) - base;
		daz = Math.atan2( Math.sin( daz ), Math.cos( daz ) );
		assert.ok( Math.abs( daz ) <= opts.spread + 1e-9 );
		for ( const j of [ i - 1, i - 2 ] ) if ( j >= 0 ) assert.ok( angleBetween( d, a[ j ] ) >= opts.minSep - 1e-9, `第 ${i} 下和第 ${j} 下太近` );

	} );

} );

test( '70 片碎片：可重放；尺寸、长宽比、厚度、速度、寿命各不相同；受击那一侧更快更大（不对称）；不会读成一样大小的一把', () => {

	const hit = [ - 1, 0.2, 0 ];
	const l = Math.hypot( ...hit );
	const lastHit = hit.map( ( x ) => x / l );
	const A = shardLayout( new VfxRng( 3 ), 70, { lastHit } );
	const B = shardLayout( new VfxRng( 3 ), 70, { lastHit } );
	assert.equal( A.length, 70 );
	assert.deepEqual( A, B );
	const P = SHIELD.shards;
	const stat = ( xs ) => {

		const m = xs.reduce( ( s, x ) => s + x, 0 ) / xs.length;
		return { m, sd: Math.sqrt( xs.reduce( ( s, x ) => s + ( x - m ) ** 2, 0 ) / xs.length ) };

	};

	for ( const s of A ) {

		assert.ok( s.speed >= P.speed[ 0 ] - 1e-9 && s.speed <= P.speed[ 1 ] + 1e-9 );
		assert.ok( s.life >= P.life[ 0 ] && s.life <= P.life[ 1 ] );
		assert.ok( s.size[ 1 ] <= s.size[ 0 ] + 1e-12 && s.size[ 2 ] < s.size[ 1 ] ); // 长 >= 宽 > 厚：是有厚度的片，不是方块
		assert.ok( s.size[ 2 ] > 0 );
		assert.ok( near( Math.hypot( ...s.axis ), 1, 1e-12 ) && near( Math.hypot( ...s.dir ), 1, 1e-9 ) );

	}

	const size = stat( A.map( ( s ) => s.size[ 0 ] ) ), speed = stat( A.map( ( s ) => s.speed ) ), aspect = stat( A.map( ( s ) => s.size[ 1 ] / s.size[ 0 ] ) );
	assert.ok( size.sd / size.m > 0.2, `尺寸离散 ${size.sd / size.m}` );
	assert.ok( speed.sd / speed.m > 0.15, `速度离散 ${speed.sd / speed.m}` );
	assert.ok( aspect.sd > 0.1, `长宽比离散 ${aspect.sd}` );
	const dot = ( d ) => d[ 0 ] * lastHit[ 0 ] + d[ 1 ] * lastHit[ 1 ] + d[ 2 ] * lastHit[ 2 ];
	const front = A.filter( ( s ) => dot( s.dir ) > 0.3 ), back = A.filter( ( s ) => dot( s.dir ) < - 0.3 );
	assert.ok( front.length > 5 && back.length > 5 );
	assert.ok( stat( front.map( ( s ) => s.speed ) ).m > stat( back.map( ( s ) => s.speed ) ).m * 1.2, '受击那一侧飞得快' );
	assert.ok( stat( front.map( ( s ) => s.size[ 0 ] ) ).m > stat( back.map( ( s ) => s.size[ 0 ] ) ).m, '受击那一侧片更大' );
	// 碎裂从受击处往外传：背面晚出生
	assert.ok( stat( back.map( ( s ) => s.delay ) ).m > stat( front.map( ( s ) => s.delay ) ).m );

} );

test( '碎片闭式运动（线性阻尼 + 重力）和数值积分一致；尺寸包络两头为 0', () => {

	const v0 = [ 2.5, 1.2, - 0.7 ], opt = { gravity: 6, drag: 1.5 };
	const x = [ 0, 0, 0 ], v = v0.slice(), h = 1e-4;
	for ( let t = 0; t < 0.7 - 1e-12; t += h ) {

		for ( let k = 0; k < 3; k ++ ) x[ k ] += v[ k ] * h;
		v[ 0 ] -= opt.drag * v[ 0 ] * h;
		v[ 1 ] -= ( opt.drag * v[ 1 ] + opt.gravity ) * h;
		v[ 2 ] -= opt.drag * v[ 2 ] * h;

	}

	const c = shardOffset( v0, 0.7, opt );
	for ( let k = 0; k < 3; k ++ ) assert.ok( Math.abs( c[ k ] - x[ k ] ) < 2e-3, `分量 ${k}：${c[ k ]} vs ${x[ k ]}` );
	assert.ok( shardOffset( v0, 0, opt ).every( ( x ) => x === 0 ) );
	assert.equal( shardScale( 0 ), 0 );
	assert.equal( shardScale( 1 ), 0 );
	assert.ok( near( shardScale( 0.3 ), 1 ) );
	assert.ok( shardScale( 0.9 ) < 0.3 );

} );

test( '闪光包络（XSXB）：星芒 0 前为 0、12 ms 内升满、指数衰减；闪光圈 1.75 × life 后为 0、半径 outCubic 张开', () => {

	const life = 0.135, hdr = 5.6;
	assert.equal( flashGain( - 0.01, life, hdr ), 0 );
	assert.equal( flashGain( 0, life, hdr ), 0 );
	assert.ok( flashGain( 0.012, life, hdr ) > hdr * 0.7 );
	assert.ok( flashGain( life, life, hdr ) < hdr * 0.1 );
	assert.equal( flashRingFade( - 0.01, life ), 0 );
	assert.ok( flashRingFade( 0.01, life ) > 0.9 );
	assert.equal( flashRingFade( 1.75 * life, life ), 0 );
	assert.equal( flashRingFade( 2 * life, life ), 0 );
	assert.equal( flashRingRadius( 0, life ), 0 );
	assert.ok( near( flashRingRadius( 1.75 * life, life ), 1 ) );
	assert.ok( flashRingRadius( 0.3 * life, life ) > 0.3 );

} );

test( '护盾一轮的状态：出场 → 常驻 → 过载 → 碎裂 → 没了', () => {

	assert.equal( shieldPhase( 0.1 ), 'pop' );
	assert.equal( shieldPhase( 1 ), 'idle' );
	assert.equal( shieldPhase( 3.2, 3.15 ), 'overload' );
	assert.equal( shieldPhase( 3.15 + SHIELD.overload + 0.1, 3.15 ), 'shatter' );
	assert.equal( shieldPhase( 5, 3.15 ), 'gone' );
	// 碎裂那一段要盖住最晚出生的碎片（wave）的整个寿命；一轮 4.4 s 之前碎完
	assert.ok( near( shatterSpan(), SHIELD.shards.life[ 1 ] + SHIELD.shards.wave + 0.06 ) );
	assert.equal( shieldPhase( 3.15 + SHIELD.overload + shatterSpan() - 0.01, 3.15 ), 'shatter' );
	assert.ok( 3.15 + SHIELD.overload + shatterSpan() < 4.4 );

} );

test( '连挡 6 槽分得开：单槽波前收到 1.05 rad 内（6 道波纹各占盾面一块）', () => {

	assert.ok( SHIELD.ripple.reach <= 1.1 );
	assert.ok( rippleFront( 0.3 ) > 0.6 * SHIELD.ripple.reach, '0.3 s 时已经走出大半（不拖沓）' );

} );

test( '连击让位（ART-D4-FIX3）：单击不让；连挡时越新越亮、最新的一道满亮；新的一击在 yieldIn 内慢慢压下老的，不是一帧跳暗', () => {

	const E = SHIELD.empty, Y = SHIELD.ripple.yield;
	// 单击：其余槽是空的（哨兵年龄最老），不算更新的
	assert.equal( rippleYield( [ 0.3, E, E, E, E, E ], 0 ), 1 );
	// ?volley=1 的 1.15 s：6 击依次 0.55 … 1.05 s，年龄 0.6 / 0.5 / … / 0.1
	const ages = [ 0.6, 0.5, 0.4, 0.3, 0.2, 0.1 ];
	const g = ages.map( ( _, i ) => rippleYield( ages, i ) );
	assert.equal( g[ 5 ], 1, '最新的一道不让' );
	for ( let i = 0; i < 5; i ++ ) assert.ok( g[ i ] < g[ i + 1 ], `越老越暗：${ g.join( ' / ' ) }` );
	assert.ok( Math.abs( g[ 4 ] - Y ) < 1e-9 && Math.abs( g[ 0 ] - Math.pow( Y, 5 ) ) < 1e-9 );
	// 0.4 s 一下的正常节奏：第二击刚落下（年龄 0）时第一道还没被压，yieldIn 之后压到 yield 倍
	assert.equal( rippleYield( [ 0.4, 0, E, E, E, E ], 0 ), 1 );
	const mid = rippleYield( [ 0.4 + SHIELD.ripple.yieldIn / 2, SHIELD.ripple.yieldIn / 2, E, E, E, E ], 0 );
	assert.ok( mid < 1 && mid > Y, `过渡中 ${ mid }` );
	assert.ok( Math.abs( rippleYield( [ 0.5, 0.1, E, E, E, E ], 0 ) - Y ) < 1e-9 );
	// 和环形缓冲一起用：顺序无关（按年龄比，不按槽号）
	const ring = new HitRing();
	for ( let k = 0; k < 6; k ++ ) {

		ring.add( [ 1, k, 0 ] );
		ring.step( 0.1 );

	}

	const ys = Array.from( ring.ages, ( _, i ) => rippleYield( ring.ages, i ) );
	assert.equal( Math.max( ...ys ), 1 );
	assert.equal( ys.filter( ( v ) => v === 1 ).length, 1 );

} );

test( '贴地冲击环提早淡完（ART-D4-FIX3）：attack 秒内升起、之后单调减；走到 85% 时已不到 3%（不留暗盘）', () => {

	const R = SHIELD.ring;
	assert.equal( groundRingFade( 0 ), 0 );
	assert.equal( groundRingFade( 1 ), 0 );
	assert.ok( groundRingFade( R.attack / R.life ) > 0.85 );
	let prev = Infinity;
	for ( let i = 2; i <= 20; i ++ ) {

		const v = groundRingFade( i / 20 );
		assert.ok( v <= prev + 1e-12 );
		prev = v;

	}

	assert.ok( groundRingFade( 0.85 ) < 0.03, `${ groundRingFade( 0.85 ) }` );
	assert.ok( R.life <= 0.45 );

} );

test( '碎片轮廓（ART-D4-FIX）：70 片可重放、3–6 个角都有、各不相同；原点在多边形里面（可扇形三角化）、最远角离原点 1、厚度逐角不同', () => {

	const A = shardShapes( 70 ), B = shardShapes( 70 );
	assert.equal( A.length, 70 );
	assert.deepEqual( A, B );
	const ns = new Set( A.map( ( s ) => s.corners.length ) );
	assert.deepEqual( [ ...ns ].sort(), [ 3, 4, 5, 6 ] );
	const sig = new Set();
	let spiky = 0;
	for ( const s of A ) {

		const P = s.corners, n = P.length;
		assert.equal( s.taper.length, n );
		let far = 0, near1 = Infinity, area = 0;
		const angs = P.map( ( c ) => Math.atan2( c[ 1 ], c[ 0 ] ) );
		for ( let i = 0; i < n; i ++ ) {

			const a = P[ i ], b = P[ ( i + 1 ) % n ];
			const r = Math.hypot( a[ 0 ], a[ 1 ] );
			far = Math.max( far, r );
			near1 = Math.min( near1, r );
			const cr = a[ 0 ] * b[ 1 ] - a[ 1 ] * b[ 0 ]; // 原点到相邻两角的三角形：逆时针 = 正面积，且相邻夹角 < π
			assert.ok( cr > 0, '相邻两角绕原点逆时针、夹角 < π' );
			area += cr / 2;
			let gap = angs[ ( i + 1 ) % n ] - angs[ i ];
			if ( gap <= 0 ) gap += Math.PI * 2;
			assert.ok( gap < Math.PI );

		}

		assert.ok( near( far, 1, 1e-12 ) );
		assert.ok( area > 0.12, `面积 ${area}` );
		if ( near1 < 0.55 ) spiky ++; // 有尖角的片：其余角被缩到 0.55 以内
		assert.ok( Math.max( ...s.taper ) - Math.min( ...s.taper ) > 0.01 || n === 3 );
		sig.add( P.map( ( c ) => c.map( ( x ) => x.toFixed( 3 ) ).join( ',' ) ).join( ';' ) );

	}

	assert.equal( sig.size, 70, '70 片轮廓各不相同' );
	assert.ok( spiky > 20, `带尖角 / 长条的片 ${spiky}` );

} );

test( '碎裂从最后一击处沿盾面往外传：受击处先碎、背面最后碎；全部在进度 1 之前碎完；同一圈前后错开', () => {

	assert.ok( crumbleGate( 1, 0.5 ) < crumbleGate( 0, 0.5 ) && crumbleGate( 0, 0.5 ) < crumbleGate( - 1, 0.5 ) );
	assert.ok( crumbleGate( - 1, 1 ) + 0.06 <= 1, '最晚的格子也在 crumble = 1 之前碎完' );
	assert.ok( crumbleGate( 1, 0 ) === 0 );
	assert.ok( crumbleGate( 0.3, 1 ) - crumbleGate( 0.3, 0 ) > 0.15, '同一圈上按格错开（前沿参差）' );

} );

test( '贴地冲击环：前沿从盾脚推到 2.4 倍水平半径、先快后慢；后带慢（速度差）、落在前沿后面', () => {

	const R = SHIELD.ring;
	assert.ok( near( groundRingRadius( 0 ).front, R.from ) && near( groundRingRadius( 1 ).front, R.to ) );
	let prev = - 1;
	for ( let i = 0; i <= 20; i ++ ) {

		const r = groundRingRadius( i / 20 );
		assert.ok( r.front > prev - 1e-12 );
		assert.ok( r.back <= r.front + 1e-12 );
		prev = r.front;

	}

	assert.ok( groundRingRadius( 0.2 ).front - groundRingRadius( 0 ).front > groundRingRadius( 1 ).front - groundRingRadius( 0.8 ).front );
	assert.ok( groundRingRadius( 0.5 ).front - groundRingRadius( 0.5 ).back > 0.2 );

} );

test( '亮场景系数：暗场（lum 0.13）0、正午（0.57）1、没灯 0；单调', () => {

	assert.equal( sceneLit( 0.126 ), 0 );
	assert.equal( sceneLit( 0.573 ), 1 );
	assert.equal( sceneLit( null ), 0 );
	assert.ok( sceneLit( 0.3 ) > 0 && sceneLit( 0.3 ) < 1 && sceneLit( 0.4 ) > sceneLit( 0.3 ) );

} );

test( '碎屑受光的编码（写进粒子颜色、着色器按显示值 → 线性解码）：三种解码方式往返一致、单调、夹在 0..INK_LIGHT_RANGE', () => {

	for ( const mode of [ 'srgb', 'fast', 'linear' ] ) {

		let prev = - 1;
		for ( const l of [ 0.12, 0.3, 0.5, 0.8, 1.1 ] ) {

			const v = encodeInkLight( l, mode );
			assert.ok( v >= 0 && v <= 1 && v > prev );
			assert.ok( Math.abs( decodeInkLight( v, mode ) - l ) < 1e-6, `${mode} ${l}` );
			prev = v;

		}

		assert.ok( Math.abs( decodeInkLight( encodeInkLight( 9, mode ), mode ) - INK_LIGHT_RANGE ) < 1e-6 );

	}

} );

test( '图集 ink_puff（shield.py 代码生成；D4 的墨烟已删，图集清单里还留着）：2 × 2 格每格一团、格边透明（mipmap 不串格）、团与团形状不同', async () => {

	for ( const [ file, size ] of [ [ 'ink_puff_2x2_256.png', 256 ], [ 'ink_puff_2x2_128.png', 128 ] ] ) {

		const png = await decodePng( readFileSync( join( TEX, file ) ) );
		assert.equal( png.width, size );
		assert.equal( png.height, size );
		const cell = size / 2, A = ( x, y ) => png.data[ ( y * size + x ) * 4 + 3 ];
		const masks = [];
		for ( let r = 0; r < 2; r ++ ) for ( let c = 0; c < 2; c ++ ) {

			let cover = 0, edge = 0;
			const m = [];
			for ( let y = 0; y < cell; y ++ ) for ( let x = 0; x < cell; x ++ ) {

				const a = A( c * cell + x, r * cell + y );
				m.push( a > 127 ? 1 : 0 );
				cover += a;
				if ( x < 2 || y < 2 || x >= cell - 2 || y >= cell - 2 ) edge = Math.max( edge, a );

			}

			assert.ok( cover / ( cell * cell * 255 ) > 0.12, `${file} 第 ${r * 2 + c} 格太空` );
			assert.equal( edge, 0, `${file} 第 ${r * 2 + c} 格的格边不透明` );
			masks.push( m );

		}

		// 任意两团的覆盖区不重合（IoU < 0.8）
		for ( let i = 0; i < 4; i ++ ) for ( let j = i + 1; j < 4; j ++ ) {

			let inter = 0, uni = 0;
			for ( let k = 0; k < masks[ i ].length; k ++ ) {

				inter += masks[ i ][ k ] & masks[ j ][ k ];
				uni += masks[ i ][ k ] | masks[ j ][ k ];

			}

			assert.ok( inter / uni < 0.8, `${file} 第 ${i} / ${j} 团太像` );

		}

	}

} );
