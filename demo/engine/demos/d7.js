// D7 —— 像素冲刺斩（N10 N5 N1 · S1-c 3D 低分辨率）
// 配方：X01 像素管线（code/threejs/recipes/X01-pixel-pipeline.js：pixelationPass pixelSize 4、深度边压暗、像素格对齐相机）·
//       X03 / X05 亮度 → 色相偏移色阶 + 4×4 Bayer 抖动 0.55（X03-pixel-ramp.js）· X04 抖动淡出（色阶档位 < 0 的片元不画）·
//       X06 1 px 轮廓：S1-c 不描边，用像素管线的深度边压暗代替（G1 §3.1）· X07 30 fps 步进、姿势 12 fps（pixel-core.js）·
//       X08 冲刺残影 + X09 新月刀光 + N1 像素命中（X08-dash-slash.js）。没有贴图（全是代码画的），没有 quarks 批、没有 Line2（冒烟 S13）。
// 节拍（设计书 §3.2 D7 行；pixel-core.js DASH / SLASH，30 fps 网格）：0 起手蹲身（0.2 s，姿势 12 fps）→ 0.2 冲刺 5 步（位置 30 fps 步进、略减速；
//   本体不画，每步留一个残影 = 这一步的主体，最多 7 个、寿命 0.16 s：同屏 5 个；残影按 12 fps 取蹬地 / 腾空 / 落地三个姿势，Bayer 抖动由密到疏）→
//   0.367 落位（本体出现，抬刀）→ 挥刀 sweep 落两步（48% 配抬刀姿势 → 97% 配挥刀姿势）→ 0.467 挥满即命中（hit 事件 role 'dash'，顿帧 0.17 s /
//   震屏 0.4 只发事件；本体定在挥刀姿势、木桩受击晃两下；整招一次申请 3 份闪光）→ hold 0.06 → trail 0.24（从尾往头降档）→ 收招，本体时钟 0.77–1.77 慢步回原位。每轮 2.0 s。
// 角色是普通网格（不进特效引擎），姿势几何和残影同一张姿势表（X08-dash-slash.js buildPoseGeometries）；它的时钟在顿帧时停（和特效的 sparks 时钟一起）。
// 开关：像素 on / off —— 键盘 X 或 ?pixel=0（off = 同一套特效画在全分辨率上，不开 bloom，作对照）；像素格对齐 ?snap=0 关（对照用）；
//       ?pan=1 相机左右慢慢平移（看像素格稳不稳）；连放 ?gap=秒（0.25–4，量快节奏闪光用；连放时不蹲身）。
// 机位：页面默认 mid（中景）；?cam=close 近景。两种机位都按这一招的动作范围（起手刀尖 → 木桩外的火花）左右、上下对称地居中，再沿视线前推 / 后退到
//   四周刚好留边（近景 10%、中景 28%；frameAction），起手整段在画面里；机位朝向不变（像素格对齐的焦平面深度按木桩算）。
import { Mesh, MeshStandardNodeMaterial, Matrix4, Vector3, Quaternion } from 'three/webgpu';
import { buildPipeline } from '../../../code/threejs/post.js';
import { buildPixelPipeline } from '../../../code/threejs/recipes/X01-pixel-pipeline.js';
import { dashSlashDef, buildPoseGeometries, SLASH } from '../../../code/threejs/recipes/X08-dash-slash.js';
import { DASH, PIXEL_STYLE, POSE, dashTimes, dashProgress, poseAt, dashGap, heroVisible, stakeKick, STAKE_KICK } from '../../../code/threejs/recipes/pixel-core.js';

const CAM_YAW = 38 * Math.PI / 180; // mid / close 都是绕木桩偏航 38°
/** 命中点：木桩朝角色那一面、胸口高。 */
const halfToFloat = ( h ) => {

	const e = ( h >> 10 ) & 31, m = h & 1023, sg = h & 32768 ? - 1 : 1;
	if ( e === 0 ) return sg * Math.pow( 2, - 14 ) * ( m / 1024 );
	if ( e === 31 ) return m ? NaN : sg * Infinity;
	return sg * Math.pow( 2, e - 15 ) * ( 1 + m / 1024 );

};
const linearToSrgb = ( v ) => ( v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow( v, 1 / 2.4 ) - 0.055 );
const srgbToLinear = ( v ) => ( v <= 0.04045 ? v / 12.92 : Math.pow( ( v + 0.055 ) / 1.055, 2.4 ) );

export const D7_HIT = Object.freeze( { height: 1.15, skin: 0.3 } );
/** ?pan=1 的平移：沿屏幕右方向三角波，幅度 0.6 m、周期 4.8 s（0.5 m/s）。 */
export const D7_PAN = Object.freeze( { amp: 0.6, period: 4.8 } );

