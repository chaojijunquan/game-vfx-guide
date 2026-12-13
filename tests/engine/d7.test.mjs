// D7「像素冲刺斩」（ART-D7）的纯函数与实例测试：
//   4×4 Bayer 表与着色器解析式逐项相同、发光色阶（X05）没有近黑档、色阶取档（X03）、30 fps 步进（X07）、新月宽度（X09）、
//   刀光 sweep / hold / trail 0.06 / 0.06 / 0.24（30 fps 下 sweep 读出两个挥出姿态）、残影强度与上限（X08：7 个、low 3 个）、
//   冲刺节拍与 N10 / N5 / N1 时长窗、冲刺那几步本体不画、命中顿帧本体在（挥刀定格）、木桩受击、取景（frameAction）、连放间隔夹取、像素格对齐（X01）；
//   真建实例（Node 里的 VFXDirector，three 走 demo/vendor）：scale ≠ 1、每个实例自己的 GPU 资源、整招按 3 份申请闪光（1 秒最多放行 1 发）、
//   被拒的一发刀光收细线不出回声弧 / 白主帧、火花 3 颗、震屏 0.2 倍；命中只发一次 hit 事件；示范清单里 D7 已启用；d7.budget.json 的硬读数。
//
// 运行：node --test "tests/engine/*.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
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
const PC = await imp( 'code/threejs/recipes/pixel-core.js' );
const X08 = await imp( 'code/threejs/recipes/X08-dash-slash.js' );

const FAKE_RENDERER = { backend: { isWebGPUBackend: true }, outputColorSpace: THREE.SRGBColorSpace };
const N = { N10: [ 1.4, 2.3 ], N1: [ 0.3, 0.9 ] };
const near = ( a, b, e = 1e-9 ) => Math.abs( a - b ) <= e;

test( 'X03：4×4 Bayer 表 = 着色器里的解析式 4·b2(x & 1, y & 1) + b2((x >> 1) & 1, (y >> 1) & 1)；阈值 (v + 0.5) / 16 落在 (0, 1)', () => {

	for ( let y = 0; y < 4; y ++ ) for ( let x = 0; x < 4; x ++ ) {

		const v = 4 * PC.bayer2( x & 1, y & 1 ) + PC.bayer2( ( x >> 1 ) & 1, ( y >> 1 ) & 1 );
		assert.equal( v, PC.BAYER4[ y * 4 + x ], `${x},${y}` );
		assert.ok( near( PC.bayerAt( x, y ), ( v + 0.5 ) / 16 ) );

	}

	assert.deepEqual( [ ...PC.BAYER4 ].sort( ( a, b ) => a - b ), [ ...Array( 16 ).keys() ] );

} );

test( 'X05 / X03：发光色阶 6 档、逐档变亮、最暗一档也不近黑（相对亮度 >= 0.05）；取档：l <= 0 不画，抖动 0.55 时同一亮度最多相差一档', () => {

	const R = PC.D7_RAMP;
	assert.equal( R.length, PC.PIXEL_STYLE.levels );
	for ( let i = 1; i < R.length; i ++ ) assert.ok( PC.relLum( R[ i ] ) > PC.relLum( R[ i - 1 ] ), `档 ${i}` );
	assert.ok( PC.relLum( R[ 0 ] ) >= 0.05, `最暗档 ${PC.relLum( R[ 0 ] )}` );
	assert.equal( PC.rampLevel( 0, 6, 0.5, 0.55 ), - 1 );
	assert.equal( PC.rampLevel( - 0.2, 6, 0.5, 0.55 ), - 1 );
	assert.equal( PC.rampLevel( 1, 6, 1, 0.55 ), 5 );
	for ( const l of [ 0.1, 0.3, 0.5, 0.7, 0.9 ] ) {

		const lv = [ ...Array( 16 ).keys() ].map( ( i ) => PC.rampLevel( l, 6, ( i + 0.5 ) / 16, 0.55 ) );
		assert.ok( Math.max( ...lv ) - Math.min( ...lv ) <= 1, `l ${l}` );

	}

} );

