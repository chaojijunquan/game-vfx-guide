// D11 流体火球 + 爆燃单测（FLUID-DESIGN v1.6 §14.3，ART-D11）
// 覆盖：D1 节拍一致、沿速度坐标系与迎面退化、起步斜坡、先 release 头再 acquire 爆燃与预算退路、
//       世界系 copyFrom 仿射重采样与速度换基、0.12 s 膨胀冲量、闪光闸与暗画、光源无缝交接、
//       尾端世界系接力烟团与同源烟色、纯显示开关隔离、三档显存与 pass 预算、源码契约与镜像一致性。
// 运行：node --test tests/engine/d11.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { registerHooks } from 'node:module';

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

const coreUrl = pathToFileURL( join( ROOT, 'code/threejs/recipes/fireball-core.js' ) ).href;
const fluidCoreUrl = pathToFileURL( join( ROOT, 'code/threejs/fluid/fluid-core.js' ) ).href;
const fluidCpuUrl = pathToFileURL( join( ROOT, 'code/threejs/fluid/fluid-cpu.js' ) ).href;

test( '1. D11 节拍与 D1 一致：chargeTime 0.7 s、18 m/s、cycle 3.6 s、hitTime 同式实算', async () => {

	const C = await import( coreUrl );
	assert.equal( C.D11_BEATS.chargeTime, 0.7 );
	assert.equal( C.D11_BEATS.speed, 18 );
	assert.equal( C.D11_BEATS.cycle, 3.6 );
	assert.equal( C.D11_BEATS.expandS, 0.12 );
	assert.equal( C.D11_BEATS.blastLife, 2.3 );
	const hand = [ - 3.7, 1.45, 0.3 ];
	const tgt = [ 3.95, 1.25, 0.0 ];
	const dist = Math.hypot( tgt[ 0 ] - hand[ 0 ], tgt[ 1 ] - hand[ 1 ], tgt[ 2 ] - hand[ 2 ] );
	const expected = 0.7 + dist / 18;
	assert.ok( Math.abs( C.computeHitTime( hand, tgt ) - expected ) < 1e-9 );
	assert.equal( C.blastPhase( 0.05 ), 'expand' );
	assert.equal( C.blastPhase( 0.45 ), 'roll' );
	assert.equal( C.blastPhase( 1.5 ), 'rise' );
	assert.equal( C.blastPhase( 2.35 ), 'done' );

} );

test( '2. 沿速度坐标系 velocityBasis：侧飞正交右手系，迎面 |v⊥| < 0.25|v| 回落屏幕竖直并缩短 F', async () => {

	const C = await import( coreUrl );
	const dot = ( a, b ) => a[ 0 ] * b[ 0 ] + a[ 1 ] * b[ 1 ] + a[ 2 ] * b[ 2 ];
	const len = ( a ) => Math.hypot( a[ 0 ], a[ 1 ], a[ 2 ] );
	const cross = ( a, b ) => [ a[ 1 ] * b[ 2 ] - a[ 2 ] * b[ 1 ], a[ 2 ] * b[ 0 ] - a[ 0 ] * b[ 2 ], a[ 0 ] * b[ 1 ] - a[ 1 ] * b[ 0 ] ];

	// 侧面视角：火球沿 +X 飞、相机在 +Z
	const side = C.velocityBasis( [ 18, 0, 0 ], [ 0, 2.3, 8.6 ], [ 0, 1.35, 0.15 ] );
	assert.ok( ! side.headOn );
	assert.equal( side.motionScale, 1 );
	assert.ok( Math.abs( len( side.T ) - 1 ) < 1e-6 );
	assert.ok( Math.abs( len( side.B ) - 1 ) < 1e-6 );
	assert.ok( Math.abs( len( side.N ) - 1 ) < 1e-6 );
	assert.ok( Math.abs( dot( side.T, side.B ) ) < 1e-6 );
	assert.ok( dot( cross( side.T, side.B ), side.N ) > 0.999, '必须是右手系 T × B = N' );
	assert.ok( side.T[ 0 ] > 0.99, '侧飞长轴 T 指向 +X 速度方向' );
	assert.ok( side.B[ 1 ] > 0.95, '侧飞短轴 B 接近世界上' );

	// 迎面视角（cam=fps）：火球几乎正对/背离相机飞行
	const fps = C.velocityBasis( [ 18, - 0.4, - 0.5 ], [ - 4.3, 1.6, 0.2 ], [ 0.5, 1.35, 0.12 ] );
	assert.equal( fps.headOn, true );
	assert.ok( fps.perpRatio < 0.25 );
	assert.ok( Math.abs( fps.motionScale - fps.perpRatio ) < 1e-6, '迎面 F 按 |v⊥|/|v| 缩小' );
	assert.ok( fps.T[ 1 ] > 0.9, '迎面退化时 L 回落到世界上在屏幕的投影' );
	assert.ok( dot( cross( fps.T, fps.B ), fps.N ) > 0.999 );

	// 静止蓄力
	const idle = C.velocityBasis( [ 0, 0, 0 ], [ 0, 2.3, 8.6 ], [ - 3.7, 1.45, 0.3 ], [ 1, 0, 0 ] );
	assert.equal( idle.motionScale, 0 );
	assert.ok( dot( cross( idle.T, idle.B ), idle.N ) > 0.999 );

} );

