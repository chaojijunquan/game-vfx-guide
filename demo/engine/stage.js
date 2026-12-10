// stage.js —— 实验室舞台：地面、施法者、木桩、相机、暗场 / 正午 / 游戏场景三套光照。全部程序生成，不用外部素材。
import {
	Scene, Color, PerspectiveCamera, Mesh, Group, PlaneGeometry, CylinderGeometry, ConeGeometry, SphereGeometry, BoxGeometry,
	MeshStandardNodeMaterial, HemisphereLight, DirectionalLight, Vector3, Matrix4,
	CanvasTexture, CapsuleGeometry, SRGBColorSpace, RepeatWrapping
} from 'three/webgpu';
import { positionWorld, color, mix, floor, fract, abs, max, smoothstep, float } from 'three/tsl';

const LOOKS = {
	dark: { bg: 0x0b0e1a, ground: [ 0x3a3f4c, 0x30343f ], line: 0x4a5062, sky: 0x5a6a98, under: 0x16161e, hemi: 1.8, sun: 0x9fb2ff, sunI: 1.1 },
	noon: { bg: 0x9cc3e6, ground: [ 0x8f8a7c, 0x857f72 ], line: 0x7a7568, sky: 0xe4f1ff, under: 0x6b5a40, hemi: 1.5, sun: 0xfff1da, sunI: 2.4 }
};

function groundMaterial( look ) {

	const m = new MeshStandardNodeMaterial( { roughness: 0.95, metalness: 0 } );
	const p = positionWorld.xz;
	const cell = floor( p.mul( 0.5 ) );
	const checker = fract( cell.x.add( cell.y ).mul( 0.5 ) ).mul( 2 );
	const g = fract( p.mul( 0.5 ) ).sub( 0.5 ).abs();
	const line = float( 1 ).sub( smoothstep( 0.47, 0.5, max( g.x, g.y ) ) );
	m.colorNode = mix( color( look.line ), mix( color( look.ground[ 0 ] ), color( look.ground[ 1 ] ), checker ), line );
	return m;

}

// 游戏场景灯光。任务书起点是方向光 1.6、半球光 1.2，前景地面平均相对亮度 0.0449（低于 0.06）。
// 同比例 3.2 / 2.4 测得 0.1292（高于 0.12）。2.56 / 1.92 测得 0.0933，落在 0.06–0.12。
const SCENE_SUN_I = 2.56;
const SCENE_HEMI_I = 1.92;

function mulberry32( seed ) {

	let a = seed >>> 0;
	return () => {

		a = ( a + 0x6D2B79F5 ) | 0;
		let t = Math.imul( a ^ ( a >>> 15 ), 1 | a );
		t = ( t + Math.imul( t ^ ( t >>> 7 ), 61 | t ) ) ^ t;
		return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;

	};

}

/** 4 m 一铺的石板：1024²、固定种子、低对比。平铺次数由调用方按地面尺寸设。 */
function sceneGroundTexture() {

	const S = 1024, cells = 8, cellPx = S / cells;
	const canvas = document.createElement( 'canvas' );
	canvas.width = canvas.height = S;
	const ctx = canvas.getContext( '2d' );
	const img = ctx.createImageData( S, S );
	const data = img.data;
	const rand = mulberry32( 0x51A7E );
	const shade = new Float64Array( cells * cells );
	for ( let i = 0; i < shade.length; i ++ ) shade[ i ] = rand();
	const main = [ 0x6b, 0x6a, 0x5c ], alt = [ 0x5f, 0x5e, 0x52 ], seam = [ 0x55, 0x54, 0x4a ];
	for ( let y = 0; y < S; y ++ ) {

		for ( let x = 0; x < S; x ++ ) {

			const cx = Math.min( cells - 1, Math.floor( x / cellPx ) );
			const cy = Math.min( cells - 1, Math.floor( y / cellPx ) );
			const lx = x - cx * cellPx, ly = y - cy * cellPx;
			const edge = lx < 3 || ly < 3;
			const n = ( ( x * 13 + y * 7 ) ^ ( cx * 31 + cy * 17 ) ) & 7;
			const k = shade[ cy * cells + cx ] * 0.85 + ( n / 7 ) * 0.15;
			const i = ( y * S + x ) * 4;
			data[ i ] = edge ? seam[ 0 ] : Math.round( main[ 0 ] + ( alt[ 0 ] - main[ 0 ] ) * k );
			data[ i + 1 ] = edge ? seam[ 1 ] : Math.round( main[ 1 ] + ( alt[ 1 ] - main[ 1 ] ) * k );
			data[ i + 2 ] = edge ? seam[ 2 ] : Math.round( main[ 2 ] + ( alt[ 2 ] - main[ 2 ] ) * k );
			data[ i + 3 ] = 255;

		}

	}

	ctx.putImageData( img, 0, 0 );
	const tex = new CanvasTexture( canvas );
	tex.colorSpace = SRGBColorSpace;
	tex.wrapS = tex.wrapT = RepeatWrapping;
	tex.repeat.set( 5, 5 ); // 20 m 地面，每 4 m 一铺
	tex.anisotropy = 4;
	tex.needsUpdate = true;
	return tex;

}