test( 'X07：30 fps 步进（同一步内取值不变）；X09 新月宽度两头为 0、峰值 = W、峰在 v ≈ 0.73', () => {

	assert.equal( PC.frameTime( 0.0499, 30 ), 1 / 30 );
	assert.equal( PC.frameTime( 0.0333, 30 ), 0 );
	assert.ok( near( PC.frameTime( 1 / 30, 30 ), 1 / 30 ) );
	assert.equal( PC.crescentWidth( 0, 0.22 ), 0 );
	assert.ok( PC.crescentWidth( 1, 0.22 ) < 1e-6 );
	let best = 0, at = 0;
	for ( let i = 0; i <= 1000; i ++ ) {

		const w = PC.crescentWidth( i / 1000, 0.22 );
		if ( w > best ) { best = w; at = i / 1000; }

	}

	assert.ok( near( best, 0.22, 1e-4 ) );
	assert.ok( Math.abs( at - Math.pow( 0.5, 1 / 2.2 ) ) < 0.01 );

} );

test( 'X09：刀光 sweep 0.06 → hold 0.06 → trail 0.24；trail 段尾追头、降档进度（cut）往前推、尾部断开；总长 0.36', () => {

	const S = PC.SLASH;
	assert.equal( S.sweep, 0.06 );
	assert.equal( S.hold, 0.06 );
	assert.equal( S.trail, 0.24 );
	assert.ok( near( PC.SLASH_LIFE, 0.36 ) );
	assert.equal( PC.slashState( - 0.01 ).phase, 'idle' );
	assert.equal( PC.slashState( 0.03 ).phase, 'sweep' );
	assert.equal( PC.slashState( 0 ).head, S.from );
	const h = PC.slashState( 0.09 );
	assert.equal( h.phase, 'hold' );
	assert.equal( h.head, S.to );
	assert.equal( h.tail, S.from );
	assert.equal( h.k, 1 );
	const a = PC.slashState( 0.15 ), b = PC.slashState( 0.3 );
	assert.equal( a.phase, 'trail' );
	// ART-D7-FIX2：trail 段降档由着色器按 cut 从尾往头推（k 保持 1，done 时归 0）
	assert.ok( a.k > 0 && b.k > 0 && b.cut > a.cut );
	assert.ok( Math.abs( b.tail - S.from ) > Math.abs( a.tail - S.from ) );
	assert.equal( PC.slashState( 0.36 ).phase, 'done' );
	assert.equal( PC.slashState( 0.36 ).k, 0 );

} );

test( 'X08：残影强度 0.5·(1 − age / 0.16)；上限 high / med 7、low 3；冲刺 5 步落点逐步前移、间距 >= 0.3 m（不叠成一摞）', () => {

	assert.ok( near( PC.ghostIntensity( 0 ), 0.5 ) );
	assert.ok( near( PC.ghostIntensity( 0.08 ), 0.25 ) );
	assert.equal( PC.ghostIntensity( 0.16 ), 0 );
	assert.equal( PC.ghostIntensity( - 0.01 ), 0 );
	assert.equal( PC.GHOST.every, 1 / 30 );
	assert.equal( PC.ghostCap( 'high' ), 7 );
	assert.equal( PC.ghostCap( 'med' ), 7 );
	assert.equal( PC.ghostCap( 'low' ), 3 );
	assert.equal( PC.ghostGap, undefined ); // ART-D7-FIX：不再按落点间距丢残影
	const steps = [ 0, 1, 2, 3, 4 ].map( ( j ) => PC.dashStepProgress( j ) );
	for ( let j = 1; j < steps.length; j ++ ) assert.ok( ( steps[ j ] - steps[ j - 1 ] ) * PC.DASH.distance >= 0.3, `间距 ${j}` );
	assert.ok( steps[ 4 ] < 1 && steps[ 0 ] > 0 );
	// X04（ART-D7-FIX2）：强度 → Bayer 点亮占比，最新一个 50%（正午 42%），按强度降；旧残影点亮的像素是新残影的子集（嵌套阈值）
	assert.ok( near( PC.ghostCover( 0.5, 0 ), 0.5 ) && near( PC.ghostCover( 0.5, 1 ), PC.GHOST.coverNoon ) );
	assert.ok( near( PC.ghostCover( 0.25, 0 ), 0.25 ) && PC.ghostCover( 0, 0 ) === 0 );
	const lit = ( c ) => new Set( [ ...Array( 16 ).keys() ].filter( ( i ) => PC.bayerAt( i % 4, i >> 2 ) <= c ) );
	const newer = lit( PC.ghostCover( 0.45 ) ), older = lit( PC.ghostCover( 0.2 ) );
	for ( const i of older ) assert.ok( newer.has( i ), `嵌套 ${i}` );
	assert.equal( lit( 0.5 ).size, 8 ); // 最新一个：棋盘格
	// 暗场最新一个残影的躯干：第 1 档（相对亮度约 0.15），× 50% 点亮 → 一块 4×4 美术像素里平均亮度变化 < 0.1（闪光测量器的跳变门槛）
	const L1 = PC.relLum( X08.GHOST_RAMP[ 1 ] );
	assert.ok( L1 > 0.1 && L1 * PC.GHOST.cover < 0.09, `L1 ${L1}` );
	// 残影姿势：12 fps 格里取蹬地 / 腾空 / 落地（不是 5 个一样的剪影）
	const poses = [ 0, 1, 2, 3, 4 ].map( ( j ) => PC.POSES[ PC.ghostPoseAt( PC.DASH.windup + j / 30 + 1e-4 ) ] );
	assert.ok( new Set( poses ).size === 3, poses.join( ',' ) );
	assert.equal( poses[ 0 ], 'dash' );

} );

