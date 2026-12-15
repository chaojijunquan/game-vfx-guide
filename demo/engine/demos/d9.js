// D9 —— 流体篝火盆 + 火把（环穿火）（N6 N13 · S4 写实 · fire · FLUID-DESIGN v1.6 §14.1，ART-D9）
// 配方：F01 流体火（code/threejs/recipes/F01-fluid-fire.js + fire-fluid-core.js）· K01 接力烟团与火星余烬（K01-quarks.js）
// 节拍（8.0 s 闭环，首轮 0–0.8 s 点燃后后续各轮不重新点燃）：
//   0–0.8 s 点燃 · 0.8–2.0 s 静止火焰对照（火把 1.0–1.55 s 横扫 3.0 m/s + 急停，1.55–2.1 s 停稳回正）·
//   2.0–3.6 s 金属环穿火盆（R 0.32 / r 0.06 m，仰角 55° 绕竖轴翻 180°，2.6 s 过轴心；火把 2.1–4.3 s 缓回）·
//   4.4–6.0 s 阵风（0.4 s 渐入渐出，4.4–5.0 s 保持 0°、5.0–5.6 s 匀转到 90°）·
//   5.9–6.6 s 拨火棍搅动火根 · 6.7–7.35 s 火把 S 形挥 2.6 m/s + 急停 · 7.35–8.0 s 回正闭环。
// 按键：D 拖拽火把 / 环（?drag=1 固定输入带回放）· W 阵风 自动 → 常开 → 常关 · T 火把 显示开关 · V 流体调试视图（slab.swapMaterial）。
// URL：?view=sim · ?orbit=1 · ?script=0 · ?gap=秒 · ?drag=1 · ?d9=brazier|torch|both · ?d9pitch=度 · ?d9carry=0 · ?handoff=0 · ?layers=... · ?residual=1 · ?backend=gpu|cpu。
import {
	Vector3, Quaternion, Mesh, Group,
	CylinderGeometry, TorusGeometry, CircleGeometry, SphereGeometry,
	MeshStandardNodeMaterial, MeshBasicNodeMaterial
} from 'three/webgpu';
import { uv, vec3, vec4, float, uniform, length, smoothstep, mix, sin } from 'three/tsl';
import { fluidFireDef } from '../../../code/threejs/recipes/F01-fluid-fire.js';
import {
	D9_CYCLE, D9_BEATS, D9_LAYER_NAMES, D9_FLUID_LAYERS, D9_BRAZIER, D9_TORCH,
	D9_RING, D9_POKER, TORCH_P0,
	igniteScale, ringPose, pokerPose, gust, torchPath, parseLayers, clampGap
} from '../../../code/threejs/recipes/fire-fluid-core.js';

const CAM_YAW = 38 * Math.PI / 180;
const UP = new Vector3( 0, 1, 0 );
const TORCH_ANCHOR_Y = 0.92;
const BRAZIER_BOTH_OFFSET = 0.95;

/** 炭床程序化发光材质（N13 环境余烬细节，不进特效预算）。 */
function charBedMaterial( uTime ) {

	const m = new MeshBasicNodeMaterial();
	m.name = 'd9-char-bed';
	m.toneMapped = true;
	const q = uv();
	const p = q.mul( 2 ).sub( 1 );
	const r = length( p );
	const c1 = sin( p.x.mul( 14 ).add( p.y.mul( 9 ) ).add( uTime.mul( 1.2 ) ) ).mul( 0.5 ).add( 0.5 );
	const c2 = sin( p.x.mul( 23 ).sub( p.y.mul( 17 ) ).sub( uTime.mul( 0.8 ) ) ).mul( 0.5 ).add( 0.5 );
	const crack = smoothstep( 0.62, 0.95, c1.mul( c2 ) );
	const breath = sin( uTime.mul( 2.1 ) ).mul( 0.14 ).add( 0.86 );
	const radial = float( 1 ).sub( smoothstep( 0.65, 1.0, r ) );
	const charCol = vec3( 0.04, 0.025, 0.02 );
	const emberCol = vec3( 1.35, 0.34, 0.05 ).mul( breath );
	m.colorNode = vec4( mix( charCol, emberCol, crack.mul( radial ) ), 1 );
	return m;

}

