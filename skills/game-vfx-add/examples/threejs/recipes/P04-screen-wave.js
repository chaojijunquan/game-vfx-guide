// P04 —— 屏幕冲击波（TSL 自写，算法移植 pmndrs ShockWaveEffect，Zlib；G4 §1.5 / R9b）：配方一侧的「波源登记」
//
// 着色在 post.js 的输出 shader 里（buildPipeline( …, { screenWave: true } )，不加 pass、三档都能开）。这里管：
//   - 每个 Director 一份波源表（ScreenWaveBus）：配方实例出场时 add(自己)、回池时 remove(自己)；没有模块级共享 uniform，
//     几个实例同时在场时各自一道波（最新的两道进管线的两个槽），互不覆盖
//   - 管线每次 render() 调读值函数：按相机把每道波的波心投到屏幕上，算出「屏幕偏移 → 地面坐标 ÷ 归一化半径」的 2 × 2 矩阵
//     （波心两侧各 ± norm 米的投影取平均：透视下近大远小折中成一个椭圆）
//   - 减动模式（Director.reducedMotion）幅度 × DISTORTION_REDUCED_GAIN；波心在相机背后、或投影退化时这道波不画
// 用法：bindScreenWave( pipe, director )（管线重建后要再调一次）。波源对象要有 waveLive()、waveCenter（Vector3，世界坐标）、
//       waveTime（秒，从冲击那一刻起）、waveNorm（米：波的距离单位）、waveBorn（出生步号，排序用）。
import { Vector3 } from 'three/webgpu';
import { DISTORTION_REDUCED_GAIN } from '../distortion.js';
import { SCREEN_WAVE_SLOTS } from '../post.js';
import { waveState, wavePeakOffset } from './slam-core.js';

const BUS = new WeakMap();
const _c = new Vector3(), _a = new Vector3(), _b = new Vector3(), _v = new Vector3();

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

function toScreen( camera, p, aspect, out ) {

	_v.copy( p ).project( camera );
	out.x = ( ( _v.x + 1 ) * 0.5 ) * aspect;
	out.y = ( 1 - _v.y ) * 0.5;
	return out;

}

/**
 * 波心 center（世界）、归一化半径 norm（米）→ { cx, cy（screenUV，y 向下）, m: [a, b, c, d] }：地面坐标 ÷ norm = (a·qx + b·qy, c·qx + d·qy)，
 * q = (screenUV − c) × (纵横比, 1)。波心在相机背后、或投影退化（几乎平视）时返回 null。
 */
export function screenWaveParams( camera, aspect, center, norm ) {

	_v.copy( center ).applyMatrix4( camera.matrixWorldInverse );
	if ( _v.z > - camera.near ) return null; // 在相机背后
	const c0 = toScreen( camera, center, aspect, { x: 0, y: 0 } );
	const ex = { x: 0, y: 0 }, ez = { x: 0, y: 0 };
	const xp = toScreen( camera, _a.copy( center ).add( _c.set( norm, 0, 0 ) ), aspect, { x: 0, y: 0 } );
	const xm = toScreen( camera, _b.copy( center ).sub( _c ), aspect, { x: 0, y: 0 } );
	ex.x = ( xp.x - xm.x ) * 0.5; ex.y = ( xp.y - xm.y ) * 0.5;
	const zp = toScreen( camera, _a.copy( center ).add( _c.set( 0, 0, norm ) ), aspect, { x: 0, y: 0 } );
	const zm = toScreen( camera, _b.copy( center ).sub( _c ), aspect, { x: 0, y: 0 } );
	ez.x = ( zp.x - zm.x ) * 0.5; ez.y = ( zp.y - zm.y ) * 0.5;
	const det = ex.x * ez.y - ez.x * ex.y;
	if ( ! ( Math.abs( det ) > 1e-6 ) ) return null;
	return { cx: c0.x / aspect, cy: c0.y, m: [ ez.y / det, - ez.x / det, - ex.y / det, ex.x / det ] };

}
