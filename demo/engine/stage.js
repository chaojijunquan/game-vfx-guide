// stage.js —— 实验室舞台：地面、施法者、木桩、相机、暗场 / 正午两套光照。全部程序生成，不用外部素材。
import {
	Scene, Color, PerspectiveCamera, Mesh, Group, PlaneGeometry, CylinderGeometry, ConeGeometry, SphereGeometry, BoxGeometry,
	MeshStandardNodeMaterial, HemisphereLight, DirectionalLight, Vector3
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

export function createStage( { bg = 'dark', aspect = 16 / 9 } = {} ) {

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

	return {
		scene, camera, look: bg,
		cameraBase: { position: camera.position.clone(), quaternion: camera.quaternion.clone() },
		casterHand: new Vector3( - 3.7, 1.45, 0.3 ),
		targetPoint: new Vector3( 3.95, 1.25, 0.0 ),
		floorY: 0
	};

}