/** 写实铸铁火盆道具（外径 R 0.36 / 高 0.50 / 壁厚 0.04 m，与 D9_BRAZIER.cup 严格吻合）。 */
function buildBrazierProp( uTime ) {

	const g = new Group();
	g.name = 'd9-brazier-prop';
	const iron = new MeshStandardNodeMaterial( { color: 0x3a322d, roughness: 0.86, metalness: 0.14, emissive: 0x161210, emissiveIntensity: 0.45 } );
	const rimMat = new MeshStandardNodeMaterial( { color: 0x342c28, roughness: 0.88, metalness: 0.14, emissive: 0x120f0d, emissiveIntensity: 0.35 } );

	// 外壳杯身（高 0.50 m，底面 y = 0）
	const body = new Mesh( new CylinderGeometry( D9_BRAZIER.cup.R, D9_BRAZIER.cup.R * 0.84, D9_BRAZIER.cup.height, 28, 1, true ), iron );
	body.position.y = D9_BRAZIER.cup.height * 0.5;
	g.add( body );

	// 内壁与底盘
	const inner = new Mesh( new CylinderGeometry( D9_BRAZIER.cup.R - D9_BRAZIER.cup.wall, D9_BRAZIER.cup.R * 0.84 - D9_BRAZIER.cup.wall, D9_BRAZIER.cup.height - 0.04, 24, 1, true ), iron );
	inner.position.y = D9_BRAZIER.cup.height * 0.5 + 0.02;
	inner.scale.set( - 1, 1, 1 );
	g.add( inner );

	const base = new Mesh( new CylinderGeometry( D9_BRAZIER.cup.R * 0.88, D9_BRAZIER.cup.R * 0.94, 0.05, 24 ), iron );
	base.position.y = 0.025;
	g.add( base );

	// 盆口铸铁卷边
	const rim = new Mesh( new TorusGeometry( D9_BRAZIER.cup.R - 0.02, 0.024, 10, 32 ), rimMat );
	rim.rotation.x = Math.PI / 2;
	rim.position.y = D9_BRAZIER.cup.height - 0.01;
	g.add( rim );

	// 炭床（y = 0.36 m，盆内发光余烬）
	const charBed = new Mesh( new CircleGeometry( D9_BRAZIER.cup.R - D9_BRAZIER.cup.wall - 0.005, 24 ), charBedMaterial( uTime ) );
	charBed.rotation.x = - Math.PI / 2;
	charBed.position.y = 0.36;
	g.add( charBed );

	// 几块压炭
	const coalMat = new MeshStandardNodeMaterial( { color: 0x1a1514, roughness: 0.9, metalness: 0.05 } );
	for ( let i = 0; i < 5; i ++ ) {

		const a = i * Math.PI * 2 / 5 + 0.3;
		const coal = new Mesh( new SphereGeometry( 0.065, 8, 6 ), coalMat );
		coal.scale.set( 1.2, 0.65, 0.95 );
		coal.position.set( Math.cos( a ) * 0.13, 0.38, Math.sin( a ) * 0.13 );
		g.add( coal );

	}

	return g;

}

/** 写实火把道具（木柄 + 铁碗 + 炭芯，火把锚点在 y = TORCH_ANCHOR_Y = 0.92 m，火源在 y + 0.15 = 1.07 m）。 */
function buildTorchProp( uTime ) {

	const g = new Group();
	g.name = 'd9-torch-prop';
	const wood = new MeshStandardNodeMaterial( { color: 0x5c3e28, roughness: 0.88, metalness: 0.04, emissive: 0x18100a, emissiveIntensity: 0.35 } );
	const iron = new MeshStandardNodeMaterial( { color: 0x24201e, roughness: 0.92, metalness: 0.10, emissive: 0x141110, emissiveIntensity: 0.40 } );

	const shaft = new Mesh( new CylinderGeometry( 0.026, 0.032, TORCH_ANCHOR_Y, 10 ), wood );
	shaft.position.y = TORCH_ANCHOR_Y * 0.5;
	g.add( shaft );

	const collar = new Mesh( new CylinderGeometry( 0.045, 0.034, 0.08, 12 ), iron );
	collar.position.y = TORCH_ANCHOR_Y - 0.02;
	g.add( collar );

	const cup = new Mesh( new CylinderGeometry( 0.095, 0.055, 0.15, 16 ), iron );
	cup.position.y = TORCH_ANCHOR_Y + 0.075;
	g.add( cup );

	const head = new Mesh( new SphereGeometry( 0.075, 12, 8 ), charBedMaterial( uTime ) );
	head.scale.set( 1, 0.55, 1 );
	head.position.y = TORCH_ANCHOR_Y + 0.14;
	g.add( head );

	return g;

}

/** 金属环道具：几何体局部轴向 +Y，与 fluid-core sdfLocal(torus) 严格一致。 */
function buildRingProp() {

	const geo = new TorusGeometry( D9_RING.R, D9_RING.r, 14, 40 );
	geo.rotateX( Math.PI / 2 );
	const mat = new MeshStandardNodeMaterial( { color: 0x2c2622, roughness: 0.88, metalness: 0.16, emissive: 0x14110f, emissiveIntensity: 0.42 } );
	const mesh = new Mesh( geo, mat );
	mesh.name = 'd9-ring-prop';
	mesh.visible = false;
	return mesh;

}

