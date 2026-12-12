// slam-core.js —— D5「落地冲击波」的纯逻辑与常数（不依赖 three，node 单测直接跑）
//
// 出处（都是自己重写，没有照搬代码）：
//   M13 地面冲击环：tslfx shape / impact（MIT，G4 R9a）—— 半径 t^0.5、粗细 1 → 0（easeOutCubic），重档 0.3–0.45 s
//   P04 屏幕冲击波：pmndrs postprocessing ShockWaveEffect（Zlib，G4 §1.5 / R9b）—— (1 − cos θ) / 2 环带推开 UV × 距离衰减，
//       amplitude 0.05、speed 3.5、waveSize 0.2、maxRadius 1。这里把「距离」换成地面上的距离（÷ 环的最大半径），扰动只落在地面环附近、
//       随透视压成椭圆，不是 pmndrs 那种以屏幕高为单位、一路扩到整屏的圆。
//       ART-D5-FIX：波心半径不再按 speed · t 线性走，改成跟着环前沿 ringRadius（t^0.5）—— 线性走时前 0.2 s 波落在坑里、不在前沿；
//       波带以环前沿为中心。amplitude 0.05 是名义上限，输出 shader 再按投影后的波带宽度逐像素限幅（post.js SCREEN_WAVE_FOLD），不会折叠
//   C09 地裂：Lightning-VFX generateCrackBranches（G2 §1.8 / R6）—— 4–7 条、分叉概率 0.72、深度 2，揭示 0.22 s、淡出 2.8 s；
//       粗细两遍（半宽 0.08 / 0.025）
//   碎石：同上（3–8 块、重力 18、寿命 1–2.2 s）；这里一次绘制多画几块小的
import { mulberry32 } from '../rng.js';

/** 节奏与尺寸（秒 / 米）。t = 0 是落地那一刻；实例在落地前 lead 秒出场（落点阴影收拢）。 */
export const SLAM = Object.freeze( {
	lead: 0.24,
	// N3 / M13：0.3–0.45 s。width1 >= 0.25 m（ART-D5-FIX：0.2 s 后不能收成一圈细线），收细的同时淡出（ringFade）
	ring: Object.freeze( { life: 0.42, radius: 2.5, width0: 0.62, width1: 0.26 } ),
	crown: Object.freeze( { life: 0.48, height: 0.42, rise: 0.06 } ),
	// P04（speed 是移植原值，只作记录：波心半径跟着环前沿走，见 waveState）
	wave: Object.freeze( { amplitude: 0.05, speed: 3.5, waveSize: 0.2, maxRadius: 1, norm: 2.5 } ),
	cracks: Object.freeze( { count: Object.freeze( [ 4, 7 ] ), branch: 0.72, depth: 2, length: Object.freeze( [ 1.2, 2.25 ] ), step: 0.11,
		halfWidth: Object.freeze( [ 0.025, 0.08 ] ), reveal: 0.22, hold: 0.34, fade: 2.8, extent: 2.5 } ),
	rocks: Object.freeze( { count: 14, gravity: 18, speed: Object.freeze( [ 3.4, 6.8 ] ), size: Object.freeze( [ 0.05, 0.12 ] ), life: Object.freeze( [ 1.0, 1.55 ] ),
		bounce: 0.32, friction: 0.55 } ),
	hit: Object.freeze( { power: 1.25, shake: 0.55, hitStop: 0.07 } ),
	duration: 3.36 // 实例回收（落地后）：地裂 0.22 揭示 + 0.34 停留 + 2.8 淡出 = 3.36 s
} );

/** 各档数量：碎石块数、粒子爆发基数（high 档；Director 再乘档位发射乘子）。low 不出扬尘（设计书 §3.2 D5 行）、不出竖直尘冠。 */
export const SLAM_TIERS = Object.freeze( {
	high: Object.freeze( { rocks: 14, dust: true, crown: true, crackTex: 256 } ),
	med: Object.freeze( { rocks: 10, dust: true, crown: true, crackTex: 256 } ),
	low: Object.freeze( { rocks: 6, dust: false, crown: false, crackTex: 128 } )
} );

