// K05 —— compute 冲击击飞（three.js webgpu_compute_particles 的写法：instancedArray + compute + toAttribute，G4 §1.2）
//
// 一个实例一份：位置 / 速度 / 状态三块 storage 缓冲、两个 compute 节点（init 出生、step 积分）、一张实例化公告板（Sprite.count = N，一次绘制）。
//   init：在冲击中心 spawn 半径的环带里出生（不在爆炸芯里叠成一团），朝外的半球甩出去（方位均匀、仰角 0.12–1.25 rad、速度 speed 区间偏向慢的），寿命、尺寸各不相同；
//         随机数是 TSL hash(颗号 + 本实例的种子)，种子取实例随机流 → 同 seed 可重放
//   step：重力、阻尼、落地反弹一次（竖直 × bounce、水平 × friction），之后贴地滑停；寿命走完缩没
//   着色：hotShare 那一部分颗粒在头 hot 比例的寿命里是烧红的碎块（加光，亮度乘闪光放行系数 flash —— Director 限流掉的那一发不发亮），之后冷成暗土色碎屑；
//         其余一出生就是暗土色碎屑（预乘）
// 只在 high 档且 WebGPU 后端用（meteor-core.js useCompute；设计书 §3.2 D6 行）；其余档位、WebGL2 回退由配方换成 quarks 爆散。
// GPU 资源：缓冲、compute 节点、材质都按实例建，dispose() 释放；没有模块级共享的 uniform 或缓冲。
import { Sprite, SpriteNodeMaterial, Vector3, CustomBlending, AddEquation, OneFactor, OneMinusSrcAlphaFactor } from 'three/webgpu';
import { Fn, If, instancedArray, instanceIndex, uniform, hash, vec2, vec3, vec4, float, mix, max, min, sin, cos, exp, sqrt, smoothstep, uv, length, color, pow } from 'three/tsl';
import { KNOCKBACK } from './meteor-core.js';

export { KNOCKBACK };

export class ComputeKnockback {