test( '3. 运动参照系起步 0.1 s 斜坡与上限 relMax 9', async () => {

	const C = await import( coreUrl );
	const FC = await import( fluidCoreUrl );
	assert.equal( C.D11_HEAD.frame.gain, 0.45 );
	assert.equal( C.D11_HEAD.frame.carry, 0.5 );
	assert.equal( C.D11_HEAD.frame.relMax, 9 );
	assert.equal( C.launchRamp( 0 ), 0 );
	assert.ok( Math.abs( C.launchRamp( 0.05 ) - 0.5 ) < 1e-6 );
	assert.equal( C.launchRamp( 0.1 ), 1 );
	assert.equal( C.launchRamp( 0.25 ), 1 );
	const fv = FC.frameVelocities( [ 0, 0, 0 ], [ 18, 0, 0 ], [ 1, 0, 0 ], [ 0, 1, 0 ], C.D11_HEAD.frame );
	assert.ok( Math.abs( fv.Fe[ 0 ] - 8.1 ) < 1e-6 );
	assert.ok( Math.abs( fv.Fe[ 0 ] ) <= C.D11_HEAD.frame.relMax );

} );

test( '4. 先 release 头再 acquire 爆燃，三档 pass 预算与池满/预算满退路契约', async () => {

	const C = await import( coreUrl );
	const FC = await import( fluidCoreUrl );
	const { CpuSimCore } = await import( fluidCpuUrl );

	assert.equal( C.D11_HEAD.maxPool, 2 );
	assert.equal( C.D11_BLAST.maxPool, 1 );
	assert.equal( C.D11_HEAD.regrant, 'never' );
	assert.equal( C.D11_BLAST.regrant, 'never' );
	// 头三档皆 60 Hz，low Jacobi 减半且不低于 low 下限 4
	assert.equal( C.D11_HEAD.tiers.high.hz, 60 );
	assert.equal( C.D11_HEAD.tiers.med.hz, 60 );
	assert.equal( C.D11_HEAD.tiers.low.hz, 60 );
	assert.ok( C.D11_HEAD.tiers.low.jacobi >= FC.FLUID_TIERS.low.jacobiMin );
	assert.ok( C.D11_HEAD.tiers.low.jacobi < FC.FLUID_TIERS.low.jacobi );

	for ( const tier of [ 'high', 'med', 'low' ] ) {

		const dir = { tier };
		const mkHead = () => {

			const s = new CpuSimCore( {
				size: C.D11_HEAD.size, mode: 'velocity', boundary: C.D11_HEAD.boundary,
				channels: 'fire', regrant: 'never', tier, director: dir,
				high: C.D11_HEAD.tiers.high, med: C.D11_HEAD.tiers.med, low: C.D11_HEAD.tiers.low
			} );
			s.passBudget = true; // 模拟 GPU pass 预算登记
			return s;

		};
		const mkBlast = () => {

			const s = new CpuSimCore( {
				size: C.D11_BLAST.size, mode: 'fixed', boundary: C.D11_BLAST.boundary,
				channels: 'fire', regrant: 'never', tier, director: dir,
				high: C.D11_BLAST.tiers.high, med: C.D11_BLAST.tiers.med, low: C.D11_BLAST.tiers.low
			} );
			s.passBudget = true;
			return s;

		};

		const h1 = mkHead(), h2 = mkHead(), b1 = mkBlast(), b2 = mkBlast();
		const rH1 = h1.acquire();
		assert.equal( rH1.ok, true );
		// 交接：先 release 头再 acquire 爆燃
		h1.release();
		const rB1 = b1.acquire();
		assert.equal( rB1.ok, true, `${tier} 先 release 头后 acquire 爆燃必须成功` );
		// 连放：第二发头与第一发爆燃同屏
		const rH2 = h2.acquire();
		assert.equal( rH2.ok, true, `${tier} 头 + 爆燃同屏必须放得下预算` );
		const reg = FC.fluidRegistry( dir );
		assert.ok( reg.used( tier ) <= FC.FLUID_TIERS[ tier ].stepPassBudget, `${tier} used ${reg.used( tier )} > budget` );
		// 第三个流体应被预算拒绝 → 触发 D1 图集退路
		const rB2 = b2.acquire();
		assert.equal( rB2.ok, false, `${tier} 第三个流体超出步预算应拒绝` );
		assert.equal( rB2.reason, 'budget' );
		h2.release(); b1.release(); b2.release();

	}

} );