export const slamTier = ( tier ) => SLAM_TIERS[ tier ] || SLAM_TIERS.high;

const clamp01 = ( x ) => Math.min( 1, Math.max( 0, x ) );
export const easeOutCubic = ( x ) => 1 - Math.pow( 1 - clamp01( x ), 3 );

/** 地面环前沿半径（米）：R · (t / life)^0.5（M13）。t < 0 为 0。 */
export function ringRadius( t, S = SLAM ) {

	return S.ring.radius * Math.sqrt( clamp01( t / S.ring.life ) );

}

/** 环带宽（米）：width0 → width1，按 easeOutCubic 收（tslfx shape 的粗细 1 → 0）。 */
export function ringWidth( t, S = SLAM ) {

	const R = S.ring;
	return R.width1 + ( R.width0 - R.width1 ) * ( 1 - easeOutCubic( t / R.life ) );

}

/** 环的透明度包络：落地第一帧就满（有分量），前 30% 寿命不动，之后边收细边淡（ART-D5-FIX：变细的同时淡出，不留一圈细线）。 */
export function ringFade( t, S = SLAM ) {

	const x = t / S.ring.life;
	if ( x < 0 || x >= 1 ) return 0;
	return 1 - Math.pow( clamp01( ( x - 0.3 ) / 0.7 ), 1.25 );

}

/** 竖直尘冠高度（米）与透明度：rise 秒冲到顶，之后塌下去、变淡。 */
export function crownShape( t, S = SLAM ) {

	const C = S.crown;
	if ( t < 0 || t >= C.life ) return { h: 0, a: 0 };
	const up = easeOutCubic( t / C.rise );
	const x = clamp01( ( t - C.rise ) / ( C.life - C.rise ) );
	return { h: C.height * up * ( 1 - 0.55 * x * x ), a: 1 - x * x * x };

}

/**
 * P04 屏幕冲击波的时间推进：波带 [radius, radius + waveSize] 以环前沿为中心（radius = ringRadius / norm − waveSize / 2），单位是「地面距离 ÷ norm」；
 * 和环同寿命（0.42 s），幅度跟环一起淡（ringFade）。衰减 decay(d) = max(extent − d², 0) / extent，extent = maxRadius + waveSize。
 * 返回 { radius, front（环前沿，同单位）, waveSize, amp, extent, live }；amp 已乘减动倍率 gain，是名义幅度（屏高单位）：
 * 输出 shader 还要按投影后的波带宽度逐像素限幅（post.js SCREEN_WAVE_FOLD），实际推开多少以实测为准（tests/browser/d5_wave_probe.py）。
 */
export function waveState( t, gain = 1, S = SLAM ) {

	const W = S.wave;
	const front = ringRadius( Math.max( 0, t ), S ) / W.norm;
	const radius = front - W.waveSize * 0.5;
	const extent = W.maxRadius + W.waveSize;
	const live = t >= 0 && t < S.ring.life;
	return { radius, front, waveSize: W.waveSize, amp: live ? W.amplitude * gain * ringFade( t, S ) : 0, extent, live };

}

/** 冲击波这一刻的名义最大幅度（屏高单位）：波带里 (1 − cos θ) / 2 × decay 的最大值 × amp。没算输出 shader 的折叠限幅，是上界；实测见 d5_wave_probe.py。 */
export function wavePeakOffset( t, gain = 1, S = SLAM ) {

	const w = waveState( t, gain, S );
	if ( ! w.live ) return 0;
	let best = 0;
	for ( let i = 1; i < 32; i ++ ) {

		const d = w.radius + w.waveSize * i / 32;
		if ( d <= 0 ) continue;
		const cs = ( 1 - Math.cos( ( d - w.radius ) * Math.PI * 2 / w.waveSize ) ) * 0.5;
		const decay = Math.max( w.extent - d * d, 0 ) / w.extent;
		best = Math.max( best, cs * decay * w.amp );

	}

	return best;

}