/** 拨火棍道具：沿局部 +Y，与 fluid-core sdfLocal(capsule) 严格一致。 */
function buildPokerProp() {

	const geo = new CylinderGeometry( D9_POKER.r, D9_POKER.r, D9_POKER.halfLen * 2, 10 );
	const mat = new MeshStandardNodeMaterial( { color: 0x3f3c42, roughness: 0.48, metalness: 0.76 } );
	const mesh = new Mesh( geo, mat );
	mesh.name = 'd9-poker-prop';
	mesh.visible = false;
	return mesh;

}

/** ?drag=1 固定输入带（模拟用户来回拖火把，确定性可复现）。 */
function dragTape( t ) {

	const tc = ( ( t % D9_CYCLE ) + D9_CYCLE ) % D9_CYCLE;
	const x = TORCH_P0 - 0.55 * Math.sin( tc * Math.PI * 0.75 );
	const v = - 0.55 * Math.PI * 0.75 * Math.cos( tc * Math.PI * 0.75 );
	return { x, v, phase: 'drag-tape' };

}

export const D9 = {
	id: 'D9',
	name: '流体篝火盆 + 火把（环穿火）',
	covers: 'N6 N13',
	style: 'S4 写实（fire）',
	recipes: 'F01 K01',
	cycle: D9_CYCLE,
	camera: 'mid',
	effectIds: { campfire: [ 'brazier', 'torch' ] },
	groupMeta: { campfire: { start: 0, post: true, bright: 'all' } },

	async preload() {},

	setup( { director, stage, query = null } ) {

		const q = ( k ) => ( query ? query.get( k ) : null );
		const modeRaw = q( 'd9' );
		const mode = modeRaw === 'brazier' || modeRaw === 'torch' ? modeRaw : 'both';
		const scriptOn = q( 'script' ) !== '0';
		const orbit = q( 'orbit' ) === '1';
		const dragOnInit = q( 'drag' ) === '1';
		const gap = clampGap( q( 'gap' ) );
		const carry = q( 'd9carry' ) === '0' ? 0 : D9_TORCH.frame.carry;
		const residualProbe = q( 'residual' ) === '1';
		const backend = q( 'backend' ) === 'cpu' ? 'cpu' : q( 'backend' ) === 'gpu' ? 'gpu' : 'auto';
		const pitchParam = q( 'd9pitch' );
		let customPitchDeg = pitchParam !== null && pitchParam !== '' && Number.isFinite( Number( pitchParam ) )
			? Math.min( Math.max( Number( pitchParam ), 2 ), 88 ) : null;
		const azParam = q( 'd9az' );
		const customAzDeg = azParam !== null && azParam !== '' && Number.isFinite( Number( azParam ) )
			? Number( azParam ) : null;
		let debugView = q( 'view' ) === 'sim';
		let activeLayers = parseLayers( q( 'layers' ), q( 'handoff' ) );
		let windMode = 'auto'; // 'auto' | 'on' | 'off'
		let torchEnabled = mode !== 'brazier';
		let dragMode = dragOnInit;
		let userDragX = TORCH_P0;
		let userDragPrevX = TORCH_P0;

		const scene = stage.scene;
		for ( const name of [ 'dummy', 'target', 'caster', 'attacker' ] ) {

			const o = scene.getObjectByName( name );
			if ( o ) o.visible = false;

		}

		const floorY = stage.floorY ?? 0;
		const T = stage.targetPos.clone().setY( floorY );
		const fwd = new Vector3().subVectors( stage.targetPos, stage.attackerPos ).setY( 0 ).normalize();
		const right = new Vector3().crossVectors( fwd, UP ).normalize();
		const away = fwd.clone().multiplyScalar( Math.cos( CAM_YAW ) ).addScaledVector( right, - Math.sin( CAM_YAW ) ).normalize();
		const screenRight = new Vector3().crossVectors( away, UP ).normalize();
		const camAzimuth = Math.atan2( - away.x, - away.z );

		// 摆位：both 时火盆右偏 0.95 m 让两个面片（含最大漂移）完整落在 mid 视口内且三机位零重叠；单主体时居中
		const brazierPos = mode === 'both'
			? T.clone().addScaledVector( screenRight, BRAZIER_BOTH_OFFSET )
			: mode === 'brazier'
				? T.clone()
				: T.clone().addScaledVector( screenRight, - TORCH_P0 );

		// 道具
		const uPropTime = uniform( 0 );
		const props = new Group();
		props.name = 'd9-props';
		const brazierProp = buildBrazierProp( uPropTime );
		brazierProp.position.copy( brazierPos );
		brazierProp.visible = mode !== 'torch';
		props.add( brazierProp );

		const torchProp = buildTorchProp( uPropTime );
		torchProp.visible = mode !== 'brazier';
		props.add( torchProp );

		const ringProp = buildRingProp();
		props.add( ringProp );

		const pokerProp = buildPokerProp();
		props.add( pokerProp );
		scene.add( props );

		// 注册流体配方（brazier + torch 共属 campfire 单个特效预算组）
		director.register( fluidFireDef( { id: 'brazier', kind: 'brazier', backend, residualProbe } ) );
		director.register( fluidFireDef( { id: 'torch', kind: 'torch', backend, residualProbe } ) );

		// 相机基准保存（供 ?orbit=1、?d9pitch= 与单主体 close 居中）
		const baseCamPos = stage.cameraBase.position.clone();
		const baseCamQuat = stage.cameraBase.quaternion.clone();
		const focusCenter = ( mode === 'torch' ? T.clone() : brazierPos.clone() ).setY( floorY + 0.85 );
		const baseOffset = new Vector3().subVectors( baseCamPos, T.clone().setY( floorY + 0.85 ) );
		const orbitDist = Math.hypot( baseOffset.x, baseOffset.z );
		const orbitY = baseCamPos.y;
		const orbitBaseAngle = Math.atan2( baseOffset.x, baseOffset.z );
		const pitchDist = Math.max( baseCamPos.distanceTo( focusCenter ), 4.6 );

		const _tmpN = new Vector3();
		const _tmpQ = new Quaternion();
		const _torchAnchor = new Vector3();

		function applyCameraPose( t ) {

			if ( customPitchDeg !== null ) {

				const rad = customPitchDeg * Math.PI / 180;
				const horiz = pitchDist * Math.cos( rad );
				const dy = pitchDist * Math.sin( rad );
				stage.camera.position.set(
					focusCenter.x + Math.sin( camAzimuth ) * horiz,
					focusCenter.y + dy,
					focusCenter.z + Math.cos( camAzimuth ) * horiz
				);
				stage.camera.lookAt( focusCenter );
				stage.cameraBase.position.copy( stage.camera.position );
				stage.cameraBase.quaternion.copy( stage.camera.quaternion );

			} else if ( customAzDeg !== null ) {

				const ang = orbitBaseAngle + customAzDeg * Math.PI / 180;
				stage.camera.position.set(
					focusCenter.x + Math.sin( ang ) * orbitDist,
					orbitY,
					focusCenter.z + Math.cos( ang ) * orbitDist
				);
				stage.camera.lookAt( focusCenter );
				stage.cameraBase.position.copy( stage.camera.position );
				stage.cameraBase.quaternion.copy( stage.camera.quaternion );

			} else if ( orbit ) {

				const ang = orbitBaseAngle + ( t / D9_CYCLE ) * Math.PI * 2;
				stage.camera.position.set(
					focusCenter.x + Math.sin( ang ) * orbitDist,
					orbitY,
					focusCenter.z + Math.cos( ang ) * orbitDist
				);
				stage.camera.lookAt( focusCenter );
				stage.cameraBase.position.copy( stage.camera.position );
				stage.cameraBase.quaternion.copy( stage.camera.quaternion );

			} else {

				stage.cameraBase.position.copy( baseCamPos );
				stage.cameraBase.quaternion.copy( baseCamQuat );
				stage.camera.position.copy( stage.cameraBase.position );
				stage.camera.quaternion.copy( stage.cameraBase.quaternion );

			}

			stage.camera.updateMatrixWorld( true );

		}

		// 若页面有画布交互，支持 D 键拖拽火把
		const dom = director.renderer && director.renderer.domElement;
		let pointerDown = false;
		if ( dom && typeof dom.addEventListener === 'function' ) {

			dom.addEventListener( 'pointerdown', () => { if ( dragMode ) pointerDown = true; } );
			dom.addEventListener( 'pointerup', () => { pointerDown = false; } );
			dom.addEventListener( 'pointermove', ( ev ) => {

				if ( ! dragMode || ! pointerDown ) return;
				const rect = dom.getBoundingClientRect();
				const nx = ( ( ev.clientX - rect.left ) / Math.max( rect.width, 1 ) ) * 2 - 1;
				userDragX = Math.min( Math.max( TORCH_P0 + nx * 1.1, - 3.9 ), - 2.4 );

			} );

		}

		let brazierH = null;
		let torchH = null;
		let lastWind = { speed: 0, dirDeg: 0, tangent: 0, normal: 0, world: [ 0, 0, 0 ] };
		let lastRing = ringPose( 0, { gap, camAzimuth } );
		let lastPoker = pokerPose( 0 );
		let lastTorch = torchPath( 0 );

		const instOf = ( h ) => ( h && h.active ? h._inst : null );
		const currentLayerSet = () => ( activeLayers ? new Set( activeLayers ) : null );

		function syncDynamicPropVisibility() {

			ringProp.visible = !! lastRing.active && ! debugView && activeLayers === null;
			pokerProp.visible = !! lastPoker.active && ! debugView && activeLayers === null;

		}

		function applyLayerSetToInstances() {

			const s = currentLayerSet();
			const bi = instOf( brazierH );
			const ti = instOf( torchH );
			if ( bi ) bi.setLayerSet( s );
			if ( ti ) ti.setLayerSet( s );
			syncDynamicPropVisibility();

		}

		function applyDebugViewToInstances() {

			const bi = instOf( brazierH );
			const ti = instOf( torchH );
			if ( bi ) bi.setDebugView( debugView );
			if ( ti ) ti.setDebugView( debugView );
			syncDynamicPropVisibility();

		}

		function currentWind( t ) {

			if ( windMode === 'off' ) return { speed: 0, dirRad: 0, dirDeg: 0, tangent: 0, normal: 0, peak: D9_BRAZIER.gustPeak };
			if ( windMode === 'on' ) return { speed: D9_BRAZIER.gustPeak, dirRad: 0, dirDeg: 0, tangent: D9_BRAZIER.gustPeak, normal: 0, peak: D9_BRAZIER.gustPeak };
			if ( ! scriptOn ) return { speed: 0, dirRad: 0, dirDeg: 0, tangent: 0, normal: 0, peak: D9_BRAZIER.gustPeak };
			return gust( t, D9_BRAZIER.gustPeak );

		}

		function updatePropsAndInputs( t, dt ) {

			uPropTime.value = t;
			applyCameraPose( t );
			const ig = igniteScale( t );

			// 阵风（世界向量：0° 沿 screenRight，90° 沿 away 垂直面片）
			const g = currentWind( t );
			const wx = screenRight.x * g.tangent + away.x * g.normal;
			const wy = 0;
			const wz = screenRight.z * g.tangent + away.z * g.normal;
			lastWind = { speed: g.speed, dirDeg: g.dirDeg, tangent: g.tangent, normal: g.normal, world: [ wx, wy, wz ] };

			// 圆环 + 拨火棍碰撞体（中心落在火盆面片轴线上：brazierPos + slab.B * y，确保前倾面片被环真正切穿）
			const bi = instOf( brazierH );
			const sB = bi ? bi.slab.B : UP;
			const sT = bi ? bi.slab.T : screenRight;
			const sN = bi ? bi.slab.N : away;
			const colliders = [];
			const rp = scriptOn && mode !== 'torch' ? ringPose( t, { gap, camAzimuth } ) : { active: false, x: - 2.2, y: 0.85, z: 0, vx: 0, vy: 0, vz: 0, normal: [ 0, 1, 0 ], azimuth: camAzimuth, elevation: D9_RING.elevationDeg * Math.PI / 180, angularY: 0 };
			lastRing = rp;
			// P1-1: 层隔离模式（?layers=...，例如纯 fire / 空层对照）隐藏动态实体环外观但保留物理障碍模拟，杜绝火层差异混入金属环差
			ringProp.visible = !! rp.active && ! debugView && activeLayers === null;
			if ( rp.active ) {

				ringProp.position.copy( brazierPos )
					.addScaledVector( sB, rp.y )
					.addScaledVector( sT, rp.x );
				_tmpN.set( rp.normal[ 0 ], rp.normal[ 1 ], rp.normal[ 2 ] ).normalize();
				_tmpQ.setFromUnitVectors( UP, _tmpN );
				ringProp.quaternion.copy( _tmpQ );
				ringProp.updateMatrixWorld( true );
				colliders.push( {
					kind: 'torus',
					matrixWorld: ringProp.matrixWorld,
					R: D9_RING.R,
					r: D9_RING.r,
					velocity: [ sT.x * rp.vx, sT.y * rp.vx, sT.z * rp.vx ],
					angular: [ 0, rp.angularY, 0 ]
				} );

			}

			const pp = scriptOn && mode !== 'torch' ? pokerPose( t ) : { active: false };
			lastPoker = pp;
			pokerProp.visible = !! pp.active && ! debugView && activeLayers === null;
			if ( pp.active ) {

				pokerProp.position.copy( brazierPos )
					.addScaledVector( sB, pp.y )
					.addScaledVector( sT, pp.x )
					.addScaledVector( sN, pp.z );
				_tmpQ.setFromUnitVectors( UP, sN );
				pokerProp.quaternion.copy( _tmpQ );
				pokerProp.updateMatrixWorld( true );
				colliders.push( {
					kind: 'capsule',
					matrixWorld: pokerProp.matrixWorld,
					r: D9_POKER.r,
					len: D9_POKER.halfLen,
					velocity: [ sT.x * pp.vx + sN.x * pp.vz, sT.y * pp.vx + sN.y * pp.vz, sT.z * pp.vx + sN.z * pp.vz ],
					angular: [ 0, 0, 0 ]
				} );

			}

			if ( bi ) {

				bi.setSourceScale( ig );
				bi.setWind( wx, wy, wz );
				bi.setColliders( colliders );

			}

			// 火把路径与速度
			let tp;
			if ( dragMode ) {

				if ( dragOnInit && ! pointerDown ) {

					tp = dragTape( t );

				} else {

					const vxUser = dt > 0 ? ( userDragX - userDragPrevX ) / dt : 0;
					userDragPrevX = userDragX;
					tp = { x: userDragX, v: vxUser, phase: 'drag' };

				}

			} else if ( ! scriptOn ) {

				tp = { x: TORCH_P0, v: 0, phase: 'static' };

			} else {

				tp = torchPath( t );

			}

			lastTorch = tp;
			torchProp.visible = mode !== 'brazier' && torchEnabled && ! debugView;
			torchProp.position.copy( brazierPos ).addScaledVector( screenRight, tp.x );
			torchProp.position.y = floorY;
			_torchAnchor.copy( torchProp.position );
			_torchAnchor.y = floorY + TORCH_ANCHOR_Y;

			const ti = instOf( torchH );
			if ( ti ) {

				ti.setSourceScale( torchEnabled ? ig : 0 );
				ti.setTransform( _torchAnchor );
				ti.setWind( wx, wy, wz );
				ti.setMotion( screenRight.x * tp.v, 0, screenRight.z * tp.v );

			}

		}

		function spawnAll() {

			const ls = currentLayerSet();
			if ( mode !== 'torch' ) {

				brazierH = director.spawn( 'brazier', {
					anchor: brazierPos,
					groundY: floorY,
					layerSet: ls,
					debugView
				} );

			} else {

				brazierH = null;

			}

			if ( mode !== 'brazier' && torchEnabled ) {

				const tp0 = dragOnInit ? dragTape( 0 ) : torchPath( 0 );
				_torchAnchor.copy( brazierPos ).addScaledVector( screenRight, tp0.x );
				_torchAnchor.y = floorY + TORCH_ANCHOR_Y;
				torchH = director.spawn( 'torch', {
					anchor: _torchAnchor,
					groundY: floorY,
					layerSet: ls,
					debugView,
					carry
				} );

			} else {

				torchH = null;

			}

		}

		function sliceAngleDeg() {

			const bi = instOf( brazierH );
			if ( ! bi || ! lastRing.active ) return null;
			const N = bi.slab.N;
			const rn = lastRing.normal;
			const d = Math.abs( N.x * rn[ 0 ] + N.y * rn[ 1 ] + N.z * rn[ 2 ] );
			return +( Math.acos( Math.min( d, 1 ) ) * 180 / Math.PI ).toFixed( 3 );

		}

		function slabSnapshot( inst ) {

			if ( ! inst ) return null;
			const s = inst.slab;
			const w = director.renderer && director.renderer.domElement ? director.renderer.domElement.clientWidth || 1280 : 1280;
			const h = director.renderer && director.renderer.domElement ? director.renderer.domElement.clientHeight || 720 : 720;
			return {
				active: inst.sim.active(),
				position: [ +s.position.x.toFixed( 4 ), +s.position.y.toFixed( 4 ), +s.position.z.toFixed( 4 ) ],
				origin: [ +s.origin.x.toFixed( 4 ), +s.origin.y.toFixed( 4 ), +s.origin.z.toFixed( 4 ) ],
				T: [ +s.T.x.toFixed( 4 ), +s.T.y.toFixed( 4 ), +s.T.z.toFixed( 4 ) ],
				B: [ +s.B.x.toFixed( 4 ), +s.B.y.toFixed( 4 ), +s.B.z.toFixed( 4 ) ],
				N: [ +s.N.x.toFixed( 4 ), +s.N.y.toFixed( 4 ), +s.N.z.toFixed( 4 ) ],
				size: [ ...inst.sim.size ],
				pitch: +s.pitch.toFixed( 3 ),
				weights: { slab: +s.weights.slab.toFixed( 4 ), cap: +s.weights.cap.toFixed( 4 ) },
				anchorShift: Object.assign( {}, s.plume.info ),
				screenQuad: s.screenQuad( stage.camera, w, h )
			};

		}

		const _projTmp = new Vector3();
		function projectWorld( wx, wy, wz, w, h ) {

			_projTmp.set( wx, wy, wz ).project( stage.camera );
			return [ +( ( _projTmp.x * 0.5 + 0.5 ) * w ).toFixed( 2 ), +( ( 0.5 - _projTmp.y * 0.5 ) * h ).toFixed( 2 ) ];

		}

		function projectExits( inst, kind, w, h ) {

			if ( ! inst || ! inst.recentExits || ! inst.recentExits.length ) return [];
			const out = [];
			for ( let i = 0; i < inst.recentExits.length; i ++ ) {

				const e = inst.recentExits[ i ];
				const inn = projectWorld( e.world[ 0 ], e.world[ 1 ], e.world[ 2 ], w, h );
				const exW = e.world[ 0 ] + e.outward[ 0 ] * e.bandM;
				const eyW = e.world[ 1 ] + e.outward[ 1 ] * e.bandM;
				const ezW = e.world[ 2 ] + e.outward[ 2 ] * e.bandM;
				const edg = projectWorld( exW, eyW, ezW, w, h );
				const dx = edg[ 0 ] - inn[ 0 ], dy = edg[ 1 ] - inn[ 1 ];
				const dl = Math.hypot( dx, dy );
				if ( dl < 1e-3 ) continue;
				out.push( {
					kind,
					t: e.t,
					edge: e.edge,
					soot: e.soot,
					world: e.world,
					outward: e.outward,
					inner: inn,
					edgePx: edg,
					dirPx: [ +( dx / dl ).toFixed( 4 ), +( dy / dl ).toFixed( 4 ) ]
				} );

			}

			return out;

		}

		function makeInspect() {

			const bi = instOf( brazierH );
			const ti = instOf( torchH );
			const w = director.renderer && director.renderer.domElement ? director.renderer.domElement.clientWidth || 1280 : 1280;
			const h = director.renderer && director.renderer.domElement ? director.renderer.domElement.clientHeight || 720 : 720;
			const sims = [];
			if ( bi ) sims.push( Object.assign( { name: 'brazier' }, bi.sim.info() ) );
			if ( ti ) sims.push( Object.assign( { name: 'torch' }, ti.sim.info() ) );
			const ringWorldCenter = [
				+ringProp.position.x.toFixed( 4 ),
				+ringProp.position.y.toFixed( 4 ),
				+ringProp.position.z.toFixed( 4 )
			];
			const brazierSourceScreen = projectWorld( brazierPos.x, floorY + D9_BRAZIER.source.at[ 1 ], brazierPos.z, w, h );
			const brazierRimPlus01Screen = projectWorld( brazierPos.x, floorY + D9_BRAZIER.cup.height + 0.10, brazierPos.z, w, h );
			const torchHeadScreen = ti
				? projectWorld( ti.pos.x, ti.pos.y + D9_TORCH.source.at[ 1 ] + 0.06, ti.pos.z, w, h )
				: null;
			const out = {
				id: 'D9',
				mode,
				scriptOn,
				orbit,
				gap,
				carry,
				debugView,
				windMode,
				torchEnabled,
				dragMode,
				customPitchDeg,
				t: +director.time.toFixed( 4 ),
				layerNames: [ ...D9_LAYER_NAMES ],
				fluidLayers: [ ...D9_FLUID_LAYERS ],
				layers: activeLayers ? [ ...activeLayers ] : null,
				beats: D9_BEATS,
				wind: lastWind,
				brazier: {
					worldPos: [ +brazierPos.x.toFixed( 4 ), +floorY.toFixed( 4 ), +brazierPos.z.toFixed( 4 ) ],
					sourceScreen: brazierSourceScreen,
					rimPlus01Screen: brazierRimPlus01Screen
				},
				ring: Object.assign( {}, lastRing, {
					worldCenter: ringWorldCenter,
					R: D9_RING.R,
					r: D9_RING.r,
					sliceAngleDeg: sliceAngleDeg()
				} ),
				torch: Object.assign( {}, lastTorch, {
					headScreen: torchHeadScreen,
					softAngleDeg: ti ? +ti.softSpring.angleDeg.toFixed( 3 ) : 0,
					softStretch: ti ? +ti.softSpring.lengthScale.toFixed( 4 ) : 1,
					softOpacity: ti ? +ti._softOpacity().toFixed( 4 ) : 0,
					softVisible: ti && ti.softMesh ? !! ti.softMesh.visible : false,
					regrantTimer: ti ? +ti.regrantTimer.toFixed( 4 ) : - 1
				} ),
				slabs: {
					brazier: slabSnapshot( bi ),
					torch: slabSnapshot( ti )
				},
				fluid: {
					sims,
					brazier: bi ? bi.sim.info() : null,
					torch: ti ? ti.sim.info() : null,
					totalAllocatedKB: +sims.reduce( ( s, x ) => s + ( x.allocatedKB || 0 ), 0 ).toFixed( 2 ),
					totalStepPasses: sims.reduce( ( s, x ) => s + ( x.granted ? ( x.passesPerStep || 0 ) : 0 ), 0 )
				},
				exits: {
					brazierTotal: bi ? bi.exitTotal : 0,
					brazierEmitted: bi ? bi.relayThrottle.emitted : 0,
					brazierRelayLive: bi ? bi.relay.ps.particleNum : 0,
					brazierCooldown: bi ? +bi.relayThrottle.cooldown.toFixed( 4 ) : 0,
					brazierCooldownByEdge: bi ? Object.assign( {}, bi.relayThrottle.cooldownByEdge ) : null,
					torchTotal: ti ? ti.exitTotal : 0,
					torchEmitted: ti ? ti.relayThrottle.emitted : 0,
					torchRelayLive: ti ? ti.relay.ps.particleNum : 0,
					torchCooldown: ti ? +ti.relayThrottle.cooldown.toFixed( 4 ) : 0,
					torchCooldownByEdge: ti ? Object.assign( {}, ti.relayThrottle.cooldownByEdge ) : null,
					items: [ ...projectExits( bi, 'brazier', w, h ), ...projectExits( ti, 'torch', w, h ) ]
				}
			};
			// 非枚举方法：同时兼容 common.py 的 __vfx.demo().inspect().probe / .setLayers 与直接 __vfx.demo().probe / .setLayers
			Object.defineProperties( out, {
				inspect: { value: () => makeInspect() },
				probe: {
					value: async ( kind, opts = {} ) => {

						const b = instOf( brazierH );
						const tInst = instOf( torchH );
						if ( kind === 'nan' ) {

							const res = [];
							if ( b && b.sim.active() ) res.push( await b.sim.probe( 'nan' ) );
							if ( tInst && tInst.sim.active() ) res.push( await tInst.sim.probe( 'nan' ) );
							return res;

						}

						if ( kind === 'residual' ) {

							const r = {};
							if ( b && b.sim.active() ) r.brazier = await b.sim.probe( 'residual' );
							if ( tInst && tInst.sim.active() ) r.torch = await tInst.sim.probe( 'residual' );
							return r;

						}

						let which = opts.which || 'brazier';
						let field = kind;
						if ( typeof kind === 'string' && kind.includes( ':' ) ) {

							const parts = kind.split( ':' );
							which = parts[ 0 ];
							field = parts[ 1 ];

						}

						const target = which === 'torch' ? tInst : b;
						if ( ! target || ! target.sim.active() ) return null;
						const arr = await target.sim.probe( field, opts );
						return Array.from( arr );

					}
				},
				setLayers: {
					value: ( list ) => {

						activeLayers = Array.isArray( list )
							? list.filter( ( x ) => D9_LAYER_NAMES.includes( x ) )
							: null;
						applyLayerSetToInstances();
						return activeLayers ? [ ...activeLayers ] : null;

					}
				},
				setPitch: {
					value: ( deg ) => {

						customPitchDeg = deg === null || deg === undefined ? null : Math.min( Math.max( Number( deg ), 2 ), 88 );
						applyCameraPose( director.time );
						return customPitchDeg;

					}
				},
				setDebugView: {
					value: ( on ) => {

						debugView = !! on;
						applyDebugViewToInstances();
						return debugView;

					}
				}
			} );
			return out;

		}

		return {
			hitTime: D9_BEATS.ringMid,
			endTime: D9_CYCLE,
			reset() {

				userDragX = TORCH_P0;
				userDragPrevX = TORCH_P0;
				spawnAll();
				updatePropsAndInputs( 0, 0 );

			},
			hook( h ) {

				updatePropsAndInputs( director.time, h );

			},
			sync() {

				applyCameraPose( director.time );

			},
			onKey( code ) {

				if ( code === 'KeyV' ) {

					debugView = ! debugView;
					applyDebugViewToInstances();
					return true;

				}

				if ( code === 'KeyW' ) {

					windMode = windMode === 'auto' ? 'on' : windMode === 'on' ? 'off' : 'auto';
					return true;

				}

				if ( code === 'KeyT' ) {

					torchEnabled = ! torchEnabled;
					if ( torchEnabled && ! torchH && mode !== 'brazier' ) {

						const tp = torchPath( director.time );
						_torchAnchor.copy( brazierPos ).addScaledVector( screenRight, tp.x );
						_torchAnchor.y = floorY + TORCH_ANCHOR_Y;
						torchH = director.spawn( 'torch', {
							anchor: _torchAnchor,
							groundY: floorY,
							layerSet: currentLayerSet(),
							debugView,
							carry
						} );

					} else if ( ! torchEnabled && torchH ) {

						torchH.kill();
						torchH = null;

					}

					return true;

				}

				if ( code === 'KeyD' ) {

					dragMode = ! dragMode;
					return true;

				}

				return false;

			},
			inspect: makeInspect,
			note() {

				const parts = [ `d9=${mode}` ];
				if ( debugView ) parts.push( 'view=sim' );
				if ( windMode !== 'auto' ) parts.push( `wind=${windMode}` );
				if ( dragMode ) parts.push( 'drag=on' );
				if ( activeLayers ) parts.push( `layers=${activeLayers.join( ',' )}` );
				return parts.join( ' · ' );

			},
			dispose() {

				scene.remove( props );

			}
		};

	}
};