function capsuleMesh( hex, roughness ) {

	const radius = 0.3, height = 1.8;
	const mesh = new Mesh( new CapsuleGeometry( radius, height - radius * 2, 5, 12 ), new MeshStandardNodeMaterial( { color: hex, roughness, metalness: 0 } ) );
	mesh.position.y = height / 2;
	return mesh;

}

/** 沿两者连线把脚距收到 range 米，手与目标点保持原来的世界偏移。 */
function pullFeet( attacker, target, hand, point, range ) {

	const ax = attacker.x, az = attacker.z, bx = target.x, bz = target.z;
	const dx = bx - ax, dz = bz - az;
	const len = Math.hypot( dx, dz ) || 1;
	const ux = dx / len, uz = dz / len;
	const mx = ( ax + bx ) / 2, mz = ( az + bz ) / 2;
	const half = range / 2;
	const hox = hand.x - ax, hoy = hand.y - attacker.y, hoz = hand.z - az;
	const pox = point.x - bx, poy = point.y - target.y, poz = point.z - bz;
	attacker.x = mx - ux * half;
	attacker.z = mz - uz * half;
	target.x = mx + ux * half;
	target.z = mz + uz * half;
	hand.set( attacker.x + hox, attacker.y + hoy, attacker.z + hoz );
	point.set( target.x + pox, target.y + poy, target.z + poz );

}

function createSceneStage( { aspect, melee } ) {

	const scene = new Scene();
	scene.background = new Color( 0x56637a );
	scene.add( new HemisphereLight( 0x8fa3c0, 0x3d3a34, SCENE_HEMI_I ) );
	const sun = new DirectionalLight( 0xffe9cf, SCENE_SUN_I );
	sun.position.set( - 4, 9, 6 );
	scene.add( sun );

	const ground = new Mesh( new PlaneGeometry( 20, 20 ), new MeshStandardNodeMaterial( { map: sceneGroundTexture(), roughness: 0.9, metalness: 0 } ) );
	ground.rotation.x = - Math.PI / 2;
	ground.name = 'ground';
	scene.add( ground );

	const attacker = capsuleMesh( 0x3a4660, 0.8 );
	attacker.name = 'attacker';
	const target = capsuleMesh( 0x8a7f72, 0.8 );
	target.name = 'target';
	scene.add( attacker, target );

	const attackerFeet = new Vector3( - 4.3, 0, 0.2 );
	const targetFeet = new Vector3( 4.3, 0, 0 );
	const hand = new Vector3( - 3.7, 1.45, 0.3 );
	const point = new Vector3( 3.95, 1.25, 0.0 );
	if ( melee ) pullFeet( attackerFeet, targetFeet, hand, point, 2.5 );
	attacker.position.set( attackerFeet.x, 0.9, attackerFeet.z );
	target.position.set( targetFeet.x, 0.9, targetFeet.z );

	const fwd = new Vector3( targetFeet.x - attackerFeet.x, 0, targetFeet.z - attackerFeet.z );
	if ( fwd.lengthSq() < 1e-8 ) fwd.set( 1, 0, 0 ); else fwd.normalize();
	const side = new Vector3( - fwd.z, 0, fwd.x );
	const propMat = new MeshStandardNodeMaterial( { color: 0x4a4640, roughness: 0.9, metalness: 0 } );
	const cube = new Mesh( new BoxGeometry( 1, 1, 1 ), propMat );
	cube.position.copy( targetFeet ).addScaledVector( fwd, 3.6 ).addScaledVector( side, 0.8 );
	cube.position.y = 0.5;
	cube.name = 'prop-cube';
	const pillar = new Mesh( new BoxGeometry( 0.6, 1.2, 0.6 ), propMat );
	pillar.position.copy( targetFeet ).addScaledVector( fwd, 4.5 ).addScaledVector( side, - 0.9 );
	pillar.position.y = 0.6;
	pillar.name = 'prop-pillar';
	scene.add( cube, pillar );

	const camera = new PerspectiveCamera( 40, aspect, 0.1, 120 );
	camera.position.set( 0, 2.3, 8.6 );
	camera.lookAt( 0, 1.15, 0 );
	camera.updateMatrixWorld( true );

	return {
		scene, camera, look: 'scene',
		cameraBase: { position: camera.position.clone(), quaternion: camera.quaternion.clone() },
		casterHand: hand,
		targetPoint: point,
		attackerPos: attackerFeet.clone(),
		targetPos: targetFeet.clone(),
		lookTarget: new Vector3( 0, 1.15, 0 ),
		camPreset: null,
		floorY: 0
	};

}

