// D10 —— 溪流冲刷石块（程序化河槽 + 水面）（N6 N13 · S4 写实 · water · FLUID-DESIGN v1.6 §14.2，ART-D10）
// 配方：F02 流体水面（code/threejs/recipes/F02-water-stream.js + water-core.js）· K01 溅水珠 · distortion（接法 c 独立折射网格）
// 河槽与舞台地面处理：河槽整体抬高于舞台地面 y = 0（河床最深 +0.04 m、水面 +0.26 m、岸顶 +0.315 m），
//   外裙 1.3 m 缓坡落回 y = 0.004 m 并在外沿软边透明过渡，不改 stage.js、无硬切线。
// 节拍（8.0 s 持续循环，流体不重置、start 不跑预热步，由势流初值直接开流）：
//   0.0–8.0 s 溪流绕 3 块静态河石连续冲刷（上游白沫、贴石环沫、下游交替泡沫涡）；
//   1.5–4.0 s 木棍涉水（2.8 s 清晰 V 形尾流）；5.2 s 落石溅水（平移 Cauchy–Poisson 环波 + 40/24/12 水珠 + 岸边湿痕 4.5 s 变干）。
// 按键：S 再落一块石头 · K 木棍再涉一次 · V 调试视图（slab.swapMaterial）。
// URL：?view=sim · ?drag=1 · ?gap=秒 · ?d10=nowater · ?layers=... · ?residual=1 · ?fluidperf=1 · ?backend=gpu|cpu。
import {
	Vector3, Matrix4, Mesh, Group, PlaneGeometry, SphereGeometry, CylinderGeometry, IcosahedronGeometry,
	MeshStandardNodeMaterial, NormalBlending, DoubleSide
} from 'three/webgpu';
import {
	Fn, float, vec2, vec3, vec4, uniform, length, sin, cos, abs, min, max, clamp, mix, smoothstep, fract, floor, dot,
	positionWorld
} from 'three/tsl';
import { waterStreamDef } from '../../../code/threejs/recipes/F02-water-stream.js';
import {
	D10_CYCLE, D10_BEATS, D10_STREAM_SIZE, D10_STREAM_SPEED, D10_WATER_Y, D10_BANK_TOP_Y, D10_WET_DRY_S,
	D10_LAYER_NAMES, D10_FLUID_LAYERS, D10_ROCKS, D10_STICK, D10_PEBBLE,
	bankSdf, rockSdf, bedHeight, stickPose, stickDragTape, pebblePose, clampGap, parseLayers
} from '../../../code/threejs/recipes/water-core.js';

const UP = new Vector3( 0, 1, 0 );
const _MAT = new Matrix4();

// ---------------------------------------------------------------------------
// 程序化河槽地形网格与着色（不算特效层）：卵石 + 沙底 + 湿岸色带 + 石根暗影 + 外裙柔和接地
// ---------------------------------------------------------------------------
function hash21Node( p ) {

	const q = fract( p.mul( vec2( 127.1, 311.7 ) ) );
	const d = dot( q, q.add( 34.23 ) );
	return fract( q.x.add( d ).mul( q.y.add( d ) ) );

}

/** 2D Voronoi 圆润卵石细胞场：返回 vec2(到最近卵石中心的归一化距离, 卵石色调随机值)。 */
function pebbleCellsNode( p, scale ) {

	const sp = p.mul( scale );
	const cell = floor( sp );
	const f = fract( sp );
	let bestD = float( 4.0 );
	let bestId = float( 0.5 );
	for ( let oy = - 1; oy <= 1; oy ++ ) {

		for ( let ox = - 1; ox <= 1; ox ++ ) {

			const nb = vec2( float( ox ), float( oy ) );
			const cid = cell.add( nb );
			const jx = hash21Node( cid );
			const jy = hash21Node( cid.add( vec2( 17.3, 41.7 ) ) );
			const diff = nb.add( vec2( jx, jy ).mul( 0.72 ).add( 0.14 ) ).sub( f );
			const d = length( diff );
			const closer = d.lessThan( bestD );
			bestD = min( bestD, d );
			bestId = closer.select( hash21Node( cid.add( vec2( 53.1, 19.4 ) ) ), bestId );

		}

	}

	return vec2( bestD, bestId );

}

