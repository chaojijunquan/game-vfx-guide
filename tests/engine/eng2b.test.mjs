// P2C-ENG-2b：Director 行为补齐 + ENG-1 遗留（纯逻辑部分）。
//   1 压暗读值函数只能由领到签发钥匙的一方（Director）签发 · 3 帧键（宿主帧号优先、时间线停住时不卡死、没有帧键时的回退）
//   4 画布标记只覆盖主画布那一次 render · 5 按距离发射累积小数路程 · 8 拉伸面片参数换算 · 9 场景环境光估计（按场景缓存、灯变就失效）
//   14 可见性沿父级一路看到实例组
import test from 'node:test';
import assert from 'node:assert/strict';
import {
	DimRamp, isDimReader, claimDimIssuer, FrameGate, DIM_STALE_FRAME_MS, markCanvasRender, canvasMarked, isCanvasTarget,
	distanceSpawnPlan, sceneAmbient, AmbientEstimate, AMBIENT_TTL_STEPS, visibleUpTo
} from '../../code/threejs/director-core.js';
import { streakSettings, STREAK_DEFAULT_SECONDS } from '../../code/threejs/streak.js';

// ---- 1 ----
test( '1 DimRamp：自己 new 的不能签发读值函数；签发要 claimDimIssuer 领到的钥匙，钥匙只能领一次', () => {

	const mine = new DimRamp();
	assert.throws( () => mine.issueReader(), /Director/ );
	assert.throws( () => mine.issueReader( () => 0 ), /Director/ );
	assert.throws( () => mine.issueReader( Symbol( 'fake' ) ), /Director/ );
	const key = claimDimIssuer();
	assert.throws( () => claimDimIssuer(), /只能领一次/ );
	let n = 0;
	const fn = mine.issueReader( key, () => n ++ );
	assert.equal( isDimReader( fn ), true );
	assert.equal( fn(), 0 );
	assert.equal( n, 1 );
	// snap 照样可用（Director 自己的取证归零靠它），但没有读值函数的 DimRamp 改了也到不了管线
	const other = new DimRamp();
	other.snap( 0.35 );
	assert.throws( () => other.issueReader(), /Director/ );

} );

// ---- 3 ----
test( '3 FrameGate：宿主帧号优先；同号同帧只推进一次，换号就推进', () => {

	const g = new FrameGate();
	assert.equal( g.enter( 7, 'host', 0 ), true );
	assert.equal( g.enter( 7, 'host', 5 ), false );
	assert.equal( g.enter( 7, 'host', 500 ), false ); // 宿主帧号不过期：宿主说是同一帧就是同一帧
	assert.equal( g.enter( 8, 'host', 501 ), true );
	assert.equal( g.enter( 8, 'timeline', 502 ), true ); // 来源换了算新帧
	g.reset();
	assert.equal( g.enter( 8, 'timeline', 503 ), true );

} );

test( '3 FrameGate：时间线停住（后台标签页、宿主用定时器继续渲）超过 DIM_STALE_FRAME_MS 视为新帧；没有帧键时每次都推进', () => {

	const g = new FrameGate();
	assert.equal( DIM_STALE_FRAME_MS, 100 );
	assert.equal( g.enter( 1000, 'timeline', 0 ), true );
	assert.equal( g.enter( 1000, 'timeline', 40 ), false );
	assert.equal( g.enter( 1000, 'timeline', 99 ), false );
	assert.equal( g.enter( 1000, 'timeline', 140 ), true ); // 距上次推进 140 ms，时间线还是同一个值：按停住处理
	assert.equal( g.enter( 1000, 'timeline', 200 ), false );
	assert.equal( g.enter( 1000, 'timeline', 240 ), true );
	assert.equal( g.enter( null, 'timeline', 241 ), true ); // Worker 里没有时间线：不去重
	assert.equal( g.enter( null, 'timeline', 241 ), true );
	assert.equal( g.enter( undefined, 'host', 242 ), true );

} );