export function panOffset( t, P = D7_PAN ) {

	const x = ( ( t / P.period ) % 1 + 1 ) % 1;
	return P.amp * ( x < 0.5 ? 4 * x - 1 : 3 - 4 * x );

}

/**
 * 取景：动作范围（起手姿势、落位抬刀 / 挥刀姿势、刀光外沿、木桩外 past 米的火花）四周各留 margin（占半视角的比例）。
 * 近景留 0.1；中景留 0.28（ART-D7-FIX2：原来中景只横移不前推，招式只占画面中间一条、上方 40% 是空的天空，特效显得小）。
 */
export const D7_FRAME = Object.freeze( { margin: 0.1, marginMid: 0.28, past: 0.6, near: 0.6 } );

/**
 * 按动作范围取景（只动相机位置，不动朝向）：points（世界坐标）在相机空间里按投影左右、上下都对称地居中（沿相机右轴横移 shift、
 * 沿相机上轴升降 lift），再沿视线前后推 dolly（正 = 后退，负 = 前推）到四周刚好留 margin。最近不推到离任何一点 FRAME.near 米以内。
 * 改的是 pos（就地），返回 { shift, lift, dolly }（米）。
 */
export function frameAction( pos, quat, fov, aspect, points, margin = D7_FRAME.margin ) {

	const inv = quat.clone().invert();
	const P = points.map( ( p ) => p.clone().sub( pos ).applyQuaternion( inv ) );
	const tanV = Math.tan( fov * Math.PI / 360 ), tanH = tanV * aspect, k = 1 - margin;
	// 给定前后推 dolly：某一轴上的居中量取两端投影对称的那一点（投影对居中量单调，二分）
	const centreAxis = ( axis, dolly ) => {

		let a = Math.min( ...P.map( ( p ) => p[ axis ] ) ), b = Math.max( ...P.map( ( p ) => p[ axis ] ) );
		for ( let i = 0; i < 60; i ++ ) {

			const m = ( a + b ) / 2;
			let lo = Infinity, hi = - Infinity;
			for ( const p of P ) {

				const u = ( p[ axis ] - m ) / ( - p.z + dolly );
				lo = Math.min( lo, u );
				hi = Math.max( hi, u );

			}

			if ( hi + lo > 0 ) a = m; else b = m;

		}

		return ( a + b ) / 2;

	};

	const fit = ( dolly ) => {

		const sx = centreAxis( 'x', dolly ), sy = centreAxis( 'y', dolly );
		let f = 0;
		for ( const p of P ) {

			const d = - p.z + dolly;
			f = Math.max( f, Math.abs( p.x - sx ) / d / tanH, Math.abs( p.y - sy ) / d / tanV );

		}

		return { sx, sy, f };

	};

	// fit 随 dolly 单调减：二分到 f = k；下限是离最近一点 near 米
	let lo = D7_FRAME.near - Math.min( ...P.map( ( p ) => - p.z ) ), hi = 1;
	while ( fit( hi ).f > k && hi < 64 ) hi *= 2;
	if ( fit( lo ).f <= k ) hi = lo;
	else for ( let i = 0; i < 60; i ++ ) {

		const m = ( lo + hi ) / 2;
		if ( fit( m ).f > k ) lo = m; else hi = m;

	}

	const dolly = hi;
	const { sx, sy } = fit( dolly );
	pos.add( new Vector3( 1, 0, 0 ).applyQuaternion( quat ).multiplyScalar( sx ) )
		.add( new Vector3( 0, 1, 0 ).applyQuaternion( quat ).multiplyScalar( sy ) )
		.add( new Vector3( 0, 0, 1 ).applyQuaternion( quat ).multiplyScalar( dolly ) );
	return { shift: sx, lift: sy, dolly };

}