test( '5. 世界系 copyFrom 仿射重采样（含旋转与速度换基）：总量差 ≤ 5%、质心误差 ≤ 1 格、速度方向守恒', async () => {

	const C = await import( coreUrl );
	const { CpuSimCore } = await import( fluidCpuUrl );

	const head = new CpuSimCore( {
		size: C.D11_HEAD.size, mode: 'velocity', anchor: C.D11_HEAD.anchor,
		boundary: C.D11_HEAD.boundary, channels: 'fire', tier: 'med',
		high: C.D11_HEAD.tiers.high, med: C.D11_HEAD.tiers.med, low: C.D11_HEAD.tiers.low
	} );
	const blast = new CpuSimCore( {
		size: C.D11_BLAST.size, mode: 'fixed', anchor: [ 0.5, 0 ],
		boundary: C.D11_BLAST.boundary, channels: 'fire', tier: 'med',
		high: C.D11_BLAST.tiers.high, med: C.D11_BLAST.tiers.med, low: C.D11_BLAST.tiers.low
	} );

	// 头面片绕 Z 倾 25°，火团在世界 (3.95, 1.25, 0)
	const ang = 25 * Math.PI / 180;
	const hT = [ Math.cos( ang ), Math.sin( ang ), 0 ];
	const hB = [ - Math.sin( ang ), Math.cos( ang ), 0 ];
	const hitW = [ 3.95, 1.25, 0 ];
	const [ hW, hH ] = C.D11_HEAD.size;
	const hOrigin = [
		hitW[ 0 ] - hT[ 0 ] * ( hW * 0.75 ) - hB[ 0 ] * ( hH * 0.5 ),
		hitW[ 1 ] - hT[ 1 ] * ( hW * 0.75 ) - hB[ 1 ] * ( hH * 0.5 ),
		hitW[ 2 ] - hT[ 2 ] * ( hW * 0.75 ) - hB[ 2 ] * ( hH * 0.5 )
	];
	head.setFrame( { origin: hOrigin, T: hT, B: hB, N: [ 0, 0, 1 ], up: [ 0, 1, 0 ] } );

	// 爆燃面片正立，底边在地面 y = 0
	const [ bW ] = C.D11_BLAST.size;
	const bOrigin = [ hitW[ 0 ] - bW * 0.5, 0, hitW[ 2 ] ];
	blast.setFrame( { origin: bOrigin, T: [ 1, 0, 0 ], B: [ 0, 1, 0 ], N: [ 0, 0, 1 ], up: [ 0, 1, 0 ] } );

	head.acquire();
	blast.acquire();
	head.reset( 7 );
	head.init( {
		project: false,
		velocity: ( x, y ) => Math.hypot( x, y ) < 0.45 ? [ 4.0, 0.0 ] : [ 0, 0 ],
		state: ( x, y ) => {

			const r = Math.hypot( x + 0.15, y );
			const w = Math.max( 0, 1 - r / 0.35 );
			return [ w * w * 2.2, w * 1.5, w * 0.4, 0 ];

		}
	} );
	blast.reset( 7 );
	blast.copyFrom( head, { map: 'world' } );

	const stats = async ( sim ) => {

		const g = sim.grid() || sim.g || sim.gridFor(), ds = g.dx / g.k, f = sim.frame;
		const stArr = await sim.probe( 'state' );
		const velArr = await sim.probe( 'velocity' );
		let sum = 0, wx = 0, wy = 0, vx = 0, vy = 0, vw = 0;
		for ( let J = 0; J < g.sy; J ++ ) for ( let I = 0; I < g.sx; I ++ ) {

			const T = stArr[ ( J * g.sx + I ) * 4 ];
			if ( T <= 1e-4 ) continue;
			const lx = ( I + 0.5 ) * ds, ly = ( J + 0.5 ) * ds;
			const x = f.origin[ 0 ] + lx * f.T[ 0 ] + ly * f.B[ 0 ];
			const y = f.origin[ 1 ] + lx * f.T[ 1 ] + ly * f.B[ 1 ];
			const area = ds * ds;
			sum += T * area; wx += T * area * x; wy += T * area * y;

		}

		const vStride = velArr.length / ( g.nx * g.ny );
		for ( let j = 0; j < g.ny; j ++ ) for ( let i = 0; i < g.nx; i ++ ) {

			const u = velArr[ ( j * g.nx + i ) * vStride ], v = velArr[ ( j * g.nx + i ) * vStride + 1 ];
			const m = Math.hypot( u, v );
			if ( m < 0.2 ) continue;
			vx += u * f.T[ 0 ] + v * f.B[ 0 ];
			vy += u * f.T[ 1 ] + v * f.B[ 1 ];
			vw += 1;

		}

		return { sum, cx: wx / sum, cy: wy / sum, vAng: Math.atan2( vy / Math.max( vw, 1 ), vx / Math.max( vw, 1 ) ) };

	};

	const sH = await stats( head ), sB = await stats( blast );
	assert.ok( sH.sum > 0.05 && sB.sum > 0.05, `sH.sum=${sH.sum}, sB.sum=${sB.sum}` );
	const relDiff = Math.abs( sB.sum - sH.sum ) / sH.sum;
	assert.ok( relDiff <= 0.05, `总量相对差 ${relDiff} > 5%` );
	const centErr = Math.hypot( sB.cx - sH.cx, sB.cy - sH.cy );
	const bg = blast.grid() || blast.g || blast.gridFor();
	assert.ok( centErr <= bg.dx, `世界质心误差 ${centErr} m > 1 格 (${bg.dx} m)` );
	const angDiffDeg = Math.abs( sB.vAng - sH.vAng ) * 180 / Math.PI;
	assert.ok( angDiffDeg < 3.0, `速度换基角度差 ${angDiffDeg}° 过大` );

} );