function buildRiverbedGeometry() {

	// 10.6 × 5.8 m 河槽 + 外裙，足够覆盖 8 × 3.2 m 水面及两侧自然缓坡接地
	const W = 10.6, H = 5.8;
	const geo = new PlaneGeometry( W, H, 128, 72 );
	geo.rotateX( - Math.PI / 2 );
	const pos = geo.attributes.position;
	for ( let i = 0; i < pos.count; i ++ ) {

		const x = pos.getX( i );
		const z = pos.getZ( i );
		const ySlab = - z;
		pos.setY( i, bedHeight( x, ySlab ) );

	}

	geo.computeVertexNormals();
	return geo;

}

function buildRiverbedMaterial( center ) {

	const m = new MeshStandardNodeMaterial( { roughness: 0.90, metalness: 0.0, transparent: true, blending: NormalBlending } );
	m.name = 'd10-riverbed-terrain';
	const uCenter = uniform( center.clone() );

	const out = Fn( () => {

		const rel = positionWorld.sub( uCenter );
		const lx = rel.x;
		const ly = rel.z.negate(); // slab y = -z
		const h = rel.y;

		// 多尺度程序化河床卵石与细砂
		const cobble = pebbleCellsNode( vec2( lx, ly ), 6.5 ); // ~15 cm 大卵石
		const gravel = pebbleCellsNode( vec2( lx.add( 3.1 ), ly.sub( 1.7 ) ), 16.5 ); // ~6 cm 小砾石
		const stoneMask1 = float( 1 ).sub( smoothstep( 0.24, 0.50, cobble.x ) );
		const stoneMask2 = float( 1 ).sub( smoothstep( 0.22, 0.48, gravel.x ) );

		// 沙底与暖灰/赭石/青岩自然色阶
		const sandCol = vec3( 0.34, 0.30, 0.23 );
		const pebbleWarm = vec3( 0.40, 0.34, 0.26 );
		const pebbleSlate = vec3( 0.22, 0.24, 0.25 );
		const pebbleOchre = vec3( 0.44, 0.35, 0.22 );
		const c1 = mix( mix( pebbleSlate, pebbleWarm, smoothstep( 0.1, 0.6, cobble.y ) ), pebbleOchre, smoothstep( 0.6, 0.95, cobble.y ) );
		const c2 = mix( pebbleSlate.mul( 0.9 ), pebbleWarm.mul( 1.05 ), gravel.y );

		// 岸顶带自然暖土与青苔色阶，便于暗场与正午都看清河岸层次及落石湿痕
		const bankDry = vec3( 0.36, 0.33, 0.26 );
		const bankMoss = vec3( 0.21, 0.28, 0.16 );
		const dryTop = smoothstep( D10_WATER_Y + 0.04, D10_BANK_TOP_Y - 0.008, h );
		let col = mix( sandCol, c2, stoneMask2.mul( 0.55 ) );
		col = mix( col, c1, stoneMask1.mul( 0.72 ) );
		// 卵石间缝隙压暗出立体层次
		const crevice = smoothstep( 0.38, 0.58, cobble.x ).mul( 0.22 );
		col = col.mul( float( 1 ).sub( crevice ) );
		const mossMix = smoothstep( 0.42, 0.86, cobble.y ).mul( 0.42 );
		const bankSurf = mix( bankDry, bankMoss, mossMix ).mul( float( 0.86 ).add( gravel.y.mul( 0.28 ) ) );
		col = mix( col, bankSurf, dryTop.mul( 0.64 ) );

		// 湿岸色带与浸水河床：水位上下 [-0.04, +0.075 m] 明显润湿压暗，水下湿润卵石比干岸更深沉
		const wetBand = float( 1 ).sub( smoothstep( D10_WATER_Y + 0.02, D10_WATER_Y + 0.085, h ) );
		const subDark = float( 1 ).sub( smoothstep( D10_WATER_Y - 0.16, D10_WATER_Y + 0.01, h ) );
		col = col.mul( mix( float( 1.0 ), float( 0.54 ), wetBand ) );
		col = col.mul( mix( float( 1.0 ), float( 0.64 ), subDark ) );

		// 3 块石头根部柔和接触阴影（AO），自然落位不显深色圆盘
		let rockAO = float( 1.0 );
		for ( let i = 0; i < D10_ROCKS.length; i ++ ) {

			const rk = D10_ROCKS[ i ];
			const d = length( vec2( lx.sub( rk.x ), ly.sub( rk.y ) ) ).sub( rk.r );
			rockAO = min( rockAO, smoothstep( - 0.01, 0.28, d ).mul( 0.26 ).add( 0.74 ) );

		}

		col = col.mul( rockAO );

		// 沿蜿蜒河道外扩柔顺淡出与舞台地面融合，绝无矩形硬边
		const yc = sin( lx.mul( 0.52 ).add( 0.35 ) ).mul( 0.11 ).add( cos( lx.mul( 1.08 ).sub( 0.25 ) ).mul( 0.05 ) );
		const hw = float( 1.08 ).add( sin( lx.mul( 0.82 ).add( 0.85 ) ).mul( 0.12 ) ).add( cos( lx.mul( 1.55 ).sub( 0.45 ) ).mul( 0.06 ) );
		const distOut = abs( ly.sub( yc ) ).sub( hw );
		const fadeY = float( 1 ).sub( smoothstep( 0.48, 1.48, distOut ) );
		const fadeX = float( 1 ).sub( smoothstep( 3.10, 4.45, abs( lx ) ) );
		const alpha = fadeY.mul( fadeX );
		return vec4( col, alpha );

	} )();

	m.colorNode = vec4( out.xyz, 1 );
	m.opacityNode = out.w;
	// 湿岸与水下区更光滑，干岸更粗糙
	m.roughnessNode = Fn( () => {

		const h = positionWorld.y.sub( uCenter.y );
		const wet = float( 1 ).sub( smoothstep( D10_WATER_Y + 0.015, D10_WATER_Y + 0.08, h ) );
		return mix( float( 0.90 ), float( 0.34 ), wet );

	} )();
	return m;

}