// ---- 4 ----
function fakeRenderer() {

	const r = { rt: null, seen: [] };
	r.getRenderTarget = () => r.rt;
	r.setRenderTarget = ( t ) => {

		r.rt = t;

	};

	r.render = function ( scene, camera ) {

		r.seen.push( [ scene.name, canvasMarked( r ), isCanvasTarget( r, r.rt ) ] );
		if ( scene.nested ) {

			const prev = r.rt;
			r.setRenderTarget( scene.nested.rt );
			r.render( scene.nested, camera );
			r.setRenderTarget( prev );
			r.seen.push( [ scene.name + ':after', canvasMarked( r ) ] );

		}

	};

	return r;

}

test( '4 markCanvasRender：只标回调里画到画布的那一次 render；先画离屏、嵌套画离屏都不算画布', () => {

	const r = fakeRenderer();
	const rt = { isRenderTarget: true };
	const own = r.render;
	markCanvasRender( r, () => {

		assert.equal( canvasMarked( r ), false ); // 还没开始画
		r.setRenderTarget( rt );
		r.render( { name: 'side' }, null ); // 同相机先画同尺寸副视图
		r.setRenderTarget( null );
		r.render( { name: 'main', nested: { name: 'reflect', rt } }, null ); // 主画布里嵌套画一张离屏

	} );
	assert.deepEqual( r.seen, [
		[ 'side', false, false ],
		[ 'main', true, true ],
		[ 'reflect', false, false ],
		[ 'main:after', true ]
	] );
	assert.equal( canvasMarked( r ), false );
	assert.equal( r.render, own ); // 渲染入口原样还回去

} );

test( '4 markCanvasRender：可嵌套，回调或 render 抛错也会撤掉标记、还原入口；回调返回值原样返回', () => {

	const r = fakeRenderer();
	const own = r.render;
	assert.equal( markCanvasRender( r, () => markCanvasRender( r, () => {

		r.render( { name: 'a' }, null );
		return 5;

	} ) ), 5 );
	assert.deepEqual( r.seen, [ [ 'a', true, true ] ] );
	assert.throws( () => markCanvasRender( r, () => {

		r.render = ( () => {

			throw new Error( 'boom' );

		} );
		throw new Error( 'cb' );

	} ), /cb/ );
	assert.equal( r.render, own );
	assert.equal( canvasMarked( r ), false );
	const proto = { render() {

		return canvasMarked( this );

	}, getRenderTarget: () => null };
	const viaProto = Object.create( proto );
	assert.equal( markCanvasRender( viaProto, () => viaProto.render() ), true );
	assert.equal( Object.prototype.hasOwnProperty.call( viaProto, 'render' ), false ); // 原型上的入口不留自有属性

} );

// ---- 5 ----
test( '5 distanceSpawnPlan：累积小数路程 —— 不够一个间距不发，间距严格相等，余数带到下一步', () => {

	let p = distanceSpawnPlan( 0, 0.05, 0.13 );
	assert.deepEqual( p.fracs, [] );
	assert.ok( Math.abs( p.carry - 0.05 ) < 1e-12 );
	p = distanceSpawnPlan( p.carry, 0.05, 0.13 );
	assert.deepEqual( p.fracs, [] );
	p = distanceSpawnPlan( p.carry, 0.05, 0.13 ); // 累计 0.15：第 1 颗在本段 0.03 处
	assert.equal( p.fracs.length, 1 );
	assert.ok( Math.abs( p.fracs[ 0 ] - 0.03 / 0.05 ) < 1e-9 );
	assert.ok( Math.abs( p.carry - 0.02 ) < 1e-9 );
	// 高速：一步 0.3 m、间距 0.13：本段 2 颗（不是旧的向上取整 3 颗），相邻两颗正好 0.13 m
	p = distanceSpawnPlan( 0, 0.3, 0.13 );
	assert.equal( p.fracs.length, 2 );
	assert.ok( Math.abs( ( p.fracs[ 1 ] - p.fracs[ 0 ] ) * 0.3 - 0.13 ) < 1e-9 );
	assert.ok( Math.abs( p.carry - 0.04 ) < 1e-9 );
	// 低速时档位比例照实：走 1.3 m，high（间距 0.13）10 颗，low（间距 0.13 / 0.3）3 颗 —— 旧算法每步至少 1 颗，两档都是 26 颗
	const count = ( spacing ) => {

		let c = 0, n = 0;
		for ( let i = 0; i < 26; i ++ ) {

			const q = distanceSpawnPlan( c, 0.05, spacing );
			n += q.fracs.length;
			c = q.carry;

		}

		return n;

	};

	assert.equal( count( 0.13 ), 10 );
	assert.equal( count( 0.13 / 0.3 ), 3 );
	assert.deepEqual( distanceSpawnPlan( 0.1, 0, 0.13 ), { fracs: [], carry: 0.1 } ); // 不动不发、余数不变
	assert.deepEqual( distanceSpawnPlan( 0.1, 1, 0 ), { fracs: [], carry: 0 } );

} );