test( '6. 0.12 s 膨胀冲量曲线、贴地 wall 边界与三档显存 ≤ 85%（含双头 + 单爆燃池上限）', async () => {

	const C = await import( coreUrl );
	const FC = await import( fluidCoreUrl );

	const imp0 = C.blastImpulseAt( 0.0 );
	const impMid = C.blastImpulseAt( 0.06 );
	const impEnd = C.blastImpulseAt( 0.15 );
	assert.ok( imp0 && imp0.expand === 6 && imp0.fuel === 5 && imp0.heat === 3 && imp0.radius === 0.5 );
	assert.ok( impMid && impMid.expand > 0 && impMid.expand <= 6 );
	assert.equal( impEnd, null );
	assert.equal( C.D11_BLAST.boundary.bottom, 'wall' );
	assert.equal( C.D11_BLAST.boundary.left, 'open' );
	assert.equal( C.D11_BLAST.boundary.right, 'open' );
	assert.equal( C.D11_BLAST.boundary.top, 'open' );
	assert.deepEqual( C.D11_HEAD.boundary, { left: 'open', right: 'open', top: 'open', bottom: 'open' } );

	// 三档显存严格递减且 ≤ 85% 上限（即使 2 头 + 1 爆燃全满）
	const singleKB = {};
	const poolKB = {};
	for ( const tier of [ 'high', 'med', 'low' ] ) {

		const gh = FC.gridFor( C.D11_HEAD.size, tier, C.D11_HEAD.tiers[ tier ] );
		const gb = FC.gridFor( C.D11_BLAST.size, tier, C.D11_BLAST.tiers[ tier ] );
		const curl = FC.FLUID_TIERS[ tier ].curl;
		const kh = FC.vramKB( gh, { curl, baked: false, probe: true } );
		const kb = FC.vramKB( gb, { curl, baked: false, probe: true } );
		singleKB[ tier ] = kh + kb;
		poolKB[ tier ] = kh * C.D11_HEAD.maxPool + kb * C.D11_BLAST.maxPool;
		assert.ok( poolKB[ tier ] <= FC.FLUID_TIERS[ tier ].vramCapKB, `${tier} 满池显存 ${poolKB[ tier ].toFixed( 1 )} KB > ${FC.FLUID_TIERS[ tier ].vramCapKB} KB` );

	}

	assert.ok( singleKB.high > singleKB.med && singleKB.med > singleKB.low, '三档显存必须严格递减' );

} );