test( '冲刺节拍（30 fps 网格）：蹲身 0.2 → 冲刺 5 步本体不画 → 第 6 步落位抬刀 → sweep 落两步（48% 配抬刀、97% 配挥刀）→ 挥满即命中；顿帧本体挥刀定格；回到原位在 N10 窗', () => {

	const T = PC.dashTimes();
	assert.ok( near( T.dash, 0.2 ) && near( T.stop, 11 / 30 ) && near( T.hit, 14 / 30 ), `hit ${T.hit}` );
	assert.ok( T.hit - T.slash >= PC.SLASH.sweep - 1e-9 && T.hit - T.slash < PC.SLASH.sweep + 1 / 30 );
	assert.ok( T.home >= N.N10[ 0 ] && T.home <= N.N10[ 1 ], `home ${T.home}` );
	assert.ok( T.home + PC.DASH.hit.hitStop < PC.DASH.cycle, '顿帧算进墙钟也在下一发之前回到原位' );
	assert.ok( PC.DASH.sparkLife <= N.N1[ 1 ] && PC.DASH.sparkLife >= N.N1[ 0 ] );
	assert.equal( PC.dashProgress( 0.1 ), 0 );
	assert.equal( PC.dashProgress( 0.5 ), 1 );
	assert.equal( PC.dashProgress( T.home + 0.05 ), 0 );
	assert.equal( PC.dashProgress( 0.2001 ), PC.dashProgress( 0.2332 ) ); // 位置 30 fps 步进：同一步里不变
	// 本体：冲刺那 5 步不画，落位那一步起一直在（含命中那一步：顿帧时本体时钟停在这里）
	assert.equal( PC.heroVisible( 0.19 ), true );
	for ( let k = 6; k <= 10; k ++ ) assert.equal( PC.heroVisible( k / 30 + 0.001 ), false, `k ${k}` );
	for ( let k = 11; k <= 20; k ++ ) assert.equal( PC.heroVisible( k / 30 + 0.001 ), true, `k ${k}` );
	// 姿势 12 fps：蹲身 → 冲刺（只给残影）→ 抬刀（落位）→ 挥刀（命中、顿帧）→ 收招 → 退步
	const pose = ( t ) => PC.POSES[ PC.poseAt( t ) ];
	assert.equal( pose( 0.1 ), 'windup' );
	assert.equal( pose( 0.3 ), 'dash' );
	assert.equal( pose( 11 / 30 + 0.001 ), 'swing' );
	assert.equal( pose( 12 / 30 + 0.001 ), 'swing' );
	assert.equal( pose( 13 / 30 + 0.001 ), 'slash' ); // ART-D7-FIX2：刀光 97% 那一步本体已是挥刀姿势
	assert.equal( pose( T.hit + 0.001 ), 'slash' );
	assert.equal( pose( 1.0 ), 'back' );
	// sweep：落位那一步、下一步各一个不同的挥出姿态，命中那一步挥满
	const frac = ( t ) => {

		const st = PC.slashState( PC.frameTime( t, 30 ) - T.slash );
		return { phase: st.phase, f: ( PC.SLASH.from - st.head ) / ( PC.SLASH.from - PC.SLASH.to ) };

	};

	assert.equal( frac( 11 / 30 + 0.001 ).phase, 'idle' ); // 落位那一步只亮相抬刀，刀光下一步才出
	const a = frac( 12 / 30 + 0.001 ), b2 = frac( 13 / 30 + 0.001 ), c = frac( T.hit + 0.001 );
	// 第一帧压在弧长的 40–55%（ART-D7-FIX 任务书），第二帧接近挥满，两帧至少差 30% 弧长（半弧 → 满弧分得开）
	assert.ok( a.phase === 'sweep' && a.f >= 0.4 && a.f <= 0.55, `挥出 1 ${a.f}` );
	assert.ok( b2.phase === 'sweep' && b2.f > 0.85 && b2.f < 1 && b2.f - a.f >= 0.3, `挥出 2 ${b2.f}` );
	assert.ok( c.phase === 'hold' && near( c.f, 1 ) );
	// 刀光头的角度和本体那一步的刀对得上（差 < 12°）：48% ↔ 抬刀，97% ↔ 挥刀
	const headDeg = ( f ) => ( PC.SLASH.from - f * ( PC.SLASH.from - PC.SLASH.to ) ) * 180 / Math.PI;
	assert.ok( Math.abs( headDeg( a.f ) - X08.POSE_TABLE[ PC.POSE.swing ].sword * 180 / Math.PI ) < 12, `抬刀 ${headDeg( a.f )}` );
	assert.ok( Math.abs( headDeg( b2.f ) - X08.POSE_TABLE[ PC.POSE.slash ].sword * 180 / Math.PI ) < 12, `挥刀 ${headDeg( b2.f )}` );
	// 连放（不蹲身）：间隔夹到 [0.25, 4]
	assert.equal( PC.dashGap( '0.1' ), 0.25 );
	assert.equal( PC.dashGap( '9' ), 4 );
	assert.equal( PC.dashGap( 'x' ), 0 );
	assert.equal( PC.dashGap( null ), 0 );

} );