/** 程序化雕塑河石（匹配 D10_ROCKS 半径与高度，带水线湿带与微苔顶面）。 */
function buildBoulderMesh( rk, idx, center ) {

	const geo = new IcosahedronGeometry( 1.0, 4 );
	const pos = geo.attributes.position;
	const ph = idx * 2.17 + 0.6;
	for ( let i = 0; i < pos.count; i ++ ) {

		let vx = pos.getX( i ), vy = pos.getY( i ), vz = pos.getZ( i );
		const lump = 0.88
			+ 0.10 * Math.sin( vx * 3.1 + ph ) * Math.cos( vz * 2.7 - ph )
			+ 0.06 * Math.cos( vy * 4.2 + vx * 2.1 + ph );
		// 底部微宽稳坐河床，顶部略平像天然溪石
		const topFlat = vy > 0 ? ( 0.72 + 0.28 * ( 1 - vy * 0.45 ) ) : 0.85;
		vx *= rk.r * 1.02 * lump;
		vz *= rk.r * 0.98 * lump;
		vy = vy * rk.h * topFlat * lump;
		pos.setXYZ( i, vx, vy, vz );

	}

	geo.computeVertexNormals();

	const mat = new MeshStandardNodeMaterial( { roughness: 0.88, metalness: 0.02 } );
	mat.name = `d10-boulder-${idx}`;
	const uWaterWorldY = uniform( center.y + D10_WATER_Y );
	mat.colorNode = Fn( () => {

		const p = positionWorld;
		const grain = sin( p.x.mul( 18 ).add( p.z.mul( 14 ) ) ).mul( cos( p.y.mul( 22 ).sub( p.x.mul( 11 ) ) ) ).mul( 0.5 ).add( 0.5 );
		const fine = sin( p.x.mul( 46 ).sub( p.z.mul( 41 ) ).add( p.y.mul( 29 ) ) ).mul( 0.5 ).add( 0.5 );
		const speck = fract( sin( dot( vec2( floor( p.x.mul( 55 ) ), floor( p.z.mul( 55 ) ) ), vec2( 12.9898, 78.233 ) ) ).mul( 43758.5453 ) );
		const dryRock = mix( vec3( 0.28, 0.25, 0.21 ), vec3( 0.45, 0.41, 0.35 ), grain.mul( 0.55 ).add( fine.mul( 0.28 ) ).add( speck.mul( 0.17 ) ) );
		const moss = vec3( 0.17, 0.26, 0.13 );
		const hAbove = p.y.sub( uWaterWorldY );
		// 石头水线湿带（水位上 +0.085 m 以内明显湿润变深，干顶带风化颗粒与青苔，去塑料感）
		const wetBand = float( 1 ).sub( smoothstep( 0.02, 0.095, hAbove ) );
		const mossPatch = smoothstep( 0.07, 0.15, hAbove ).mul( smoothstep( 0.42, 0.80, grain ) ).mul( 0.36 );
		let c = mix( dryRock, moss, mossPatch );
		c = c.mul( mix( float( 1.0 ), float( 0.48 ), wetBand ) );
		return vec4( c, 1 );

	} )();
	mat.roughnessNode = Fn( () => {

		const p = positionWorld;
		const hAbove = p.y.sub( uWaterWorldY );
		const wet = float( 1 ).sub( smoothstep( 0.015, 0.09, hAbove ) );
		const micro = sin( p.x.mul( 52 ).add( p.z.mul( 48 ) ) ).mul( 0.06 );
		return clamp( mix( float( 0.90 ), float( 0.30 ), wet ).add( micro ), 0.18, 0.98 );

	} )();

	const mesh = new Mesh( geo, mat );
	mesh.name = `d10-rock-${idx}`;
	const bedY = bedHeight( rk.x, rk.y );
	// 石心略高于水面，下缘扎进河床无悬空
	mesh.position.set( center.x + rk.x, center.y + Math.max( bedY + rk.h * 0.45, D10_WATER_Y + 0.02 ), center.z - rk.y );
	return mesh;

}