export function createStage( { bg = 'dark', aspect = 16 / 9, melee = false } = {} ) {

	if ( bg === 'scene' ) return createSceneStage( { aspect, melee } );
	const look = LOOKS[ bg ] || LOOKS.dark;
	const scene = new Scene();
	scene.background = new Color( look.bg );
	scene.add( new HemisphereLight( look.sky, look.under, look.hemi ) );
	const sun = new DirectionalLight( look.sun, look.sunI );
	sun.position.set( - 4, 9, 6 );
	scene.add( sun );

	const ground = new Mesh( new PlaneGeometry( 80, 80 ), groundMaterial( look ) );
	ground.rotation.x = - Math.PI / 2;
	ground.name = 'ground';
	scene.add( ground );

	// 施法者：长袍（圆锥）+ 头 + 法杖
	const robeMat = new MeshStandardNodeMaterial( { color: 0x3b4a7a, roughness: 0.8 } );
	const skinMat = new MeshStandardNodeMaterial( { color: 0xc9a27e, roughness: 0.7 } );
	const woodMat = new MeshStandardNodeMaterial( { color: 0x5a3c22, roughness: 0.9 } );
	const caster = new Group();
	const robe = new Mesh( new ConeGeometry( 0.55, 1.6, 20 ), robeMat );
	robe.position.y = 0.8;
	const head = new Mesh( new SphereGeometry( 0.22, 20, 14 ), skinMat );
	head.position.y = 1.78;
	const staff = new Mesh( new CylinderGeometry( 0.035, 0.04, 1.9, 8 ), woodMat );
	staff.position.set( 0.45, 0.95, 0.15 );
	staff.rotation.z = - 0.12;
	caster.add( robe, head, staff );
	caster.position.set( - 4.3, 0, 0.2 );
	caster.name = 'caster';
	scene.add( caster );

	// 木桩：立柱 + 横木 + 草靶
	const dummy = new Group();
	const post = new Mesh( new CylinderGeometry( 0.09, 0.11, 2.0, 10 ), woodMat );
	post.position.y = 1.0;
	const bar = new Mesh( new BoxGeometry( 1.0, 0.1, 0.1 ), woodMat );
	bar.position.y = 1.45;
	const strawMat = new MeshStandardNodeMaterial( { color: 0xb59a5a, roughness: 1 } );
	const body = new Mesh( new CylinderGeometry( 0.32, 0.28, 0.75, 14 ), strawMat );
	body.position.y = 1.2;
	dummy.add( post, bar, body );
	dummy.position.set( 4.3, 0, 0 );
	dummy.name = 'dummy';
	scene.add( dummy );

	// 镜头取游戏里常见的中景：两端角色占画面约 3/4 宽，特效不至于缩成几个像素
	const camera = new PerspectiveCamera( 40, aspect, 0.1, 120 );
	camera.position.set( 0, 2.3, 8.6 );
	camera.lookAt( 0, 1.15, 0 );
	camera.updateMatrixWorld( true );

	const hand = new Vector3( - 3.7, 1.45, 0.3 );
	const point = new Vector3( 3.95, 1.25, 0.0 );
	if ( melee ) pullFeet( caster.position, dummy.position, hand, point, 2.5 );

	return {
		scene, camera, look: bg,
		cameraBase: { position: camera.position.clone(), quaternion: camera.quaternion.clone() },
		casterHand: hand,
		targetPoint: point,
		attackerPos: caster.position.clone(),
		targetPos: dummy.position.clone(),
		lookTarget: new Vector3( 0, 1.15, 0 ),
		camPreset: null,
		floorY: 0
	};

}

const _up = new Vector3( 0, 1, 0 );
const _fwd = new Vector3();
const _right = new Vector3();
const _look = new Vector3();
const _top = new Matrix4();