test( '7. FireballFlashGate 闪光闸（1+1 段、1.1 s 窗最多 2 段、时间倒退清空）与光源交接不掉暗', async () => {

	const C = await import( coreUrl );
	const gate = new C.FireballFlashGate();
	const hitOffset = 1.125;

	// 第一发放行
	assert.equal( gate.admits( 0, hitOffset ), true );
	gate.grant( 0, hitOffset );

	// 0.3 s 连放：第二发与第一发挤在 1.1 s 窗内 → 必须拒绝（暗画）
	assert.equal( gate.admits( 0.3, hitOffset ), false );
	assert.equal( gate.admits( 0.6, hitOffset ), false );
	assert.ok( C.D11_DIM.fire > 0.25 && C.D11_DIM.fire < 0.7, '被拒一发必须暗画而非隐身' );

	// 隔开 > 2.2 s 后放行
	assert.equal( gate.admits( 3.0, hitOffset ), true );
	gate.grant( 3.0, hitOffset );

	// 时间倒退（seek / reset）必须自动清空
	assert.equal( gate.admits( 0, hitOffset ), true );

	// 光源交接：命中帧光强不得低于头光
	const hLight = C.handoffLightIntensity( 4.2, 6.5, 1.0, 0 );
	assert.ok( hLight >= 4.2 );
	const hLightNoon = C.handoffLightIntensity( 2.0, 6.5, 1.0, 1 );
	assert.ok( hLightNoon >= 2.0 && hLightNoon < hLight );

} );

test( '8. 尾端世界系接力烟团：仅从 exits() 出生、确定性限流、过带淡入、同源烟色 SMOKE_LOOK', async () => {

	const C = await import( coreUrl );
	const FC = await import( fluidCoreUrl );

	const r1 = new C.FireballRelayThrottle( 'high' );
	const r2 = new C.FireballRelayThrottle( 'high' );
	const ev = { world: [ 1.2, 1.3, 0.1 ], velocity: [ - 2.0, 0.4, 0.0 ], edge: 'left', soot: 0.6, age: 0.2, serial: 1 };
	let p1 = null, p2 = null;
	for ( let i = 0; i < 6; i ++ ) {

		r1.stepTime( 1 / 60 );
		r2.stepTime( 1 / 60 );
		p1 = p1 || r1.consume( ev, 0.48, [ - 1, 0, 0 ], 4.0 );
		p2 = p2 || r2.consume( ev, 0.48, [ - 1, 0, 0 ], 4.0 );

	}

	assert.ok( p1 && p2, '应从出口事件生成接力烟团' );
	assert.deepEqual( p1, p2, '接力烟团必须 100% 确定性' );
	assert.ok( p1.fadeInS >= 0.1 && p1.fadeInS <= 0.4, `fadeInS ${p1.fadeInS} 须在 [0.1, 0.4]` );
	assert.ok( p1.density > 0 );

	// 尾端接力烟团频率、尺寸与密度契约（P1-3：连续轻烟带，拒绝 2.45 m 孤立大棉球与高密脏灰斑）
	assert.ok( C.D11_HEAD.tiers.high.relayRate >= 12, `high relayRate ${C.D11_HEAD.tiers.high.relayRate} 须 ≥ 12/s` );
	assert.ok( C.D11_HEAD.tiers.high.relayRate > C.D11_HEAD.tiers.med.relayRate && C.D11_HEAD.tiers.med.relayRate > C.D11_HEAD.tiers.low.relayRate );
	assert.ok( p1.size >= 1.25 && p1.size <= 1.85, `接力烟团起始尺寸 ${p1.size} 应在 [1.25, 1.85] m` );
	assert.ok( p1.density >= 0.45 && p1.density <= 0.96, `接力烟团密度 ${p1.density} 应在 [0.45, 0.96] 防正午脏灰斑` );
	let flightEmits = 0;
	const rFlight = new C.FireballRelayThrottle( 'high' );
	for ( let i = 0; i < 26; i ++ ) {

		rFlight.stepTime( 1 / 60 );
		if ( rFlight.consume( ev, 0.768, [ - 1, 0, 0 ], 6.0 ) ) flightEmits ++;

	}

	assert.ok( flightEmits >= 5, `0.42 s 飞行期 high 档至少应产出 5 团连续接力烟，实得 ${flightEmits}` );

	// 烟色同源：smokeShadeCpu 与核心 SMOKE_LOOK 一致
	const sh = FC.smokeShadeCpu( { density: p1.density, up: [ 0, 1 ], fireLight: 0.05, ambient: { color: [ 0.3, 0.32, 0.36 ], noon: 0 } } );
	assert.ok( sh[ 3 ] > 0 && sh[ 0 ] >= 0 && sh[ 0 ] <= 1 );

} );