// ---- 8 ----
test( '8 streakSettings：默认是看得出的拉伸（10 m/s 的 2 cm 火花约 0.3 m 长），seconds 按平均宽度换算，perSpeed / aspect 原样', () => {

	const d = streakSettings( undefined, [ 0.012, 0.03 ] );
	const meanW = ( 0.012 + 0.03 ) / 2;
	const len = meanW * ( 10 * d.speedFactor + d.lengthFactor );
	assert.ok( Math.abs( len - 10 * STREAK_DEFAULT_SECONDS ) < 1e-12 );
	assert.ok( len > 10 * meanW ); // 不是压扁的点（旧默认 speedFactor 0.02：长 0.0042 m）
	assert.equal( d.lengthFactor, 0 );
	// C01 火花 / C02 汇聚线原来的换算：speedFactor = stretch / ((w0 + w1) / 2)，逐位相同
	assert.equal( streakSettings( { seconds: 0.025 }, [ 0.012, 0.03 ] ).speedFactor, 0.025 / ( ( 0.012 + 0.03 ) / 2 ) );
	assert.equal( streakSettings( { seconds: 0.045 }, [ 0.022, 0.04 ] ).speedFactor, 0.045 / ( ( 0.022 + 0.04 ) / 2 ) );
	assert.equal( streakSettings( { seconds: 0.05 }, 0.02 ).speedFactor, 0.05 / 0.02 );
	// C12 烟丝：长 = 宽 × (速度 × 0.8 + 4.2)
	assert.deepEqual( streakSettings( { perSpeed: 0.8, aspect: 4.2 }, [ 0.06, 0.2 ] ), { speedFactor: 0.8, lengthFactor: 4.2 } );
	assert.throws( () => streakSettings( { seconds: 0.1, perSpeed: 1 }, 0.1 ), /seconds.*perSpeed/ );
	assert.throws( () => streakSettings( { seconds: - 1 }, 0.1 ), /seconds/ );
	assert.throws( () => streakSettings( { speedFactor: 1 }, 0.1 ), /streak/ );

} );

// ---- 9 ----
function node( props, children = [] ) {

	const n = Object.assign( { visible: true, parent: null, children: [] }, props );
	for ( const c of children ) {

		c.parent = n;
		n.children.push( c );

	}

	return n;

}

function fakeScene( children ) {

	const s = node( { isScene: true, listeners: {} }, children );
	s.traverse = ( fn ) => {

		const walk = ( o ) => {

			fn( o );
			for ( const c of o.children ) walk( c );

		};

		walk( s );

	};

	s.traverseVisible = ( fn ) => {

		const walk = ( o ) => {

			if ( ! o.visible ) return;
			fn( o );
			for ( const c of o.children ) walk( c );

		};

		walk( s );

	};

	s.addEventListener = ( t, f ) => {

		( s.listeners[ t ] = s.listeners[ t ] || [] ).push( f );

	};

	s.removeEventListener = ( t, f ) => {

		s.listeners[ t ] = ( s.listeners[ t ] || [] ).filter( ( x ) => x !== f );

	};

	s.add = ( c ) => {

		c.parent = s;
		s.children.push( c );
		for ( const f of s.listeners.childadded || [] ) f( { type: 'childadded', child: c } );

	};

	return s;

}