/** 涉水木棍道具（带湿木浸水段）。 */
function buildStickProp( center ) {

	const geo = new CylinderGeometry( D10_STICK.r * 0.72, D10_STICK.r * 0.96, D10_STICK.halfLen * 2, 12 );
	const mat = new MeshStandardNodeMaterial( { roughness: 0.86, metalness: 0.02 } );
	mat.name = 'd10-stick-mat';
	const uWaterWorldY = uniform( center.y + D10_WATER_Y );
	mat.colorNode = Fn( () => {

		const hAbove = positionWorld.y.sub( uWaterWorldY );
		const wet = float( 1 ).sub( smoothstep( 0.0, 0.09, hAbove ) );
		const wood = vec3( 0.34, 0.23, 0.14 );
		return vec4( wood.mul( mix( float( 1.0 ), float( 0.48 ), wet ) ), 1 );

	} )();
	const mesh = new Mesh( geo, mat );
	mesh.name = 'd10-stick-prop';
	mesh.visible = false;
	return mesh;

}

/** 落水小河石道具。 */
function buildPebbleProp() {

	const geo = new IcosahedronGeometry( D10_PEBBLE.r, 2 );
	const pos = geo.attributes.position;
	for ( let i = 0; i < pos.count; i ++ ) {

		pos.setXYZ( i, pos.getX( i ) * 1.12, pos.getY( i ) * 0.72, pos.getZ( i ) * 0.96 );

	}

	geo.computeVertexNormals();
	const mat = new MeshStandardNodeMaterial( { color: 0x3b3834, roughness: 0.42, metalness: 0.06 } );
	const mesh = new Mesh( geo, mat );
	mesh.name = 'd10-pebble-prop';
	mesh.visible = false;
	return mesh;

}