test( '9. 纯显示层开关 parseD11Layers / d11LayerVisible 与源码契约（禁 ../../、onTier、swapMaterial、无 placeholder）', () => {

	const coreSrc = readFileSync( join( ROOT, 'code/threejs/recipes/fireball-core.js' ), 'utf8' );
	assert.ok( ! /from\s+['"]three/.test( coreSrc ), 'fireball-core.js 严禁 import three' );

	for ( const rel of [
		'code/threejs/recipes/fireball-core.js',
		'code/threejs/recipes/F03-fluid-fireball.js',
		'code/threejs/recipes/F04-fluid-blast.js'
	] ) {

		const abs = join( ROOT, rel );
		assert.ok( existsSync( abs ), `缺少 ${rel}` );
		const src = readFileSync( abs, 'utf8' );
		assert.ok( ! src.includes( '../../' ), `${rel} 严禁出现 ../../` );
		assert.ok( ! src.includes( '\r\n' ), `${rel} 必须纯 LF` );

	}

	const f03 = readFileSync( join( ROOT, 'code/threejs/recipes/F03-fluid-fireball.js' ), 'utf8' );
	const f04 = readFileSync( join( ROOT, 'code/threejs/recipes/F04-fluid-blast.js' ), 'utf8' );
	assert.ok( f03.includes( 'sim.setTier(' ) && f04.includes( 'sim.setTier(' ), 'onTier 必须调 sim.setTier' );
	assert.ok( f03.includes( 'swapMaterial(' ) && f04.includes( 'swapMaterial(' ), '运行中换材质必须走 slab.swapMaterial' );
	assert.ok( f03.includes( 'plume.exits()' ), 'F03 尾端接力烟团必须从 slab.plume.exits() 出生' );
	assert.ok( f03.includes( 'smokeShade' ), 'F03 接力烟团颜色必须走核心 smokeShade' );
	assert.ok( ! /\bconst\s+wantLow\s*=\s*true\b/.test( f04 ), 'F04 不得保留死分支 const wantLow = true（P2-3）' );
	assert.ok( f03.includes( 'requestFlash' ) || f04.includes( 'requestFlash' ), '高亮层必须走 requestFlash' );

	const d11Src = readFileSync( join( ROOT, 'demo/engine/demos/d11.js' ), 'utf8' );
	assert.ok( ! /\bplaceholder\s*:\s*true\b/.test( d11Src ), 'd11.js 真实现不得含 placeholder: true' );
	assert.ok( ! /\bdisabled\s*:\s*true\b/.test( d11Src ), 'd11.js 真实现不得含 disabled: true' );
	assert.ok( d11Src.includes( 'loadAtlasSet' ), 'd11.js preload 必须调 D1 图集 loadAtlasSet' );

	// 镜像逐字节一致检查
	for ( const name of [ 'fireball-core.js', 'F03-fluid-fireball.js', 'F04-fluid-blast.js' ] ) {

		const a = join( ROOT, 'code/threejs/recipes', name );
		const b = join( ROOT, 'skills/game-vfx-add/examples/threejs/recipes', name );
		assert.ok( existsSync( b ), `缺少镜像 ${name}` );
		assert.equal( readFileSync( a, 'utf8' ), readFileSync( b, 'utf8' ), `镜像 ${name} 与真源不一致` );

	}

} );

test( '10. d11.budget.json 存在且满足基本预算硬门槛', () => {

	const bp = join( ROOT, 'demo/engine/demos/d11.budget.json' );
	assert.ok( existsSync( bp ), '缺少 demo/engine/demos/d11.budget.json' );
	const data = JSON.parse( readFileSync( bp, 'utf8' ) );
	assert.ok( Array.isArray( data.effects ) && data.effects.length >= 1 );
	const e = data.effects[ 0 ];
	assert.ok( e.overdraw_layers <= 4, `high overdraw ${e.overdraw_layers} > 4` );
	assert.ok( e.texture_kb <= 3480, `high texture_kb ${e.texture_kb} > 3480` );
	assert.ok( e.bright_coverage_pct <= 8.0, `bright_coverage_pct ${e.bright_coverage_pct} > 8%` );

} );

test( '11. P1-1 对照车道 compareLaneConfig：同距同拍且屏幕投影零重叠（含爆燃高度）与公平尺度', async () => {

	const C = await import( coreUrl );
	assert.equal( typeof C.compareLaneConfig, 'function', 'fireball-core.js 必须导出 compareLaneConfig' );
	const from = [ - 3.7, 1.45, 0.3 ];
	const to = [ 3.95, 1.25, 0.0 ];
	const cfg = C.compareLaneConfig( from, to );
	const dist = ( a, b ) => Math.hypot( b[ 0 ] - a[ 0 ], b[ 1 ] - a[ 1 ], b[ 2 ] - a[ 2 ] );
	assert.ok( Math.abs( dist( cfg.d11From, cfg.d11To ) - dist( from, to ) ) < 1e-6, 'D11 对照飞行距离须不变' );
	assert.ok( Math.abs( dist( cfg.d1From, cfg.d1To ) - dist( from, to ) ) < 1e-6, 'D1 对照飞行距离须与 D11 一致' );
	assert.ok( Math.abs( cfg.d1To[ 2 ] - cfg.d11To[ 2 ] ) >= 4.0, '双车道深度分离须 ≥ 4.0 m' );

	// 用相同针孔投影校验 960×540 画面内 D11 爆燃底缘与 D1 爆燃顶缘零重叠
	const proj = ( pt ) => {

		const cam = cfg.camPos, tgt = cfg.camTarget;
		const sub = ( a, b ) => [ a[ 0 ] - b[ 0 ], a[ 1 ] - b[ 1 ], a[ 2 ] - b[ 2 ] ];
		const dot = ( a, b ) => a[ 0 ] * b[ 0 ] + a[ 1 ] * b[ 1 ] + a[ 2 ] * b[ 2 ];
		const cross = ( a, b ) => [ a[ 1 ] * b[ 2 ] - a[ 2 ] * b[ 1 ], a[ 2 ] * b[ 0 ] - a[ 0 ] * b[ 2 ], a[ 0 ] * b[ 1 ] - a[ 1 ] * b[ 0 ] ];
		const norm = ( a ) => { const l = Math.hypot( ...a ); return [ a[ 0 ] / l, a[ 1 ] / l, a[ 2 ] / l ]; };
		const fwd = norm( sub( tgt, cam ) );
		const right = norm( cross( fwd, [ 0, 1, 0 ] ) );
		const up = cross( right, fwd );
		const d = sub( pt, cam );
		const z = dot( d, fwd ), x = dot( d, right ), y = dot( d, up );
		const f = 1 / Math.tan( 20 * Math.PI / 180 );
		return [ ( ( x * f / ( 16 / 9 ) ) / z * 0.5 + 0.5 ) * 960, ( 0.5 - ( y * f ) / z * 0.5 ) * 540, z ];

	};

	const d11Bot = proj( [ cfg.d11To[ 0 ], 0.0, cfg.d11To[ 2 ] ] );
	const d1Top = proj( [ cfg.d1To[ 0 ], 2.5, cfg.d1To[ 2 ] ] );
	const d11Hit = proj( cfg.d11To );
	const d1Hit = proj( cfg.d1To );
	assert.ok( d1Top[ 1 ] - d11Bot[ 1 ] >= 15.0, `D1 顶缘 (${d1Top[ 1 ].toFixed( 1 )}) 须在 D11 底缘 (${d11Bot[ 1 ].toFixed( 1 )}) 下方至少 15 px` );
	assert.ok( d11Hit[ 2 ] / d1Hit[ 2 ] <= 1.35, `双车道投影深度比 ${( d11Hit[ 2 ] / d1Hit[ 2 ] ).toFixed( 2 )} 须 ≤ 1.35` );

} );

test( '12. P1-2 & P2-2 爆燃中央浮升热核、贴地对称外扩射流与 FluidBlastInstance.start 行为级 copyFrom 校验', async () => {

	const C = await import( coreUrl );
	const { FluidBlastInstance } = await import( pathToFileURL( join( ROOT, 'code/threejs/recipes/F04-fluid-blast.js' ) ).href );
	const { Vector3 } = await import( 'three/webgpu' );

	assert.equal( typeof C.blastCoreSourceAt, 'function', 'fireball-core.js 必须导出 blastCoreSourceAt' );
	assert.equal( typeof C.blastGroundJetsAt, 'function', 'fireball-core.js 必须导出 blastGroundJetsAt' );
	assert.ok( C.D11_BLAST.gain >= 0.23 && C.D11_BLAST.gain <= 0.36, `D11_BLAST.gain=${C.D11_BLAST.gain} 应在 [0.23, 0.36]` );

	const srcMid = C.blastCoreSourceAt( 0.35 );
	assert.ok( srcMid && srcMid.at[ 0 ] === 0 && srcMid.at[ 1 ] >= 0.70 && srcMid.at[ 1 ] <= 1.00, '0.20–0.65 s 须提供中央偏上热核源' );
	assert.ok( srcMid.velocity[ 1 ] > 0 && srcMid.heat > 0 && srcMid.fuel > 0, '中央热核源须带正向浮升与热/燃料' );
	assert.equal( C.blastCoreSourceAt( 0.85 ), null, '0.65 s 之后中央持续源须关闭以免拖慢收尾' );

	const jets = C.blastGroundJetsAt( 0.04 );
	assert.ok( Array.isArray( jets ) && jets.length === 2, '0–0.12 s 须有左右对称贴地外扩射流' );
	assert.ok( jets[ 0 ].at[ 1 ] <= 0.35 && jets[ 1 ].at[ 1 ] <= 0.35, '贴地射流高度须 ≤ 0.35 m' );
	assert.ok( jets[ 0 ].velocity[ 0 ] * jets[ 1 ].velocity[ 0 ] < 0 && Math.abs( jets[ 0 ].velocity[ 0 ] ) >= 3.5, '左右贴地射流须对称外推' );

	// 行为级校验 FluidBlastInstance.start() 真正以 { map: "world" } 调用 sim.copyFrom(headSim, ...)
	const calls = [];
	const fakeHead = { tag: 'head-sim' };
	const fakeUniform = ( v = 0 ) => ( { value: v } );
	const fakeVecUniform = () => ( { value: { set() {} } } );
	const fakeInst = Object.create( FluidBlastInstance.prototype );
	Object.assign( fakeInst, {
		def: { id: 'd11-blast' },
		director: {
			seed: 7, tier: 'high', reducedFlash: false,
			camera: { getWorldPosition( out ) { return out.set( 0, 2.3, 8.6 ); } },
			ambientLight() { return { lum: 0.13, cool: 0.65 }; },
			light() { return { peak: 1, light: { intensity: 1 } }; },
			releaseLight() {},
			defs: new Map()
		},
		group: { position: new Vector3(), quaternion: { identity() {} } },
		hitPos: new Vector3(),
		basePos: new Vector3(),
		slabPos: new Vector3(),
		lightPos: new Vector3(),
		sim: {
			acquire() { return { ok: true }; },
			active() { return true; },
			reset() {},
			copyFrom( src, opts ) { calls.push( { src, opts } ); },
			setAmbient() {}, setFrameMotion() {}, setSources() {}, impulse() {}, step() {}
		},
		slab: {
			mode: 'fixed', yaw: { yaw: 0 },
			T: new Vector3( 1, 0, 0 ), B: new Vector3( 0, 1, 0 ), N: new Vector3( 0, 0, 1 ),
			place() {}, orient() {}, swapMaterial() {}
		},
		mats: { uniforms: { front: fakeUniform( 0.1 ), groundY: fakeUniform( 0 ), ambientColor: fakeVecUniform(), noon: fakeUniform( 0 ), gain: fakeUniform( 0 ), hdrMax: fakeUniform( 2.6 ) } },
		uFade: fakeUniform( 1 ), uSmokeOn: fakeUniform( 1 ), uFireOn: fakeUniform( 1 ),
		ringU: { noon: fakeUniform( 0 ), seed: fakeUniform( 1 ), time: fakeUniform( 0 ), radius: fakeUniform( 0 ), width: fakeUniform( 0 ), warm: fakeUniform( 0 ), alpha: fakeUniform( 0 ) },
		coreU: { hdrMax: fakeUniform( 2.6 ), gain: fakeUniform( 1 ), seed: fakeUniform( 1 ), time: fakeUniform( 0 ), intensity: fakeUniform( 1 ), opacity: fakeUniform( 1 ) },
		fireMesh: { visible: false }, smokeMesh: { visible: false },
		ringMesh: { position: new Vector3(), visible: false },
		coreMesh: { matrix: { copy() {} }, matrixWorldNeedsUpdate: false, visible: false },
		embers: { ps: { emitter: { position: new Vector3(), visible: false } } }
	} );
	fakeInst.start( { position: new Vector3( 3.95, 1.25, 0 ), headSim: fakeHead, floorY: 0 } );
	assert.equal( calls.length, 1, 'FluidBlastInstance.start 必须实际调用 sim.copyFrom' );
	assert.equal( calls[ 0 ].src, fakeHead );
	assert.deepEqual( calls[ 0 ].opts, { map: 'world' } );

} );