export const D7 = {
	id: 'D7',
	name: '像素冲刺斩',
	covers: 'N10 N5 N1',
	style: 'S1-c 3D 低分辨率',
	recipes: 'X01 X03 X04 X05 X06 X07 X08 X09（无贴图）',
	cycle: DASH.cycle,
	camera: 'mid',
	effectIds: { dash: [ 'dash' ] },
	// 预算 JSON：整招一组（残影、刀光、命中、扬尘同一个实例），从本轮开始算、管线记在它上面、高亮取整段峰值
	groupMeta: { dash: { start: 0, post: true, bright: 'all' } },

	async preload() {},

	setup( { director, stage, once = false, query = null } ) {

		const q = ( k ) => ( query ? query.get( k ) : null );
		const st = { pixel: q( 'pixel' ) !== '0', snap: q( 'snap' ) !== '0', pan: q( 'pan' ) === '1' };
		const gap = dashGap( q( 'gap' ) );
		const windup = gap ? 0 : DASH.windup;
		const T = dashTimes( windup );
		const period = gap || D7.cycle;
		director.register( dashSlashDef( { id: 'dash', windup, maxPool: gap ? 8 : 3 } ) );
		const floorY = stage.floorY ?? 0;
		const caster = stage.scene.getObjectByName( 'caster' );
		if ( caster ) caster.visible = false; // 这一招的主角是自己的剑士
		const target = stage.targetPos.clone().setY( floorY );
		const fwd = new Vector3().subVectors( target, stage.attackerPos ).setY( 0 ).normalize();
		const right = new Vector3().crossVectors( fwd, new Vector3( 0, 1, 0 ) ).normalize();
		const away = fwd.clone().multiplyScalar( Math.cos( CAM_YAW ) ).addScaledVector( right, - Math.sin( CAM_YAW ) ).normalize();
		const dir = new Vector3().crossVectors( away, new Vector3( 0, 1, 0 ) ).normalize(); // 屏幕右：冲刺方向横穿画面
		const toCam = away.clone().negate();
		const end = target.clone().addScaledVector( dir, - DASH.stopShort );
		const start = end.clone().addScaledVector( dir, - DASH.distance );
		const hitPoint = target.clone().addScaledVector( dir, - D7_HIT.skin ).setY( floorY + D7_HIT.height );
		// 角色：姿势几何一张一份（和残影同一张姿势表），朝冲刺方向
		const poseGeoms = buildPoseGeometries();
		const hero = new Mesh( poseGeoms[ 0 ], new MeshStandardNodeMaterial( { vertexColors: true, roughness: 0.85, metalness: 0 } ) );
		hero.name = 'd7-hero';
		hero.quaternion.setFromRotationMatrix( new Matrix4().makeBasis( dir, new Vector3( 0, 1, 0 ), new Vector3().crossVectors( dir, new Vector3( 0, 1, 0 ) ) ) );
		hero.position.copy( start );
		stage.scene.add( hero );
		// 取景（中景 / 近景）：起手姿势（起点）、抬刀 / 挥刀姿势（终点）的全部顶点、刀光外沿、木桩外 past 米，整段装进画面
		const preset = stage.camPreset || D7.camera;
		let framing = null;
		if ( preset === 'mid' || preset === 'close' ) {

			const pts = [];
			const addPose = ( pose, at ) => {

				const m = new Matrix4().compose( at, hero.quaternion, new Vector3( 1, 1, 1 ) );
				const a = poseGeoms[ pose ].attributes.position;
				for ( let i = 0; i < a.count; i ++ ) pts.push( new Vector3().fromBufferAttribute( a, i ).applyMatrix4( m ) );

			};

			addPose( POSE.windup, start );
			addPose( POSE.swing, end );
			addPose( POSE.slash, end );
			const arc = end.clone().addScaledVector( dir, SLASH.center[ 0 ] ).setY( floorY + SLASH.center[ 1 ] );
			for ( let i = 0; i <= 12; i ++ ) {

				const a = SLASH.to + ( SLASH.from - SLASH.to ) * i / 12, r = SLASH.radius + 0.06;
				pts.push( arc.clone().addScaledVector( dir, Math.cos( a ) * r ).add( new Vector3( 0, Math.sin( a ) * r, 0 ) ) );

			}

			for ( const y of [ 0.4, 1.0, 1.6 ] ) pts.push( target.clone().addScaledVector( dir, D7_FRAME.past ).setY( floorY + y ) );
			const cam = stage.camera;
			framing = frameAction( stage.cameraBase.position, stage.cameraBase.quaternion, cam.fov, cam.aspect, pts, preset === 'mid' ? D7_FRAME.marginMid : D7_FRAME.margin );
			cam.position.copy( stage.cameraBase.position );
			cam.updateMatrixWorld( true );

		}

		const base0 = stage.cameraBase.position.clone();
		const camRight = new Vector3( 1, 0, 0 ).applyQuaternion( stage.cameraBase.quaternion );
		const camFwd = new Vector3( 0, 0, - 1 ).applyQuaternion( stage.cameraBase.quaternion );
		// 像素格：格距按基准机位到焦点（木桩上 1 m）的视线深度（取景横移后焦点不在画面中央，用深度不用直线距离）、原点钉在基准机位上（不随平移 / 震屏 / 渲染历史变）
		const focusDistance = Math.round( stage.lookTarget.clone().sub( base0 ).dot( camFwd ) * 100 ) / 100;
		// 木桩受击：绕木桩脚下、水平且垂直于冲刺方向的轴倾一点（桩顶往冲刺方向晃）
		const stake = stage.scene.getObjectByName( 'dummy' );
		const stakeQ0 = stake ? stake.quaternion.clone() : null;
		const kickAxis = new Vector3().crossVectors( new Vector3( 0, 1, 0 ), dir ).normalize();
		const kickQ = new Quaternion();
		let casts = 0, nextAt = 0, heroT = 1e9, lastPipe = null, lastRenderer = null, lastKick = 0;
		const log = [];
		const flashLog = [];
		const artPx = () => ( st.pixel ? 1 : PIXEL_STYLE.pixelSize );

		const beginCast = ( d, at ) => {

			casts += 1;
			heroT = 0;
			d.spawn( 'dash', { position: start, to: end, target: hitPoint, toCam, windup, floorY, artPx, viewFrom: base0 } );
			log.push( { cast: casts, t: +at.toFixed( 4 ) } );
			if ( log.length > 16 ) log.shift();

		};

		// 角色的时钟：特效实例在场时直接用它的时钟（sparks 层，顿帧时停），实例回收后按固定步接着走（顿帧时同样停）
		const liveDash = () => {

			let best = null;
			for ( const inst of director._all ) if ( inst.def.id === 'dash' && inst.slot && inst.slot.active && ( ! best || inst.spawnIndex > best.spawnIndex ) ) best = inst;
			return best;

		};

		const hook = ( h, d ) => {

			if ( heroT < 1e8 && ! d.hitStop ) heroT += h;
			while ( d.time + 1e-9 >= nextAt && ( ! once || nextAt < D7.cycle - 1e-9 ) ) {

				beginCast( d, nextAt );
				nextAt += period;
				if ( once && ! gap ) nextAt = Infinity;

			}

			for ( const inst of d._all ) {

				if ( inst.def.id !== 'dash' || ! inst.slot || inst._d7Logged === inst.spawnIndex ) continue;
				inst._d7Logged = inst.spawnIndex;
				if ( d.time < D7.cycle ) flashLog.push( { t: +d.time.toFixed( 4 ), flash: inst.flash } );

			}

		};

		const sync = () => {

			const inst = liveDash();
			if ( inst && inst.spawnIndex === casts - 1 ) heroT = inst.t;
			const t = heroT < 1e8 ? heroT : 1e9;
			// 连放（?gap=）只为量快节奏的闪光：第一发之后角色站在终点、定在挥刀姿势（不再瞬移回起点、不再往返、不换姿势），残影照常按每一发的路径记
			const stay = gap && casts > 1;
			const k = stay ? 1 : t < 1e8 ? dashProgress( t, windup ) : 0;
			hero.position.copy( start ).lerp( end, k );
			const pose = t < 1e8 ? poseAt( t, windup ) : 0;
			// 连放时本体定在挥刀姿势不动（连放只为量特效的快节奏闪光，本体不换姿势、不参与计数）
			hero.geometry = poseGeoms[ stay ? POSE.slash : pose ];
			hero.visible = stay || t >= 1e8 || heroVisible( t, windup );
			// 木桩受击：最新一发命中后按它的 core 时钟（顿帧期间照走）晃
			let kick = 0;
			for ( const x of director._all ) {

				if ( x.def.id !== 'dash' || ! x.slot || ! x.slot.active || ! x.hitSent || ! ( x.starT >= 0 ) ) continue;
				const v = stakeKick( x.tc - x.starT );
				if ( Math.abs( v ) > Math.abs( kick ) ) kick = v;

			}

			lastKick = kick;
			if ( stake ) stake.quaternion.copy( stakeQ0 ).premultiply( kickQ.setFromAxisAngle( kickAxis, kick / STAKE_KICK.height ) );
			if ( st.pan ) stage.cameraBase.position.copy( base0 ).addScaledVector( camRight, panOffset( director.time ) );

		};

		return {
			hook,
			sync,
			reset() {

				casts = 0;
				nextAt = 0;
				heroT = 1e9;
				log.length = 0;
				flashLog.length = 0;
				for ( const inst of director._all ) delete inst._d7Logged;
				sync();

			},
			hitTime: T.hit,
			endTime: null,
			/** 管线（lab.js 每次建 / 重建管线都来问示范）：像素 on 用 X01，off 用 post.js 的普通管线（都不开 bloom）。 */
			pipeline( { renderer, scene, camera, meterOn } ) {

				lastRenderer = renderer;
				lastPipe = st.pixel
					? buildPixelPipeline( renderer, scene, camera, { vfxMask: meterOn, snap: st.snap, focus: stage.lookTarget, focusDistance, origin: base0 } )
					: buildPipeline( renderer, scene, camera, { bloom: false, vfxMask: meterOn } );
				return lastPipe;

			},
			/** 键盘 X：像素 on / off（重建管线 —— 借 Director 的切档事件，lab.js 收到后按示范的 pipeline() 重建）。 */
			onKey( code ) {

				if ( code !== 'KeyX' ) return false;
				st.pixel = ! st.pixel;
				director.setTier( director.auto ? 'auto' : director.tier );
				return true;

			},
			/** 预算 JSON 的闪光时刻：从本轮开始算 → 每发命中那一刻；连放时按第一轮放行的那几发。 */
			flashTimes( key ) {

				if ( key !== 'dash' ) return [];
				if ( ! gap ) return [ Math.round( T.hit * 1000 ) ];
				return flashLog.filter( ( f ) => f.flash > 0 ).map( ( f ) => Math.round( ( f.t + T.hit ) * 1000 ) );

			},
			casts() {

				return casts;

			},
			note() {

				const keys = `像素 ${st.pixel ? 'on' : 'off'}（X 键 / ?pixel=0）· 像素格对齐 ${st.snap ? 'on' : 'off'}（?snap=0）${st.pan ? ' · 平移中（?pan=1）' : ''}`;
				return gap ? `连放 · 每 ${gap.toFixed( 2 )} s 一发 · 已放 ${casts} 发 · ${keys}` : `像素冲刺斩 · ${keys}`;

			},
			/** 检查用：开关、节拍、施放记录、在场实例的状态；readLowRes() 读回像素管线的低分辨率目标（像素 off 时返回 null）。 */
			inspect() {

				const pick = director._all.filter( ( i ) => i.def.id === 'dash' && i.slot ).map( ( i ) => i.inspect() );
				return {
					pixel: st.pixel, snap: st.snap, pan: st.pan, gap, period, windup, casts, times: Object.assign( {}, T ),
					casts_log: log.map( ( x ) => Object.assign( {}, x ) ), flashes: flashLog.map( ( x ) => Object.assign( {}, x ) ),
					hero: { t: heroT < 1e8 ? +heroT.toFixed( 4 ) : null, pose: poseGeoms.indexOf( hero.geometry ), visible: hero.visible, pos: hero.position.toArray().map( ( x ) => +x.toFixed( 4 ) ) },
					stakeKick: +lastKick.toFixed( 4 ), framing: framing ? { preset, shift: +framing.shift.toFixed( 3 ), lift: +framing.lift.toFixed( 3 ), dolly: +framing.dolly.toFixed( 3 ) } : null, focusDistance,
					path: { start: start.toArray(), end: end.toArray(), hit: hitPoint.toArray(), dir: dir.toArray() },
					pipe: lastPipe ? Object.assign( { options: lastPipe.options }, lastPipe.snap ? { snap: lastPipe.snap } : {} ) : null,
					dash: pick,
					async readLowRes() {

						if ( ! st.pixel || ! lastPipe || ! lastPipe.scenePass.renderTarget ) return null;
						const rt = lastPipe.scenePass.renderTarget;
						const w = rt.width, h = rt.height;
						const raw = await lastRenderer.readRenderTargetPixelsAsync( rt, 0, 0, w, h, 0 );
						// 换成 0..255 的 sRGB（目标是半浮点线性色：Uint16 存的是半浮点位）；统一成第 0 行在顶部（冒烟 S7：WebGL2 读回第 0 行在底部）
						const lin = raw instanceof Uint16Array ? ( i ) => halfToFloat( raw[ i ] ) : raw instanceof Uint8Array ? ( i ) => srgbToLinear( raw[ i ] / 255 ) : ( i ) => raw[ i ];
						const flip = ! lastRenderer.backend.isWebGPUBackend;
						const px = new Uint8Array( w * h * 4 );
						for ( let y = 0; y < h; y ++ ) for ( let x = 0; x < w * 4; x ++ ) {

							const src = ( ( flip ? h - 1 - y : y ) * w * 4 ) + x;
							px[ y * w * 4 + x ] = ( x & 3 ) === 3 ? 255 : Math.round( 255 * linearToSrgb( Math.min( 1, Math.max( 0, lin( src ) ) ) ) );

						}

						const v = stage.lookTarget.clone().project( stage.camera );
						return { w, h, px, focus: [ ( v.x + 1 ) / 2 * w, ( 1 - v.y ) / 2 * h ] };

					}
				};

			}
		};

	}
};