test( '木桩受击：命中前 0、命中那一刻往冲刺方向一顶、慢摆两下（每摆 >= 4 步）、30 fps 步进、刀光收完后还看得出在晃、0.8 s 内收住', () => {

	const K = PC.STAKE_KICK;
	assert.equal( PC.stakeKick( - 0.01 ), 0 );
	assert.ok( near( PC.stakeKick( 0 ), K.amp ) );
	assert.ok( K.amp >= 0.12, `幅度 ${K.amp}：0.09 m 在近景只有约 2 美术像素，又被刀光盖住（复审 P2）` );
	assert.equal( PC.stakeKick( 0.001 ), PC.stakeKick( 0.03 ) );
	assert.equal( PC.stakeKick( K.life ), 0 );
	assert.ok( K.life <= 0.8 );
	// 每摆一侧至少 4 个 30 fps 步（原来 period 0.1 s 是一帧正一帧负的三帧抖动，读成闪烁不是摆）
	const steps = Array.from( { length: Math.round( K.life * 30 ) }, ( _, k ) => PC.stakeKick( k / 30 + 0.001 ) );
	// 第一段是命中那一顶（从峰值往回落，本来就短），从第一次过零之后的每一摆算起
	let run = 1, minRun = Infinity, first = true;
	for ( let k = 1; k < steps.length; k ++ ) {

		if ( Math.sign( steps[ k ] ) === Math.sign( steps[ k - 1 ] ) || steps[ k ] === 0 ) run ++;
		else { if ( ! first ) minRun = Math.min( minRun, run ); first = false; run = 1; }

	}

	assert.ok( minRun >= 4, `最短一摆 ${minRun} 步` );
	assert.ok( steps.some( ( v ) => v < - 0.03 ), '回摆' );
	// 刀光在命中后 core 时钟约 0.45 s 收完（trail 0.24 + 顿帧 0.17 + 挥满后 hold）：那之后还有 >= 0.03 m 的摆动
	assert.ok( Math.max( ...[ 0.45, 0.5, 0.55, 0.6 ].map( ( a ) => Math.abs( PC.stakeKick( a + 0.001 ) ) ) ) >= 0.03 );
	// 包络单调衰减
	const env = ( a ) => K.amp * Math.exp( - PC.frameTime( a, 30 ) / K.decay );
	for ( const a of [ 0, 0.2, 0.4, 0.6 ] ) assert.ok( Math.abs( PC.stakeKick( a + 0.001 ) ) <= env( a + 0.001 ) + 1e-12 );

} );