/** 冲击波整段能达到的最大幅度（同上，扫过整段寿命）。 */
export function waveMaxOffset( gain = 1, S = SLAM ) {

	let best = 0;
	for ( let t = 0; t < 0.6; t += 1 / 240 ) best = Math.max( best, wavePeakOffset( t, gain, S ) );
	return best;

}

/** 落地前的阴影（落点处）：半径从 0.95 收到 0.48 m，越来越浓（物体越来越近）。t ∈ [−lead, 0]。 */
export function shadowAt( t, S = SLAM ) {

	if ( t >= 0 ) return { r: 0.48, a: 0 };
	const x = clamp01( 1 + t / S.lead ); // 0 → 1
	return { r: 0.95 - 0.47 * x * x, a: 0.15 + 0.4 * x * x };

}

/**
 * 地裂的时间曲线（t 相对落地）：reveal 0 → 1（0.22 s，easeOutCubic）；fade 0 → 1（停留 hold 后 2.8 s）；heat 是裂缝刚张开时里面的余热（各点按到达时刻自己冷）。
 */
export function crackClock( t, S = SLAM ) {

	const C = S.cracks;
	return {
		reveal: t <= 0 ? 0 : easeOutCubic( t / C.reveal ),
		fade: clamp01( ( t - C.reveal - C.hold ) / C.fade )
	};

}

/**
 * C09 地裂布局（实例随机流 rng = () => [0, 1)）。4–7 条主裂纹从落点放射出去，每条是一串小步的随机游走（方向往原航向回拉），
 * 半宽从根部往梢部收；每条在 depth < 2 时以 0.72 的概率在 25–70% 处分出一条支裂（偏 0.45–0.95 rad、长 30–55%、半宽 × 0.55）。
 * 返回线段 [{ ax, az, bx, bz, da, db, wa, wb, level, id }]（米，相对落点；da / db 是从落点沿裂纹走过的路程，wa / wb 是两端半宽）和 maxDist。
 */
export function crackLayout( rng, S = SLAM ) {

	const C = S.cracks;
	const segs = [];
	let maxDist = 0, nextId = 0;
	const n = C.count[ 0 ] + Math.floor( rng() * ( C.count[ 1 ] - C.count[ 0 ] + 1 ) );
	const base = rng() * Math.PI * 2;
	const grow = ( x, z, a, len, depth, w0, d0 ) => {

		const id = ( nextId ++ ) % 16;
		const steps = Math.max( 3, Math.ceil( len / C.step ) );
		const head = a;
		let s = 0, px = x, pz = z;
		const branchAt = depth < C.depth && rng() < C.branch ? 0.25 + rng() * 0.45 : - 1;
		const side = rng() < 0.5 ? - 1 : 1;
		let branched = false;
		for ( let i = 0; i < steps; i ++ ) {

			// 方向：随机游走 ± 0.42 rad，往原航向回拉 35%（整条不会打卷）
			a += ( rng() - 0.5 ) * 0.84;
			a += ( head - a ) * 0.35;
			const step = ( len / steps ) * ( 0.75 + rng() * 0.5 );
			const nx = px + Math.cos( a ) * step, nz = pz + Math.sin( a ) * step;
			const u0 = s / len, u1 = Math.min( 1, ( s + step ) / len );
			// 半宽：根部 w0，梢部收到 12%，每步再抖 ± 20%（边缘宽窄不一）
			const wa = w0 * ( 1 - 0.88 * u0 );
			const wb = w0 * ( 1 - 0.88 * u1 ) * ( 0.8 + rng() * 0.4 );
			segs.push( { ax: px, az: pz, bx: nx, bz: nz, da: d0 + s, db: d0 + s + step, wa, wb, level: depth, id } );
			s += step;
			px = nx;
			pz = nz;
			if ( ! branched && branchAt >= 0 && s / len >= branchAt ) {

				branched = true;
				const ba = a + side * ( 0.45 + rng() * 0.5 );
				grow( px, pz, ba, len * ( 0.3 + rng() * 0.25 ), depth + 1, w0 * ( 1 - 0.88 * u1 ) * 0.55 + C.halfWidth[ 0 ] * 0.3, d0 + s );

			}

		}

		maxDist = Math.max( maxDist, d0 + s );

	};

	for ( let i = 0; i < n; i ++ ) {

		const a = base + ( i + ( rng() - 0.5 ) * 0.55 ) * Math.PI * 2 / n;
		const len = C.length[ 0 ] + rng() * ( C.length[ 1 ] - C.length[ 0 ] );
		// 主裂纹粗细不一：一半是粗的（0.08），一半偏细
		const w0 = C.halfWidth[ 1 ] * ( i % 2 === 0 ? 1 : 0.62 + rng() * 0.25 );
		// 从落点外 0.18 m 起（落点本身是凹坑）
		grow( Math.cos( a ) * 0.18, Math.sin( a ) * 0.18, a, len, 0, w0, 0.18 );

	}

	return { segs, maxDist, count: n };

}