/** 应用 D10 默认中景偏俯机位（俯角 25° 完整框住 8 m 溪流与河槽两岸）。 */
function applyDefaultStreamCamera( stage, center ) {

	const cam = stage.camera;
	const look = new Vector3( center.x, center.y + D10_WATER_Y - 0.02, center.z + 0.08 );
	const pitch = 25 * Math.PI / 180;
	const yaw = 8 * Math.PI / 180;
	const dist = 7.4;
	const horiz = dist * Math.cos( pitch );
	cam.position.set(
		look.x + Math.sin( yaw ) * horiz,
		look.y + dist * Math.sin( pitch ),
		look.z + Math.cos( yaw ) * horiz
	);
	cam.up.copy( UP );
	cam.fov = 42;
	cam.lookAt( look );
	cam.updateProjectionMatrix();
	cam.updateMatrixWorld( true );
	stage.lookTarget.copy( look );
	stage.cameraBase.position.copy( cam.position );
	stage.cameraBase.quaternion.copy( cam.quaternion );

}

export const D10 = {
	id: 'D10',
	name: '溪流冲刷石块',
	covers: 'N6 N13',
	style: 'S4 写实（water）',
	recipes: 'F02 K01 distortion',
	cycle: D10_CYCLE,
	camera: null,
	effectIds: { stream: [ 'stream' ] },
	groupMeta: { stream: { start: 0, post: true, bright: 'all' } },

	async preload() {},

	setup( { director, stage, query = null } ) {

		const q = ( k ) => ( query ? query.get( k ) : null );
		const nowater = q( 'd10' ) === 'nowater';
		const dragModeInit = q( 'drag' ) === '1';
		const gap = clampGap( q( 'gap' ) );
		const residualProbe = q( 'residual' ) === '1';
		const backend = q( 'backend' ) === 'cpu' ? 'cpu' : q( 'backend' ) === 'gpu' ? 'gpu' : 'auto';
		let debugView = q( 'view' ) === 'sim';
		let activeLayers = parseLayers( q( 'layers' ), nowater );
		let dragMode = dragModeInit;

		const scene = stage.scene;
		for ( const name of [ 'dummy', 'target', 'caster', 'attacker' ] ) {

			const o = scene.getObjectByName( name );
			if ( o ) o.visible = false;

		}

		const floorY = stage.floorY ?? 0;
		const center = stage.targetPos.clone().setY( floorY );

		// 仅在未指定 ?cam= 时启用 D10 默认俯 25° 中景机位；?cam=iso / top / close / mid 保持 stage 预设
		if ( ! stage.camPreset ) {

			applyDefaultStreamCamera( stage, center );

		}

		// 程序化河槽地形 + 3 块石头 + 木棍 + 落石（不进 VFX 预算）
		const envGroup = new Group();
		envGroup.name = 'd10-channel-props';

		const bedGeo = buildRiverbedGeometry();
		const bedMat = buildRiverbedMaterial( center );
		const bedMesh = new Mesh( bedGeo, bedMat );
		bedMesh.name = 'd10-riverbed';
		bedMesh.renderOrder = - 3; // 低于 RENDER_ORDER.ground(-2) 与焦散(-1)，确保湿痕与焦散正确叠在河床上
		bedMesh.position.copy( center );
		envGroup.add( bedMesh );

		const boulders = D10_ROCKS.map( ( rk, idx ) => buildBoulderMesh( rk, idx, center ) );
		for ( const b of boulders ) envGroup.add( b );

		const stickProp = buildStickProp( center );
		envGroup.add( stickProp );

		const pebbleProp = buildPebbleProp();
		envGroup.add( pebbleProp );

		scene.add( envGroup );

		// 注册 F02 溪流配方
		director.register( waterStreamDef( { id: 'stream', backend, residualProbe } ) );

		let streamH = null;
		const instOf = ( h ) => ( h && h.active ? h._inst : null );
		let elapsed = 0;
		let lastHitId = - 1;
		let manualStickUntil = - 1;
		let manualStickStart = - 1;
		let manualPebbles = [];

		function ensureSpawned() {

			if ( instOf( streamH ) ) return;
			streamH = director.spawn( 'stream', { at: center.clone() } );
			const inst = instOf( streamH );
			if ( inst ) {

				inst.setDebugView( debugView );
				inst.setLayerMask( activeLayers );

			}

		}

		function applyCollidersAndProps( t ) {

			const inst = instOf( streamH );
			if ( ! inst ) return;
			const cols = [];

			// 1) 涉水木棍（?drag=1 / K 键触发 / 1.5–4.0 s 自动节拍）
			let sp;
			if ( dragMode ) {

				sp = stickDragTape( t );

			} else if ( manualStickUntil > t && manualStickStart >= 0 ) {

				sp = stickPose( D10_BEATS.stickStart + ( t - manualStickStart ) );

			} else {

				sp = stickPose( t );

			}

			stickProp.visible = sp.active;
			if ( sp.active ) {

				const wx = center.x + sp.x;
				const wz = center.z - sp.y;
				const wy = center.y + sp.yWorld + D10_STICK.halfLen * 0.72;
				stickProp.position.set( wx, wy, wz );
				stickProp.rotation.set( 0.14, 0, - 0.12 );
				stickProp.updateMatrixWorld( true );
				if ( sp.submerged ) {

					_MAT.makeTranslation( wx, center.y + D10_WATER_Y, wz );
					cols.push( {
						kind: 'capsule',
						matrixWorld: _MAT.clone(),
						r: D10_STICK.r,
						halfLen: D10_STICK.halfLen,
						velocity: [ sp.vx, 0, - sp.vy ],
						angular: [ 0, 0, 0 ]
					} );

				}

			}

			// 2) 落石（5.2 s 或 ?gap= 周期触发，撞水触发环波 + 冲量 + 水珠 + 湿痕）
			const pp = pebblePose( t, D10_CYCLE, gap );
			pebbleProp.visible = pp.visible;
			if ( pp.visible ) {

				const px = center.x + pp.x;
				const pz = center.z - pp.y;
				const py = center.y + pp.yWorld;
				pebbleProp.position.set( px, py, pz );
				pebbleProp.updateMatrixWorld( true );
				if ( pp.impactAge >= 0 && pp.hitId !== lastHitId ) {

					lastHitId = pp.hitId;
					inst.triggerSplash( pp.x, pp.y, t );

				}

				if ( pp.submerged ) {

					_MAT.makeTranslation( px, center.y + D10_WATER_Y, pz );
					cols.push( {
						kind: 'sphere',
						matrixWorld: _MAT.clone(),
						R: D10_PEBBLE.r * 1.15,
						velocity: [ 0, 0, 0 ],
						angular: [ 0, 0, 0 ]
					} );

				}

			}

			// 3) 按 S 键手动落石
			if ( manualPebbles.length ) {

				for ( const mp of manualPebbles ) {

					if ( ! mp.hit && t >= mp.hitAt ) {

						mp.hit = true;
						inst.triggerSplash( mp.x, mp.y, t );

					}

				}

				manualPebbles = manualPebbles.filter( ( mp ) => ! mp.hit );

			}

			inst.setColliders( cols );

		}

		function onKey( code ) {

			if ( code === 'KeyS' ) {

				manualPebbles.push( { x: D10_PEBBLE.drop[ 0 ] + 0.15, y: D10_PEBBLE.drop[ 1 ] + 0.10, hitAt: director.time + 0.02, hit: false } );
				return true;

			}

			if ( code === 'KeyK' ) {

				manualStickStart = director.time;
				manualStickUntil = director.time + ( D10_BEATS.stickEnd - D10_BEATS.stickStart );
				return true;

			}

			if ( code === 'KeyV' ) {

				debugView = ! debugView;
				const inst = instOf( streamH );
				if ( inst ) inst.setDebugView( debugView );
				return true;

			}

			return false;

		}

		function setLayers( list ) {

			if ( list === null || list === undefined ) activeLayers = null;
			else activeLayers = new Set( list.filter( ( x ) => D10_LAYER_NAMES.includes( x ) ) );
			const inst = instOf( streamH );
			if ( inst ) inst.setLayerMask( activeLayers );

		}

		function reset() {

			elapsed = 0;
			lastHitId = - 1;
			manualStickUntil = - 1;
			manualStickStart = - 1;
			manualPebbles = [];
			if ( streamH && streamH.active ) streamH.kill();
			streamH = null;

			ensureSpawned();
			applyCollidersAndProps( 0 );

		}

		function hook() {

			ensureSpawned();
			elapsed = director.time;
			applyCollidersAndProps( elapsed );

		}

		function sync() {

			const inst = instOf( streamH );
			if ( inst ) inst._syncMatrices();

		}

		function inspect() {

			const inst = instOf( streamH );
			const fInfo = inst ? inst.sim.info() : null;
			const ring = inst ? inst.ringSnapshot() : { active: false, t0: null, age: 0, center: null, worldCenter: null, radius: 0, rings: [] };
			const sp = dragMode ? stickDragTape( elapsed ) : stickPose( elapsed );
			const pp = pebblePose( elapsed, D10_CYCLE, gap );
			const vpW = director.renderer && director.renderer.domElement ? director.renderer.domElement.width : 960;
			const vpH = director.renderer && director.renderer.domElement ? director.renderer.domElement.height : 540;
			const quad = inst ? inst.slab.screenQuad( stage.camera, vpW, vpH ) : null;
			const out = {
				time: elapsed,
				center: [ center.x, center.y, center.z ],
				waterY: center.y + D10_WATER_Y,
				size: [ ...D10_STREAM_SIZE ],
				ambient: [ D10_STREAM_SPEED, 0, 0 ],
				rocks: D10_ROCKS.map( ( r ) => ( { x: r.x, y: r.y, r: r.r, world: [ center.x + r.x, center.y + D10_WATER_Y, center.z - r.y ] } ) ),
				stick: { active: sp.active, submerged: sp.submerged, x: sp.x, y: sp.y, world: [ center.x + sp.x, center.y + D10_WATER_Y, center.z - sp.y ] },
				pebble: { visible: pp.visible, submerged: pp.submerged, impactAge: pp.impactAge, x: pp.x, y: pp.y },
				wetLevel: inst ? inst.waterUniforms.wetLevel.value : 0,
				wetAge: inst ? inst.wetAge : - 1,
				fluid: fInfo ? [ fInfo ] : [],
				beats: D10_BEATS,
				ring,
				quad,
				layerNames: [ ...D10_LAYER_NAMES ],
				fluidLayers: [ ...D10_FLUID_LAYERS ],
				layers: activeLayers ? [ ...activeLayers ] : null,
				debugView,
				nowater,
				dragMode,
				lastFlashGrant: inst ? inst.lastFlashGrant : 1
			};
			Object.defineProperties( out, {
				inspect: { value: inspect },
				setLayers: { value: setLayers },
				setDebugView: {
					value: ( on ) => {

						debugView = !! on;
						const ci = instOf( streamH );
						if ( ci ) ci.setDebugView( debugView );
						return debugView;

					}
				},
				setRingDisplay: {
					value: ( on ) => {

						const ci = instOf( streamH );
						if ( ci ) ci.setRingDisplay( !! on );
						return !! on;

					}
				},
				setGlintDisplay: {
					value: ( on ) => {

						const ci = instOf( streamH );
						if ( ci ) ci.setGlintDisplay( !! on );
						return !! on;

					}
				},
				triggerSplash: {
					value: ( x, y ) => {

						const ci = instOf( streamH );
						if ( ci ) ci.triggerSplash( x, y, elapsed );

					}
				},
				probe: {
					value: async ( kind, opts ) => {

						const ci = instOf( streamH );
						return ci ? ci.sim.probe( kind, opts ) : null;

					}
				}
			} );
			return out;

		}

		function note() {

			const parts = [ 'd10=stream' ];
			if ( nowater ) parts.push( 'nowater' );
			if ( debugView ) parts.push( 'view=sim' );
			if ( dragMode ) parts.push( 'drag=1' );
			if ( activeLayers ) parts.push( `layers=${[ ...activeLayers ].join( ',' )}` );
			return parts.join( ' · ' );

		}

		function dispose() {

			scene.remove( envGroup );
			bedGeo.dispose();
			bedMat.dispose();
			for ( const b of boulders ) {

				b.geometry.dispose();
				b.material.dispose();

			}

			stickProp.geometry.dispose();
			stickProp.material.dispose();
			pebbleProp.geometry.dispose();
			pebbleProp.material.dispose();

		}

		return {
			hitTime: D10_BEATS.pebbleHit,
			endTime: D10_CYCLE,
			reset,
			hook,
			sync,
			onKey,
			inspect,
			note,
			dispose
		};

	}
};