test( '取景：动作范围左右、上下都对称、四周刚好留 margin；装不下时后退、装得下时前推（中景留得多）；只动位置不动朝向', async () => {

	const { frameAction, D7_FRAME } = await imp( 'demo/engine/demos/d7.js' );
	const cam = new THREE.PerspectiveCamera( 40, 16 / 9, 0.1, 100 );
	cam.position.set( 0, 1, 3.3 );
	cam.lookAt( 0, 1, 0 );
	cam.updateMatrixWorld();
	const q0 = cam.quaternion.clone();
	const pts = [ new THREE.Vector3( - 4.2, 1, 0 ), new THREE.Vector3( 0.6, 1, 0 ), new THREE.Vector3( - 1, 2.1, 0 ) ];
	const r = frameAction( cam.position, cam.quaternion, cam.fov, cam.aspect, pts );
	assert.ok( r.dolly > 0 && r.shift < 0 );
	assert.ok( cam.quaternion.equals( q0 ) );
	cam.updateMatrixWorld();
	const ndc = pts.map( ( p ) => p.clone().project( cam ) );
	assert.ok( near( ndc[ 0 ].x, - ndc[ 1 ].x, 1e-3 ), `对称 ${ndc[ 0 ].x} ${ndc[ 1 ].x}` );
	for ( const v of ndc ) assert.ok( Math.abs( v.x ) <= 1 - D7_FRAME.margin + 1e-3 && Math.abs( v.y ) <= 1 - D7_FRAME.margin + 1e-3 );
	assert.ok( Math.max( ...ndc.map( ( v ) => Math.max( Math.abs( v.x ), Math.abs( v.y ) ) ) ) > 1 - D7_FRAME.margin - 0.01, '后退到刚好装下' );
	assert.ok( near( Math.max( ...ndc.map( ( v ) => v.y ) ), - Math.min( ...ndc.map( ( v ) => v.y ) ), 1e-3 ), '上下对称' );
	// 本来就装得下（离得远）：往前推到刚好装下；中景留 marginMid
	cam.position.set( 0, 1, 12 );
	const r2 = frameAction( cam.position, cam.quaternion, cam.fov, cam.aspect, pts, D7_FRAME.marginMid );
	assert.ok( r2.dolly < 0, `前推 ${r2.dolly}` );
	cam.updateMatrixWorld();
	const ndc2 = pts.map( ( p ) => p.clone().project( cam ) );
	assert.ok( near( Math.max( ...ndc2.map( ( v ) => Math.max( Math.abs( v.x ), Math.abs( v.y ) ) ) ), 1 - D7_FRAME.marginMid, 2e-3 ) );

} );

test( 'X01 像素格对齐：焦平面像素尺寸 = 2·d·tan(fov / 2) / 低分辨率高；吸附偏移 <= 半格、吸完是整数倍', () => {

	const s = PC.pixelWorldSize( 6.4, 40, 135 );
	assert.ok( near( s, 2 * 6.4 * Math.tan( 20 * Math.PI / 180 ) / 135 ) );
	for ( const a of [ - 3.217, - 0.01, 0, 0.0172, 5.555 ] ) {

		const o = PC.snapOffset( a, s );
		assert.ok( Math.abs( o ) <= s / 2 + 1e-12 );
		assert.ok( near( ( a + o ) / s, Math.round( ( a + o ) / s ), 1e-9 ) );

	}

	assert.equal( PC.snapOffset( 1, 0 ), 0 );

} );

function makeDirector( tier = 'high' ) {

	const scene = new THREE.Scene();
	scene.add( new THREE.HemisphereLight( 0xffffff, 0x404040, 0.4 ) );
	const camera = new THREE.PerspectiveCamera( 40, 16 / 9, 0.1, 100 );
	camera.position.set( - 0.7, 2, 3.9 );
	camera.lookAt( 4.3, 1, 0 );
	camera.updateMatrixWorld();
	const d = new VFXDirector( FAKE_RENDERER, scene, camera, { tier, seed: 1 } );
	d.register( X08.dashSlashDef( { id: 'dash' } ) );
	return { d, camera };

}

