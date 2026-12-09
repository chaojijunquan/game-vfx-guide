// S1 / S2 共用的最小粒子场景：1 个 billboard 系统 + 1 个 trail 系统，固定种子，固定步长。
import * as THREE from 'three/webgpu';
import { BatchedRenderer, ParticleSystem, ConstantValue, IntervalValue, ConstantColor, Vector4, ConeEmitter, RenderMode } from 'three.quarks/webgpu';
import { mulberry32, withRandom, radialTexture } from './smoke-common.js';

export function buildQuarksScene( { seed = 7, extraBillboard = null } = {} ) {

	const rng = mulberry32( seed );
	const scene = new THREE.Scene();
	scene.background = new THREE.Color( 0x000000 );
	const camera = new THREE.PerspectiveCamera( 50, 16 / 9, 0.1, 100 );
	camera.position.set( 0, 1.5, 6 );
	camera.lookAt( 0, 1, 0 );

	const batch = new BatchedRenderer();
	scene.add( batch );
	const map = radialTexture();

	const systems = withRandom( rng, () => {

		const billboard = new ParticleSystem( Object.assign( {
			duration: 2,
			looping: true,
			startLife: new IntervalValue( 0.6, 1.2 ),
			startSpeed: new IntervalValue( 1.5, 3 ),
			startSize: new IntervalValue( 0.15, 0.35 ),
			startColor: new ConstantColor( new Vector4( 1, 0.6, 0.2, 1 ) ),
			emissionOverTime: new ConstantValue( 120 ),
			shape: new ConeEmitter( { radius: 0.2, angle: 0.4 } ),
			material: new THREE.MeshBasicMaterial( { map, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false } ),
			renderMode: RenderMode.BillBoard,
			worldSpace: true
		}, extraBillboard || {} ) );
		billboard.emitter.position.set( - 1.2, 0, 0 );
		billboard.emitter.rotation.x = - Math.PI / 2;

		const trail = new ParticleSystem( {
			duration: 2,
			looping: true,
			startLife: new IntervalValue( 0.8, 1.2 ),
			startSpeed: new IntervalValue( 2, 3 ),
			startSize: new ConstantValue( 0.08 ),
			startColor: new ConstantColor( new Vector4( 0.3, 0.7, 1, 1 ) ),
			emissionOverTime: new ConstantValue( 12 ),
			shape: new ConeEmitter( { radius: 0.1, angle: 0.6 } ),
			material: new THREE.MeshBasicMaterial( { transparent: true, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, depthWrite: false } ),
			renderMode: RenderMode.Trail,
			rendererEmitterSettings: { startLength: new ConstantValue( 20 ), followLocalOrigin: false },
			worldSpace: true
		} );
		trail.emitter.position.set( 1.2, 0, 0 );
		trail.emitter.rotation.x = - Math.PI / 2;

		scene.add( billboard.emitter, trail.emitter );
		batch.addSystem( billboard );
		batch.addSystem( trail );
		return { billboard, trail };

	} );

	const step = ( dt ) => withRandom( rng, () => batch.update( dt ) );

	// 只用于跨后端对比：两条 CPU 模拟应完全相同，像素差只能来自后端。
	const stateHash = () => {

		let h = 0;
		for ( const ps of [ systems.billboard, systems.trail ] ) {

			for ( let i = 0; i < ps.particleNum; i ++ ) {

				const p = ps.particles[ i ].position;
				h += p.x * 1.3 + p.y * 2.7 + p.z * 3.1;

			}

		}

		return +h.toFixed( 6 );

	};

	return { scene, camera, batch, systems, step, stateHash };

}