	/**
	 * renderer：WebGPURenderer（要有 compute）；o：{ count = KNOCKBACK.count, hotColor, coolColor }。
	 * 建好后 mesh 交给配方 addMesh（进池、进 MRT、进 overdraw / 预算统计）。
	 */
	constructor( renderer, { count = KNOCKBACK.count, hotColor = 0xff8a3a, coolColor = 0x3a2a1e } = {} ) {

		const K = KNOCKBACK, N = count;
		this.renderer = renderer;
		this.count = N;
		this.pos = instancedArray( N, 'vec3' );
		this.vel = instancedArray( N, 'vec3' );
		this.info = instancedArray( N, 'vec4' ); // x 年龄、y 寿命、z 尺寸、w 是否已落地过
		this.U = {
			seed: uniform( 0 ), dt: uniform( 0 ), center: uniform( new Vector3() ), floorY: uniform( 0 ), scale: uniform( 1 ),
			flash: uniform( 1 ), lit: uniform( 0.5 )
		};
		const U = this.U, pos = this.pos, vel = this.vel, info = this.info;
		const rnd = ( k ) => hash( instanceIndex.toFloat().add( U.seed ).add( k * 7919 ) );

		this.initNode = Fn( () => {

			const i = instanceIndex;
			const az = rnd( 1 ).mul( Math.PI * 2 );
			const rr = mix( float( K.spawn[ 0 ] ), float( K.spawn[ 1 ] ), sqrt( rnd( 2 ) ) ); // 环带出生：不在爆炸芯里叠成一团（overdraw）
			const el = mix( float( 0.12 ), float( 1.25 ), rnd( 3 ) );
			const sp = mix( float( K.speed[ 0 ] ), float( K.speed[ 1 ] ), pow( rnd( 4 ), 1.6 ) ).mul( U.scale );
			const dir = vec3( cos( az ).mul( cos( el ) ), sin( el ).add( K.up * 0.3 ), sin( az ).mul( cos( el ) ) ).normalize();
			pos.element( i ).assign( U.center.add( vec3( cos( az ).mul( rr ), rnd( 5 ).mul( 0.25 ).add( 0.05 ), sin( az ).mul( rr ) ).mul( U.scale ) ) );
			vel.element( i ).assign( dir.mul( sp ) );
			const life = mix( float( K.life[ 0 ] ), float( K.life[ 1 ] ), rnd( 6 ) );
			const size = mix( float( K.size[ 0 ] ), float( K.size[ 1 ] ), pow( rnd( 7 ), 2.2 ) ).mul( U.scale );
			info.element( i ).assign( vec4( 0, life, size, float( 1 ).sub( smoothstep( K.hotShare - 0.001, K.hotShare, rnd( 8 ) ) ) ) ); // w：烧红的那部分 = 1

		} )().compute( N );

		this.stepNode = Fn( () => {

			const i = instanceIndex;
			const p = pos.element( i ), v = vel.element( i ), s = info.element( i );
			const dt = U.dt;
			If( s.x.lessThan( s.y ), () => {

				const nv = v.add( vec3( 0, - K.gravity, 0 ).mul( U.scale ).mul( dt ) ).mul( exp( dt.mul( - K.drag ) ) ).toVar();
				const np = p.add( nv.mul( dt ) ).toVar();
				const ground = U.floorY.add( s.z.mul( 0.5 ) );
				If( np.y.lessThan( ground ).and( nv.y.lessThan( 0 ) ), () => {

					np.y.assign( ground );
					nv.assign( vec3( nv.x.mul( K.friction ), nv.y.negate().mul( K.bounce ), nv.z.mul( K.friction ) ) );

				} );
				p.assign( np );
				v.assign( nv );
				s.x.assign( s.x.add( dt ) );

			} );

		} )().compute( N );

		// 公告板：位置 = storage 缓冲，尺寸随寿命末段缩没；颜色头 hot 段烧红加光，之后冷成暗碎屑
		const m = new SpriteNodeMaterial( { transparent: true, depthWrite: false } );
		m.blending = CustomBlending;
		m.blendEquation = AddEquation;
		m.blendSrc = OneFactor;
		m.blendDst = OneMinusSrcAlphaFactor;
		const st = info.toAttribute();
		const age = st.x.div( max( st.y, 1e-3 ) ).min( 1 );
		const alive = float( 1 ).sub( smoothstep( 0.82, 1.0, age ) );
		m.positionNode = pos.toAttribute();
		m.scaleNode = vec2( st.z, st.z ).mul( alive ).mul( mix( float( 1.25 ), float( 1 ), smoothstep( 0, 0.2, age ) ) );
		const d = length( uv().sub( 0.5 ) );
		const shape = float( 1 ).sub( smoothstep( 0.28, 0.5, d ) );
		const hot = float( 1 ).sub( smoothstep( K.hot * 0.4, K.hot, age ) ).mul( U.flash ).mul( st.w );
		const cool = mix( color( coolColor ).mul( mix( float( 0.55 ), float( 1.2 ), U.lit ) ), color( 0x1c120c ), smoothstep( 0.5, 1, age ) );
		// 出生那几帧（顿帧期间碎屑还没动）不显形：几百颗叠在落点会是一团黑；飞出去 0.05 s 内显出来
		const appear = smoothstep( 0, 0.05, st.x );
		// 冷碎屑半透明（K.alpha）：一大团不透明的暗点扫过亮地面（正午近景）会读成一对对明暗跳变
		const a = shape.mul( alive ).mul( appear ).mul( K.alpha );
		const hotRgb = mix( color( hotColor ), color( 0xffc47a ), float( 1 ).sub( smoothstep( 0, K.hot * 0.5, age ) ) ).mul( hot.mul( K.hotGain ) );
		m.colorNode = cool.mul( a ).mul( float( 1 ).sub( hot ) ).add( hotRgb.mul( shape ).mul( alive ).mul( appear ) );
		m.opacityNode = a.mul( float( 1 ).sub( hot.mul( 0.7 ) ) );
		m.maskNode = a.greaterThan( 0.01 );
		m.name = 'vfx:knockback:compute';
		this.material = m;
		this.mesh = new Sprite( m );
		this.mesh.count = N;
		this.mesh.name = 'knockback';

	}

	/** 出生：center（世界）、floorY、scale、seed（实例随机流取的整数）、flash（闪光放行系数 0..1）、lit（场景亮度）。立刻派发 init。 */
	reset( { center, floorY = 0, scale = 1, seed = 1, flash = 1, lit = 0.5 } ) {

		const U = this.U;
		U.center.value.copy( center );
		U.floorY.value = floorY;
		U.scale.value = scale;
		U.seed.value = ( seed >>> 0 ) % 1000003;
		U.flash.value = flash;
		U.lit.value = lit;
		this.renderer.compute( this.initNode );

	}

	/** 走一步（秒；0 = 顿帧冻结，不派发）。 */
	step( dt ) {

		if ( ! ( dt > 0 ) ) return;
		this.U.dt.value = dt;
		this.renderer.compute( this.stepNode );

	}

	dispose() {

		this.initNode.dispose();
		this.stepNode.dispose();
		this.material.dispose();
		for ( const b of [ this.pos, this.vel, this.info ] ) if ( b.value && typeof b.value.dispatchEvent === 'function' ) b.value.dispatchEvent( { type: 'dispose' } );

	}

}