const instOf = ( d, h ) => d._all.find( ( i ) => i.handle === h );
const params = ( camera, extra = {} ) => Object.assign( {
	position: new THREE.Vector3( 0, 0, 0 ), to: new THREE.Vector3( 2.6, 0, 0 ), target: new THREE.Vector3( 3.4, 1.15, 0 ),
	toCam: new THREE.Vector3( 0, 0, 1 ), floorY: 0, viewFrom: camera.position.clone()
}, extra );

test( '实例：scale 1.5 时刀光、命中按比例放大；整招按 3 份申请、放行；命中只发一次 hit（role dash、顿帧 0.17）；残影同时 <= 上限；火花颗数按档', async () => {

	for ( const tier of [ 'high', 'low' ] ) {

		const { d, camera } = makeDirector( tier );
		const hits = [];
		d.on( 'hit', ( e ) => hits.push( { role: e.role, hitStop: e.hitStop, shake: e.shake } ) );
		const S = 1.5;
		const h = d.spawn( 'dash', params( camera, { scale: S } ) );
		const inst = instOf( d, h );
		assert.equal( inst.flash, 1 );
		assert.equal( inst.scale, S );
		assert.ok( near( Math.abs( inst.crescent.scale.x ), S ) );
		assert.ok( near( inst.hit.scale.x, X08.HIT_HALF * 2 * S ) );
		let ghostMax = 0, sparkMax = 0, aliveMax = 0;
		for ( let k = 0; k < 120; k ++ ) {

			d.tick( 1 / 60 );
			if ( ! inst.slot ) break;
			ghostMax = Math.max( ghostMax, inst.ghostsLive );
			aliveMax = Math.max( aliveMax, inst.ghostsAlive );
			sparkMax = Math.max( sparkMax, inst.sparkLive );

		}

		assert.equal( hits.length, 1, tier );
		assert.equal( hits[ 0 ].role, 'dash' );
		assert.equal( hits[ 0 ].hitStop, PC.DASH.hit.hitStop );
		assert.equal( hits[ 0 ].shake, PC.DASH.hit.shake );
		// 同屏残影：high 5 个（冲刺 5 步 × 寿命 0.16 s）；low 上限 3 真的在截（同时活着 5 个）
		assert.equal( ghostMax, tier === 'low' ? 3 : 5, `${tier} ghosts ${ghostMax}` );
		assert.equal( aliveMax, 5 );
		assert.equal( sparkMax, PC.DASH.sparks[ tier ] );

	}

} );

test( '实例：被拒的一发（1 秒里额度已用完）—— 刀光收细线、只到第 1 档、没有回声弧与刀尖高光，没有白主帧，火花 <= 3，震屏 0.2 倍', async () => {

	const { d, camera } = makeDirector( 'high' );
	const hits = [];
	d.on( 'hit', ( e ) => hits.push( e.shake ) );
	const a = instOf( d, d.spawn( 'dash', params( camera ) ) );
	const b = instOf( d, d.spawn( 'dash', params( camera ) ) ); // 同一刻第二发：3 份额度已用光
	assert.equal( a.flash, 1 );
	assert.equal( b.flash, 0 );
	let starB = 0, echoB = 0, glintB = 0, sparkB = 0, hotB = 0, wkB = 1, ghostB = 0;
	for ( let k = 0; k < 120; k ++ ) {

		d.tick( 1 / 60 );
		if ( ! b.slot ) break;
		const U = b.crescent.material.userData.u;
		starB = Math.max( starB, b.hit.material.userData.u.star.value );
		echoB = Math.max( echoB, U.ek.value );
		glintB = Math.max( glintB, U.glint.value );
		sparkB = Math.max( sparkB, b.sparkLive );
		hotB = Math.max( hotB, U.hot.value );
		wkB = Math.min( wkB, U.wk.value );
		for ( const g of b.ghosts ) if ( g.visible ) ghostB = Math.max( ghostB, g.material.userData.u.k.value );

	}

	assert.equal( starB, 0 );
	assert.equal( echoB, 0 );
	assert.equal( glintB, 0 );
	assert.ok( sparkB <= 3 && sparkB > 0 );
	assert.ok( hotB <= 0.3 + 1e-9 );
	assert.equal( wkB, X08.DENIED_SLASH_WIDTH );
	assert.ok( ghostB > 0 && ghostB <= PC.GHOST.peak * X08.DENIED_GHOST + 1e-9, `被拒的残影 ${ghostB}` );
	assert.deepEqual( hits.slice().sort(), [ PC.DASH.hit.shake * X08.DENIED_SHAKE, PC.DASH.hit.shake ].sort() );

} );