const col = ( r, g, b ) => ( { r, g, b } );

test( '9 sceneAmbient：环境光 + 半球光 + 平行光 × sun 折成亮度与冷暖；没有灯时 lum = null', () => {

	const amb = node( { isLight: true, isAmbientLight: true, color: col( 1, 1, 1 ), intensity: Math.PI } );
	const out = sceneAmbient( fakeScene( [ amb ] ), 0.5 );
	assert.ok( Math.abs( out.lum - 1 ) < 1e-12 );
	assert.equal( out.cool, 0.5 );
	assert.equal( sceneAmbient( fakeScene( [] ) ).lum, null );
	const hidden = node( { visible: false }, [ node( { isLight: true, isAmbientLight: true, color: col( 1, 1, 1 ), intensity: 9 } ) ] );
	assert.equal( sceneAmbient( fakeScene( [ hidden ] ) ).lum, null );

} );

test( '9 AmbientEstimate：按场景缓存；灯改了 / 删了 / 藏了 / 加了、invalidate（Director.reset）都立刻重算，否则 TTL 内不重扫', () => {

	const light = node( { isLight: true, isAmbientLight: true, color: col( 1, 1, 1 ), intensity: Math.PI } );
	const scene = fakeScene( [ light ] );
	const est = new AmbientEstimate();
	let scans = 0;
	const origTraverse = scene.traverse;
	scene.traverse = ( fn ) => {

		scans ++;
		origTraverse( fn );

	};

	const a = est.get( scene, 0.5, 10 );
	assert.ok( Math.abs( a.lum - 1 ) < 1e-12 );
	est.get( scene, 0.5, 11 );
	est.get( scene, 0.5, 10 + AMBIENT_TTL_STEPS - 1 );
	assert.equal( scans, 1 );
	light.intensity = Math.PI * 2; // 改灯
	assert.ok( Math.abs( est.get( scene, 0.5, 12 ).lum - 2 ) < 1e-12 );
	light.color = col( 0.5, 0.5, 0.5 ); // 换了颜色对象
	assert.ok( Math.abs( est.get( scene, 0.5, 12 ).lum - 1 ) < 1e-12 );
	light.visible = false; // 藏灯
	assert.equal( est.get( scene, 0.5, 12 ).lum, null );
	light.visible = true;
	assert.ok( Math.abs( est.get( scene, 0.5, 12 ).lum - 1 ) < 1e-12 ); // 已知的灯重新可见
	scene.children = []; // 删灯（直接摘掉）
	light.parent = null;
	assert.equal( est.get( scene, 0.5, 12 ).lum, null );
	scene.add( node( { isLight: true, isAmbientLight: true, color: col( 1, 1, 1 ), intensity: Math.PI * 3 } ) ); // 加灯（场景根上）
	assert.ok( Math.abs( est.get( scene, 0.5, 12 ).lum - 3 ) < 1e-12 );
	const before = scans;
	est.get( scene, 0.5, 13 );
	assert.equal( scans, before );
	est.invalidate(); // Director.reset：换灯后 reset、同一步命中也不复用旧值（ART-D1 第 8 版审查 P2）
	est.get( scene, 0.5, 13 );
	assert.equal( scans, before + 1 );
	est.get( scene, 0.7, 13 ); // sun 换了
	assert.equal( scans, before + 2 );
	est.get( scene, 0.7, 13 + AMBIENT_TTL_STEPS ); // 过期兜底重扫（灯加在深层子节点上时靠它）
	assert.equal( scans, before + 3 );
	est.get( scene, 0.7, 5 ); // 步数倒退
	assert.equal( scans, before + 4 );
	est.dispose();
	assert.equal( ( scene.listeners.childadded || [] ).length, 0 );

} );

// ---- 14 ----
test( '14 visibleUpTo：自己和上级一路可见到实例组才算可见；组本身藏了也不算', () => {

	const top = node( {} );
	const mid = node( {}, [] );
	const leaf = node( {} );
	mid.children.push( leaf );
	leaf.parent = mid;
	top.children.push( mid );
	mid.parent = top;
	assert.equal( visibleUpTo( leaf, top ), true );
	mid.visible = false;
	assert.equal( visibleUpTo( leaf, top ), false );
	mid.visible = true;
	top.visible = false;
	assert.equal( visibleUpTo( leaf, top ), false );

} );

