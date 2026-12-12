// P04 —— 屏幕冲击波（TSL 自写，算法移植 pmndrs ShockWaveEffect，Zlib；G4 §1.5 / R9b）：配方一侧的「波源登记」
//
// 着色在 post.js 的输出 shader 里（buildPipeline( …, { screenWave: true } )，不加 pass、三档都能开）。这里管：
//   - 每个 Director 一份波源表（ScreenWaveBus）：配方实例出场时 add(自己)、回池时 remove(自己)；没有模块级共享 uniform，
//     几个实例同时在场时各自一道波（最新的两道进管线的两个槽），互不覆盖
//   - 管线每次 render() 调读值函数：按相机把每道波的波心投到屏幕上，算出「屏幕偏移 → 地面坐标 ÷ 归一化半径」的 3 × 3 单应矩阵
//     （地平面到屏幕是一个射影变换，求逆就是精确的反投影；ART-D5-FIX 由 2 × 2 线性近似改来，近景透视强时波带不再偏离环前沿）
//   - 减动模式（Director.reducedMotion）幅度 × DISTORTION_REDUCED_GAIN；波心在相机背后、或投影退化时这道波不画
// 用法：bindScreenWave( pipe, director )（管线重建后要再调一次）。波源对象要有 waveLive()、waveCenter（Vector3，世界坐标）、
//       waveTime（秒，从冲击那一刻起）、waveNorm（米：波的距离单位）、waveBorn（出生步号，排序用）。
import { Vector3, Matrix3, Matrix4 } from 'three/webgpu';
import { DISTORTION_REDUCED_GAIN } from '../distortion.js';
import { SCREEN_WAVE_SLOTS } from '../post.js';
import { waveState, wavePeakOffset } from './slam-core.js';

const BUS = new WeakMap();
const _v = new Vector3(), _pv = new Matrix4(), _hs = new Matrix3();

export class ScreenWaveBus {

	constructor( director ) {

		this.director = director;
		this.sources = new Set();
		this.last = []; // 上一次 read() 的结果（读数用）

	}

	add( src ) {

		this.sources.add( src );

	}

	remove( src ) {

		this.sources.delete( src );

	}

	/** 这一刻在场的波（最新的在前），每道 { src, t, state, peak }。 */
	live() {

		const out = [];
		const gain = this.director.reducedMotion ? DISTORTION_REDUCED_GAIN : 1;
		for ( const s of this.sources ) {

			if ( ! s.waveLive() ) continue;
			const st = waveState( s.waveTime, gain );
			if ( st.live && st.amp > 0 ) out.push( { src: s, t: s.waveTime, state: st, peak: wavePeakOffset( s.waveTime, gain ) } );

		}

		out.sort( ( x, y ) => y.src.waveBorn - x.src.waveBorn );
		return out;

	}

	/** 管线读值函数：最多 SCREEN_WAVE_SLOTS 道波的屏幕参数（见 post.js _bindScreenWave）。 */
	read( camera ) {

		const res = [];
		const aspect = camera.aspect || 1;
		camera.updateMatrixWorld();
		for ( const w of this.live() ) {

			if ( res.length >= SCREEN_WAVE_SLOTS ) break;
			const p = screenWaveParams( camera, aspect, w.src.waveCenter, w.src.waveNorm );
			if ( ! p ) continue;
			res.push( Object.assign( p, { radius: w.state.radius, waveSize: w.state.waveSize, amp: w.state.amp, extent: w.state.extent, peak: w.peak } ) );

		}

		this.last = res;
		return res;

	}

}

/** 这个 Director 的波源表（没有就建）。 */
export function screenWaveBus( director ) {

	let b = BUS.get( director );
	if ( ! b ) {

		b = new ScreenWaveBus( director );
		BUS.set( director, b );

	}

	return b;

}

/** 把管线的 P04 读值函数接到这个 Director 的波源表上（管线没开 screenWave 时什么都不做）。返回是否接上。 */
export function bindScreenWave( pipe, director ) {

	if ( ! pipe || ! pipe.screenWave || typeof pipe._bindScreenWave !== 'function' ) return false;
	const bus = screenWaveBus( director );
	pipe._bindScreenWave( ( camera ) => bus.read( camera ) );
	return true;

}

/**
 * 波心 center（世界，地面上）、归一化半径 norm（米）→ { cx, cy（screenUV，y 向下）, h: [9 个数，按行] }：
 * (h0 · q̃, h1 · q̃) / (h2 · q̃) = 地面坐标 (Δx, Δz) ÷ norm，q̃ = ((screenUV − c) × (纵横比, 1), 1)。
 * 推导：地面点 X = center + norm · (gx, 0, gz) 的裁剪坐标 (x, y, w) = M · (gx, gz, 1)（M 的三列 = norm · PV 第 0 列、norm · PV 第 2 列、PV · (center, 1)
 * 的 x / y / w 行）；q = ((x / w + 1) / 2 · 纵横比 − cx · 纵横比, (1 − y / w) / 2 − cy) 是 (x, y, w) 的射影变换 A；h = (A · M)⁻¹。
 * 波心在相机背后、或退化（几乎平视）时返回 null。
 */
export function screenWaveParams( camera, aspect, center, norm ) {

	_v.copy( center ).applyMatrix4( camera.matrixWorldInverse );
	if ( _v.z > - camera.near ) return null; // 在相机背后
	const e = _pv.multiplyMatrices( camera.projectionMatrix, camera.matrixWorldInverse ).elements; // 列主序
	const row = ( r ) => [ norm * e[ r ], norm * e[ 8 + r ], e[ r ] * center.x + e[ 4 + r ] * center.y + e[ 8 + r ] * center.z + e[ 12 + r ] ];
	const X = row( 0 ), Y = row( 1 ), W = row( 3 );
	if ( ! ( W[ 2 ] > 1e-9 ) ) return null;
	const cx = ( X[ 2 ] / W[ 2 ] + 1 ) * 0.5, cy = ( 1 - Y[ 2 ] / W[ 2 ] ) * 0.5;
	// A：qx · w = (纵横比 / 2) · x + 纵横比 · (1 / 2 − cx) · w；qy · w = −y / 2 + (1 / 2 − cy) · w
	const ax = aspect * 0.5, bx = aspect * ( 0.5 - cx ), by = 0.5 - cy;
	const r0 = X.map( ( v, k ) => ax * v + bx * W[ k ] ), r1 = Y.map( ( v, k ) => - 0.5 * v + by * W[ k ] );
	_hs.set( r0[ 0 ], r0[ 1 ], r0[ 2 ], r1[ 0 ], r1[ 1 ], r1[ 2 ], W[ 0 ], W[ 1 ], W[ 2 ] );
	if ( ! ( Math.abs( _hs.determinant() ) > 1e-12 ) ) return null;
	const h = _hs.invert().elements; // 列主序 → 按行交出去
	const s = 1 / ( Math.abs( h[ 8 ] ) > 1e-12 ? h[ 8 ] : 1 ); // 整体缩放不改变单应，归一到 h22 = 1（数值稳一点）
	return { cx, cy, h: [ h[ 0 ] * s, h[ 3 ] * s, h[ 6 ] * s, h[ 1 ] * s, h[ 4 ] * s, h[ 7 ] * s, h[ 2 ] * s, h[ 5 ] * s, h[ 8 ] * s ] };

}