test( '闪光额度：连放每 0.3 s 一发时任意 1 秒最多放行 1 发（整招 3 份，Director 1 秒窗口 3 个名额）', async () => {

	const { d, camera } = makeDirector( 'high' );
	const granted = [];
	for ( let i = 0; i < 10; i ++ ) {

		const inst = instOf( d, d.spawn( 'dash', params( camera ) ) );
		if ( inst.flash > 0 ) granted.push( d.time );
		for ( let k = 0; k < 18; k ++ ) d.tick( 1 / 60 );

	}

	assert.ok( granted.length >= 2 );
	for ( const t of granted ) assert.ok( granted.filter( ( x ) => x >= t && x <= t + 1 + 1e-9 ).length <= 1, `t ${t}` );

} );

test( '实例：每个实例自己的 GPU 资源（姿势几何、材质、uniform），dispose 只释放自己的', async () => {

	const { d } = makeDirector( 'med' );
	const def = d.defs.get( 'dash' );
	const a = new X08.DashSlashInstance( d, def ), b = new X08.DashSlashInstance( d, def );
	assert.notEqual( a.crescent.material, b.crescent.material );
	assert.notEqual( a.crescent.geometry, b.crescent.geometry );
	assert.notEqual( a.hit.material, b.hit.material );
	assert.notEqual( a.ghosts[ 0 ].material, b.ghosts[ 0 ].material );
	assert.notEqual( a.ghostGeoms.full, b.ghostGeoms.full );
	assert.notEqual( a.ghostGeoms.low, b.ghostGeoms.low );
	assert.notEqual( a.crescent.material.userData.u.k, b.crescent.material.userData.u.k );
	const disposed = new Set();
	a.ghostGeoms.full.addEventListener( 'dispose', () => disposed.add( 'full' ) );
	a.ghostGeoms.low.addEventListener( 'dispose', () => disposed.add( 'low' ) );
	b.ghostGeoms.full.addEventListener( 'dispose', () => assert.fail( '另一个实例的几何不该被释放' ) );
	a.crescent.material.addEventListener( 'dispose', () => disposed.add( 'crescent' ) );
	a.dispose();
	assert.deepEqual( [ ...disposed ].sort(), [ 'crescent', 'full', 'low' ] );

} );

test( '层清单：>= 5 种角色（body / core / flash / sparks / smoke）、无 lint 问题', async () => {

	const { d } = makeDirector( 'high' );
	const m = d.layerManifest( 'dash' );
	assert.ok( m );
	assert.deepEqual( m.lint, [] );
	assert.ok( new Set( m.layers.map( ( l ) => l.role ) ).size >= 5 );

} );

test( '示范清单：D7 已启用，导出与 D1–D6 同一形状', async () => {

	const { DEMOS } = await imp( 'demo/engine/demos/index.js' );
	const D7 = DEMOS.find( ( x ) => x.id === 'D7' );
	assert.ok( D7 && ! D7.disabled );
	for ( const k of [ 'name', 'covers', 'style', 'recipes', 'cycle', 'camera', 'effectIds', 'groupMeta', 'preload', 'setup' ] ) assert.ok( k in D7, k );
	assert.equal( D7.covers, 'N10 N5 N1' );
	assert.deepEqual( Object.keys( D7.effectIds ), [ 'dash' ] );

} );