/**
 * 把地裂光栅化成 size × size 的 RGBA 字节（覆盖落点周围 ±extent 米，行 0 在 z = −extent）。每个像素取「到裂纹中线的距离 ÷ 当地半宽」最小的那段：
 *   R = 距离比 f / 3（0 = 中线、1/3 = 裂纹边、1 = 离边两个半宽以外）· G = 到达路程 ÷ maxDist · B = 当地半宽 ÷ 0.08 · A = 裂纹编号 / 15
 * 只扫每段的包围盒（几毫秒）。out 可传进来复用。
 */
export function rasterizeCracks( layout, size, out = null, S = SLAM ) {

	const E = S.cracks.extent;
	const px = size / ( 2 * E ); // 像素 / 米
	const N = size * size;
	const best = new Float32Array( N ).fill( 3 );
	const data = out && out.length === N * 4 ? out : new Uint8Array( N * 4 );
	for ( let i = 0; i < N; i ++ ) {

		data[ i * 4 ] = 255;
		data[ i * 4 + 1 ] = 255;
		data[ i * 4 + 2 ] = 0;
		data[ i * 4 + 3 ] = 0;

	}

	const maxD = Math.max( 1e-6, layout.maxDist ), wMax = S.cracks.halfWidth[ 1 ];
	for ( const g of layout.segs ) {

		const pad = Math.max( g.wa, g.wb ) * 3 + 1.5 / px;
		const x0 = Math.max( 0, Math.floor( ( Math.min( g.ax, g.bx ) - pad + E ) * px ) ), x1 = Math.min( size - 1, Math.ceil( ( Math.max( g.ax, g.bx ) + pad + E ) * px ) );
		const z0 = Math.max( 0, Math.floor( ( Math.min( g.az, g.bz ) - pad + E ) * px ) ), z1 = Math.min( size - 1, Math.ceil( ( Math.max( g.az, g.bz ) + pad + E ) * px ) );
		const dx = g.bx - g.ax, dz = g.bz - g.az, L2 = dx * dx + dz * dz || 1e-9;
		for ( let j = z0; j <= z1; j ++ ) {

			const wz = ( j + 0.5 ) / px - E;
			for ( let i = x0; i <= x1; i ++ ) {

				const wx = ( i + 0.5 ) / px - E;
				const u = Math.min( 1, Math.max( 0, ( ( wx - g.ax ) * dx + ( wz - g.az ) * dz ) / L2 ) );
				const ex = g.ax + dx * u - wx, ez = g.az + dz * u - wz;
				const w = g.wa + ( g.wb - g.wa ) * u;
				const f = Math.sqrt( ex * ex + ez * ez ) / Math.max( w, 0.004 );
				const k = j * size + i;
				if ( f < best[ k ] ) {

					best[ k ] = f;
					data[ k * 4 ] = Math.round( Math.min( 1, f / 3 ) * 255 );
					data[ k * 4 + 1 ] = Math.round( Math.min( 1, ( g.da + ( g.db - g.da ) * u ) / maxD ) * 255 );
					data[ k * 4 + 2 ] = Math.round( Math.min( 1, w / wMax ) * 255 );
					data[ k * 4 + 3 ] = Math.round( g.id / 15 * 255 );

				}

			}

		}

	}

	return data;

}