// ---- 11 / 12（ENG-2a 审查 P2）----
import { survivingRule, SURVIVING_RULES } from '../../code/threejs/meters.js';
import { overdrawHudLine } from '../../demo/engine/hud.js';

test( '12 survivingRule：surviving 按混合方式判「看得见」—— 普通混合看 alpha、加法看 rgb × alpha、纯加法看 rgb、预乘看 max(a, rgb)', () => {

	// three r187：NormalBlending 1 · AdditiveBlending 2 · CustomBlending 5；OneFactor 201 · SrcAlphaFactor 204 · OneMinusSrcAlphaFactor 205；AddEquation 100
	assert.equal( survivingRule( { blending: 1 } ), 'alpha' );
	assert.equal( survivingRule( { blending: 2 } ), 'rgbTimesAlpha' );
	assert.equal( survivingRule( { blending: 5, blendSrc: 201, blendDst: 201, blendEquation: 100 } ), 'rgb' );
	assert.equal( survivingRule( { blending: 5, blendSrc: 201, blendDst: 205, blendEquation: 100 } ), 'premultiplied' );
	assert.equal( survivingRule( { blending: 5, blendSrc: 204, blendDst: 205, blendEquation: 100 } ), 'alpha' );
	assert.equal( survivingRule( { blending: 5, blendSrc: 204, blendDst: 201, blendEquation: 100 } ), 'rgbTimesAlpha' );
	assert.equal( survivingRule( { blending: 1, premultipliedAlpha: true } ), 'premultiplied' ); // 内置模式按 premultipliedAlpha 换因子
	assert.equal( survivingRule( { blending: 2, premultipliedAlpha: true } ), 'rgb' );
	assert.equal( survivingRule( { blending: 5, blendSrc: 201, blendDst: 201 } ), 'rgb' ); // blendEquation 缺省 = AddEquation
	assert.equal( survivingRule( { blending: 0 } ), 'any' ); // NoBlending 等其余：max(a, rgb)
	assert.equal( survivingRule( { blending: 5, blendSrc: 201, blendDst: 201, blendEquation: 101 } ), 'any' ); // 减法之类不猜
	assert.deepEqual( Object.keys( SURVIVING_RULES ).sort(), [ 'alpha', 'any', 'premultiplied', 'rgb', 'rgbTimesAlpha' ] );

} );

test( '11 overdrawHudLine：读到 255 层（8 位通道封顶）时告警，不当成普通读数；N/A 不显示 0', () => {

	const st = ( p95, max, saturated = false ) => ( { p95, max, fragmentsPerCovered: 2, coveredPct: 10, saturated } );
	const live = ( r, pk ) => ( { live: true, available: true, readings: { total: { rasterized: r } }, peaks: { rasterized: pk } } );
	let l = overdrawHudLine( live( st( 4, 9 ), st( 4, 9 ) ), 'rasterized' );
	assert.equal( l.level, 'warn' );
	assert.ok( ! /饱和/.test( l.text ) );
	l = overdrawHudLine( live( st( 6, 255, true ), st( 6, 255, true ) ), 'rasterized' );
	assert.equal( l.level, 'bad' );
	assert.match( l.text, /饱和/ );
	l = overdrawHudLine( live( st( 2, 30 ), Object.assign( st( 3, 255, true ), { saturatedSeen: true } ) ), 'rasterized' );
	assert.match( l.text, /饱和/ ); // 这一帧没饱和、之前饱和过：峰值里带着
	assert.equal( l.level, 'bad' );
	l = overdrawHudLine( { live: true, available: false, reason: '读回失败' }, 'rasterized' );
	assert.equal( l.text, 'N/A（读回失败）' );
	assert.equal( l.level, 'na' );
	assert.equal( overdrawHudLine( { live: true, available: true, readings: null, peaks: {} }, 'rasterized' ).text, 'N/A（等待首个样本）' );

} );