/** ?cam= 预设。距离是相机到注视点，俯角是视线低于水平面的角度。不传 preset 时不动相机。 */
export function applyCamera( stage, preset ) {

	const camera = stage.camera;
	_look.copy( stage.targetPos );
	_look.y += 1;
	_fwd.subVectors( stage.targetPos, stage.attackerPos );
	_fwd.y = 0;
	if ( _fwd.lengthSq() < 1e-8 ) _fwd.set( 1, 0, 0 ); else _fwd.normalize();
	// 右手系：右 = 前 × 上。上 × 前是左，越肩会落到攻击者左后方。
	_right.crossVectors( _fwd, _up );
	if ( _right.lengthSq() < 1e-8 ) _right.set( 1, 0, 0 ); else _right.normalize();

	const orbit = ( dist, pitchDeg, fov, yawDeg ) => {

		const pitch = pitchDeg * Math.PI / 180;
		const yaw = yawDeg * Math.PI / 180;
		const horiz = dist * Math.cos( pitch );
		const ox = - _fwd.x * Math.cos( yaw ) + _right.x * Math.sin( yaw );
		const oz = - _fwd.z * Math.cos( yaw ) + _right.z * Math.sin( yaw );
		camera.position.set( _look.x + ox * horiz, _look.y + dist * Math.sin( pitch ), _look.z + oz * horiz );
		camera.up.copy( _up );
		camera.fov = fov;
		camera.lookAt( _look );
		camera.updateProjectionMatrix();
		camera.updateMatrixWorld( true );
		stage.lookTarget.copy( _look );

	};

	if ( preset === 'action' ) orbit( 7.5, 20, 45, 32 );
	else if ( preset === 'mid' ) orbit( 6.4, 9, 40, 38 ); // 中景：注视点（靶子脚下 + 1 m）处的视野高约 4.5 m，人形约占画面高 40%（D3 默认）
	else if ( preset === 'close' ) orbit( 3.3, 5, 40, 38 ); // 近景：视野高约 2.4 m，人形约占画面高 75%
	else if ( preset === 'wuxia' ) orbit( 8.5, 17, 45, 32 );
	else if ( preset === 'far' ) orbit( 22, 30, 40, 32 );
	else if ( preset === 'iso' ) orbit( 14, 50, 35, 45 );
	else if ( preset === 'fps' ) {

		camera.position.set( stage.attackerPos.x, stage.attackerPos.y + 1.6, stage.attackerPos.z );
		camera.up.copy( _up );
		camera.fov = 80;
		camera.lookAt( _look );
		camera.updateProjectionMatrix();
		camera.updateMatrixWorld( true );
		stage.lookTarget.copy( _look );

	} else if ( preset === 'shoulder' ) {

		camera.position.copy( stage.attackerPos ).addScaledVector( _right, 0.5 ).addScaledVector( _fwd, - 1.5 );
		camera.position.y = stage.attackerPos.y + 1.7;
		camera.up.copy( _up );
		camera.fov = 60;
		camera.lookAt( _look );
		camera.updateProjectionMatrix();
		camera.updateMatrixWorld( true );
		stage.lookTarget.copy( _look );

	} else if ( preset === 'side' ) {

		const aimY = 1.5;
		camera.position.set( _look.x + _right.x * 8, aimY, _look.z + _right.z * 8 );
		camera.up.copy( _up );
		camera.fov = 45;
		stage.lookTarget.set( _look.x, aimY, _look.z );
		camera.lookAt( stage.lookTarget );
		camera.updateProjectionMatrix();
		camera.updateMatrixWorld( true );

	} else if ( preset === 'top' ) {

		camera.position.set( _look.x, _look.y + 12, _look.z );
		camera.fov = 45;
		camera.up.copy( _up );
		_top.lookAt( camera.position, _look, _fwd );
		camera.quaternion.setFromRotationMatrix( _top );
		camera.updateProjectionMatrix();
		camera.updateMatrixWorld( true );
		stage.lookTarget.copy( _look );

	} else return;

	stage.camPreset = preset;

}

export function cameraInfo( stage ) {

	const camera = stage.camera;
	const tgt = stage.lookTarget;
	const p = camera.position;
	const dx = tgt.x - p.x, dy = tgt.y - p.y, dz = tgt.z - p.z;
	const horiz = Math.hypot( dx, dz );
	return {
		preset: stage.camPreset,
		fov: camera.fov,
		distance: Math.hypot( horiz, dy ),
		pitchDeg: Math.atan2( - dy, horiz ) * 180 / Math.PI,
		position: [ p.x, p.y, p.z ],
		target: [ tgt.x, tgt.y, tgt.z ]
	};

}
