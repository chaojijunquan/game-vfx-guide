// hitfeel-demo.js —— 打击感的「最小消费端」，只为演示 hit 事件接口
//
// 顿帧和震屏的时序、强度归 game-hit-feel 技能（game-hit-feel-brief / -add / -eval），这里只是把 Director 发出的
// hit 事件建议值接上：trauma² 震屏（trauma 衰减 1.5/s、约 12 Hz，ultra-elements camera.js 的参数）+ 慢放式顿帧
// （顿帧期间告诉 Director setHitStop(true)：核心层照常、火花冻结、环境 × 0.05）。
// ?hitfeel=off：事件照发，消费端把 shake 与 hitStop 当 0 处理，用来验证特效本体不靠顿帧撑着。
// 噪声用确定性正弦和（按模拟时间），不用 Math.random，所以同 seed 同 t 画面一致。
import { Quaternion, Vector3 } from 'three/webgpu';

const TAU = Math.PI * 2;

export class HitFeelDemo {

	constructor( { enabled = true, shake = true, maxOffset = 0.07, maxRollDeg = 1.6, decay = 1.5, freqHz = 12 } = {} ) {

		this.enabled = enabled;
		this.shake = shake;
		this.lockCamera = false;
		this.maxOffset = maxOffset;
		this.maxRoll = maxRollDeg * Math.PI / 180;
		this.decay = decay;
		this.freq = freqHz;
		this._q = new Quaternion();
		this._axis = new Vector3( 0, 0, 1 );
		this._right = new Vector3();
		this._up = new Vector3();
		this.reset();

	}

	reset() {

		this.trauma = 0;
		this.stopLeft = 0;
		this.hitStopActive = false;
		this.time = 0;
		this.lastHit = null;
		this.hits = 0;

	}

	/** Director 'hit' 事件回调。事件对象会被复用，这里拷出需要的字段。 */
	onHit( e ) {

		this.hits ++;
		this.lastHit = { t: +e.t.toFixed( 3 ), role: e.role, power: e.power, index: e.index, shake: +e.shake.toFixed( 3 ), hitStop: +e.hitStop.toFixed( 3 ), source: e.source };
		if ( ! this.enabled ) return;
		if ( this.shake ) this.trauma = Math.min( 1, this.trauma + e.shake );
		this.stopLeft = Math.max( this.stopLeft, e.hitStop );

	}

	/** 每个固定步调用（Director.onStep）。 */
	step( h ) {

		this.time += h;
		this.hitStopActive = this.stopLeft > 1e-9;
		if ( this.stopLeft > 0 ) this.stopLeft = Math.max( 0, this.stopLeft - h );
		this.trauma = Math.max( 0, this.trauma - this.decay * h );

	}

	_noise( t, a, b ) {

		return Math.sin( t * this.freq * TAU + a ) * 0.62 + Math.sin( t * this.freq * 1.618 * TAU + b ) * 0.38;

	}

	/** 渲染前把震屏偏移叠到相机基准姿态上。 */
	apply( camera, base ) {

		camera.position.copy( base.position );
		camera.quaternion.copy( base.quaternion );
		const s = this.enabled && this.shake && ! this.lockCamera ? this.trauma * this.trauma : 0;
		if ( s > 1e-6 ) {

			const t = this.time;
			this._right.set( 1, 0, 0 ).applyQuaternion( base.quaternion );
			this._up.set( 0, 1, 0 ).applyQuaternion( base.quaternion );
			camera.position.addScaledVector( this._right, this.maxOffset * s * this._noise( t, 0.3, 1.7 ) );
			camera.position.addScaledVector( this._up, this.maxOffset * s * this._noise( t, 2.1, 0.4 ) );
			this._q.setFromAxisAngle( this._axis, this.maxRoll * s * this._noise( t, 4.2, 2.9 ) );
			camera.quaternion.multiply( this._q );

		}

		camera.updateMatrixWorld( true );

	}

}