/**
 * 碎石的种子（rng 来自实例随机流）：方向偏离竖直 35–75°，速度 3.4–6.8 m/s，尺寸、长宽比、自转各不相同。
 * 大块慢、小块快（速度差）。
 */
export function rockSeed( i, rng, S = SLAM ) {

	const R = S.rocks;
	const az = rng() * Math.PI * 2;
	const tilt = 0.6 + rng() * 0.7;
	const sz = R.size[ 0 ] + Math.pow( rng(), 1.6 ) * ( R.size[ 1 ] - R.size[ 0 ] );
	const big = ( sz - R.size[ 0 ] ) / ( R.size[ 1 ] - R.size[ 0 ] );
	const sp = ( R.speed[ 0 ] + rng() * ( R.speed[ 1 ] - R.speed[ 0 ] ) ) * ( 1.12 - 0.35 * big );
	return {
		x0: Math.cos( az ) * ( 0.22 + rng() * 0.38 ), z0: Math.sin( az ) * ( 0.22 + rng() * 0.38 ),
		vx: Math.cos( az ) * Math.sin( tilt ) * sp, vy: Math.cos( tilt ) * sp, vz: Math.sin( az ) * Math.sin( tilt ) * sp,
		size: sz, stretch: [ 0.8 + rng() * 0.6, 0.6 + rng() * 0.4, 0.8 + rng() * 0.5 ],
		spin: [ ( rng() - 0.5 ) * 22, ( rng() - 0.5 ) * 22, ( rng() - 0.5 ) * 22 ],
		life: R.life[ 0 ] + rng() * ( R.life[ 1 ] - R.life[ 0 ] ), delay: rng() * 0.06, k: i
	};

}

/**
 * 碎石位置（闭式解，相对落点，y 是离地高度）：抛物线落地后反弹一次（竖直速度 × bounce、水平 × friction），第二次落地后停住；
 * 寿命最后 22% 缩小消失。返回 { x, y, z, s（尺寸倍率 0..1）, rx, ry, rz（自转角）, live }。
 */
export function rockPose( r, t, S = SLAM ) {

	const R = S.rocks, g = R.gravity;
	const tt = t - r.delay;
	if ( tt < 0 ) return { x: r.x0, y: r.size * 0.5, z: r.z0, s: 0, rx: 0, ry: 0, rz: 0, live: true };
	if ( tt >= r.life ) return { x: 0, y: 0, z: 0, s: 0, rx: 0, ry: 0, rz: 0, live: false };
	const y0 = r.size * 0.5;
	const t1 = 2 * r.vy / g; // 从地面高度 y0 抛出、回到 y0 的时刻
	let x, y, z, spinK;
	if ( tt < t1 ) {

		x = r.x0 + r.vx * tt; z = r.z0 + r.vz * tt; y = y0 + r.vy * tt - 0.5 * g * tt * tt; spinK = tt;

	} else {

		const bx = r.x0 + r.vx * t1, bz = r.z0 + r.vz * t1;
		const vy2 = r.vy * R.bounce, vx2 = r.vx * R.friction, vz2 = r.vz * R.friction;
		const t2 = 2 * vy2 / g;
		const u = Math.min( tt - t1, t2 );
		x = bx + vx2 * u; z = bz + vz2 * u; y = y0 + vy2 * u - 0.5 * g * u * u;
		spinK = t1 + u * 0.5;

	}

	const s = 1 - clamp01( ( tt / r.life - 0.78 ) / 0.22 );
	return { x, y: Math.max( y0 * s, y ), z, s, rx: r.spin[ 0 ] * spinK, ry: r.spin[ 1 ] * spinK, rz: r.spin[ 2 ] * spinK, live: true };

}

/** 落点的小偏移（D5 示范：由 rng_vfx 取，半径 <= maxR 米）。 */
export function landingOffset( rng, maxR = 0.35 ) {

	const a = rng() * Math.PI * 2, r = Math.sqrt( rng() ) * maxR;
	return [ Math.cos( a ) * r, Math.sin( a ) * r ];

}

/** 单测与调试用：固定种子的随机流。 */
export const seededRng = ( seed ) => mulberry32( seed >>> 0 );