test( 'd7.budget.json：高亮 <= 8%、闪光 <= 1 次/秒（常规、连放、正午、像素 on / off）、没有 bloom 与发射器、overdraw 每档比 PC 上限至少留 1 层（high 5、med 4、low 3）、节奏在 N 窗里、像素格稳定（对齐开 <= 关 × 0.5）', () => {

	const f = join( ROOT, 'demo', 'engine', 'demos', 'd7.budget.json' );
	assert.ok( existsSync( f ), 'd7.budget.json 已导出' );
	const b = JSON.parse( readFileSync( f, 'utf8' ) );
	const m = b._meta.d7;
	for ( const cam of [ 'mid', 'close' ] ) for ( const tier of [ 'high', 'med', 'low' ] ) {

		const r = m.readings[ cam ][ tier ];
		assert.ok( r.peakBrightPct <= 8 && r.peakFlashesPerS <= 1 && r.alarms === 0, `${cam} ${tier}` );

	}

	assert.ok( Object.keys( m.flash_cases ).length >= 32 );
	for ( const k of [ 's3-off-normal-noon-close', 's3-off-normal-noon-mid', 's3-off-normal-mid' ] ) assert.ok( k in m.flash_cases, k );
	for ( const [ k, r ] of Object.entries( m.flash_cases ) ) {

		assert.ok( r.peakBrightPct <= 8 && r.alarms === 0 && r.simT >= 8, k );
		assert.ok( r.peakFlashesPerS <= 1, k );

	}

	const lim = { high: 5, med: 4, low: 3 };
	for ( const t of [ 'high', 'med', 'low' ] ) {

		for ( const v of Object.values( m.overdraw_by_cam[ t ] ) ) assert.ok( v.mid <= lim[ t ] - 1 && v.close <= lim[ t ] - 1, `overdraw ${t}` );
		const tm = m.timing[ t ];
		assert.ok( tm.home_s >= 1.4 && tm.home_s <= 2.3 && tm.sparks_s >= 0.28 && tm.sparks_s <= 0.9 );
		assert.ok( Math.abs( tm.sweep_s - 0.06 ) <= 1 / 30 + 1e-6 && Math.abs( tm.hold_s - 0.06 ) <= 1 / 30 + 1e-6 );
		assert.ok( tm.sweep_states.length >= 2 && tm.empty_steps === 0 && tm.hitstop_hidden === 0 && tm.stake_kick_max > 0.02, t );
		assert.equal( tm.ghost_max, t === 'low' ? 3 : 5 );

	}

	const fx = Object.fromEntries( b.effects.map( ( e ) => [ e.id, e ] ) );
	assert.deepEqual( fx[ 'D7-dash' ].flash_times_ms, [ 467 ] );
	assert.equal( fx[ 'D7-dash' ].emitters, 0 );
	assert.equal( fx[ 'D7-dash' ].post_passes, 0 );
	for ( const cam of [ 'mid', 'close' ] ) {

		const on = m.pixel_stability[ `snap-${cam}` ], off = m.pixel_stability[ `nosnap-${cam}` ];
		assert.ok( on.activeMax === 0 && off.activeMax === 0 && on.heroMoves === 0, `${cam} 干净窗口` );
		assert.ok( off.meanSwim > 0 && on.meanSwim <= 0.5 * off.meanSwim, cam );

	}

} );

test( '复审 P2 收口：正午残影比地面暗一截（读得出人形）且块平均亮度差在闪光跳变门槛以下；扬尘正午不近白、团心实心只有边缘抖动', () => {

	// 正午地面实测 sRGB 约 #968f7c（相对亮度约 0.27）
	const ground = PC.relLum( 0x968f7c );
	const ramp = X08.GHOST_RAMP;
	const lvl = X08.GHOST_LEVEL + X08.GHOST_NOON_LIFT; // 最新一个的躯干档位（正午）
	const torso = PC.relLum( ramp[ Math.min( ramp.length - 1, Math.floor( lvl + 0.5 ) ) ] );
	assert.ok( ground - torso >= 0.08, `躯干 ${torso} vs 地面 ${ground}` );
	assert.ok( ( ground - torso ) * PC.GHOST.coverNoon < 0.1, '块平均亮度差 < 闪光跳变门槛 0.10' );
	// 扬尘：正午受光档不近白（原来 #eee3c8 相对亮度约 0.76），两档都只比地面亮一截
	for ( const h of X08.DUST_COLORS.noon ) assert.ok( PC.relLum( h ) - ground > 0 && PC.relLum( h ) - ground < 0.2, h.toString( 16 ) );
	const [ a, b ] = X08.DUST_BAND;
	assert.ok( a > 0 && b > a && b < 1, '浓度高于上沿实心、低于下沿不画' );

} );
