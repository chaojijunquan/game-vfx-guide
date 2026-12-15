// D12 —— 天雷：分形分叉闪电 + 余辉 + 电离烟（N12 N1 N13 · S8 暗黑 thunder · ART-D12 · FLUID-DESIGN §14.4）
// 每发 bolt 独立 bornAt / 4 s 生命周期；?gap 只决定下一发 spawn，绝不截断在跑实例。
// 电离烟追踪最近一次命中；V 切换流体调试；URL：?gap=秒 · ?view=sim · ?layers=... · ?backend=gpu|cpu。
import { Vector3 } from 'three/webgpu';
import { lightningDef } from '../../../code/threejs/recipes/C08-lightning.js';
import { ionSmokeDef } from '../../../code/threejs/recipes/F05-ion-smoke.js';
import {
	D12_CYCLE, D12_BEATS, D12_TIERS, D12_LAYER_NAMES, D12_FLUID_LAYERS, parseD12Layers, clampGap
} from '../../../code/threejs/recipes/bolt-core.js';

export const D12 = {
	id: 'D12',
	name: '天雷：分形分叉闪电 + 余辉 + 电离烟',
	covers: 'N12 N1 N13',
	style: 'S8 暗黑（thunder）',
	recipes: 'C08 F05 K01',
	cycle: D12_CYCLE,
	camera: 'mid',
	effectIds: { bolt: [ 'bolt', 'ion' ] },
	groupMeta: { bolt: { start: 0, post: true, bright: 'all' } },

	async preload() {},

	setup( { director, stage, query = null } ) {

		const q = ( k ) => ( query ? query.get( k ) : null );
		const gap = clampGap( q( 'gap' ) );
		const backend = q( 'backend' ) === 'cpu' ? 'cpu' : q( 'backend' ) === 'gpu' ? 'gpu' : 'auto';
		let debugView = q( 'view' ) === 'sim';
		let activeLayers = parseD12Layers( q( 'layers' ), q( 'handoff' ) );

		const scene = stage.scene;
		const hidden = [];
		for ( const name of [ 'dummy', 'caster', 'attacker' ] ) {

			const o = scene.getObjectByName( name );
			if ( o && o.visible ) { o.visible = false; hidden.push( o ); }

		}
		const floorY = stage.floorY ?? 0;
		const T = stage.targetPos.clone().setY( floorY );
		if ( stage.look === 'scene' ) T.z += 0.65;
		const simCamera = director.camera.clone();
		const syncSimCamera = () => {

			simCamera.position.copy( stage.cameraBase.position );
			simCamera.quaternion.copy( stage.cameraBase.quaternion );
			simCamera.updateMatrixWorld( true );

		};

		director.register( lightningDef( { id: 'bolt', maxPool: 16 } ) );
		director.register( ionSmokeDef( { id: 'ion', backend } ) );

		let bolts = [], ionH = null, lastBi = null, soloBorn = null;
		let nextCastT = 0, castIndex = 0, firstHitT = Infinity, lastHitT = - Infinity;
		let castStats = { casts: 0, rejects: 0, approved: 0, lastGrantT: - 100 };
		let seenDecisions = new Set();
		const instOf = ( h ) => ( h && h.active ? h._inst : null );
		const currentLayerSet = () => ( activeLayers ? new Set( activeLayers ) : null );

		function applyLayers() {

			for ( const h of bolts ) {

				const bi = instOf( h );
				if ( bi ) bi.setLayerSet( soloBorn !== null && bi.bornAt !== soloBorn ? new Set() : currentLayerSet() );

			}
			const ii = instOf( ionH );
			if ( ii ) ii.setLayerSet( currentLayerSet() );

		}

		function spawnBolt( t0 ) {

			const h = director.spawn( 'bolt', {
				position: T, bornAt: t0, castIndex, layerSet: currentLayerSet(), simCamera
			} );
			bolts.push( h );
			castStats.casts ++;

		}

		function spawnAll() {

			syncSimCamera();
			bolts = [];
			ionH = director.spawn( 'ion', { position: T, groundY: floorY, layerSet: currentLayerSet(), debugView, simCamera } );
			nextCastT = 0; castIndex = 0; firstHitT = Infinity; lastHitT = - Infinity;
			castStats = { casts: 0, rejects: 0, approved: 0, lastGrantT: - 100 };
			seenDecisions = new Set();
			lastBi = null;
			soloBorn = null;
			spawnBolt( 0 );
			nextCastT = gap > 0 ? gap : D12_CYCLE;
			castIndex = 1;
			firstHitT = D12_BEATS.hit;
			lastHitT = D12_BEATS.hit;

		}

		function updateCasts( t ) {

			const interval = gap > 0 ? gap : D12_CYCLE;
			while ( t + 1e-6 >= nextCastT ) {

				const hitT = nextCastT + D12_BEATS.hit;
				firstHitT = Math.min( firstHitT, hitT );
				lastHitT = Math.max( lastHitT, hitT );
				spawnBolt( nextCastT );
				nextCastT += interval;
				castIndex ++;

			}
			for ( const h of bolts ) {

				const bi = instOf( h );
				if ( ! bi ) continue;
				lastBi = bi;
				if ( bi._castK >= 0 && ! seenDecisions.has( bi._castK ) ) {

					seenDecisions.add( bi._castK );
					if ( bi._granted && bi._flashGrant > 0 ) castStats.approved ++;
					else castStats.rejects ++;
					castStats.lastGrantT = Math.max( castStats.lastGrantT, bi._lastGrantT );

				}

			}
			bolts = bolts.filter( ( h ) => h && h.active );

		}

		const _tmp = new Vector3();
		function project( x, y, z, w, h ) {

			_tmp.set( x, y, z ).project( stage.camera );
			return [ ( _tmp.x * 0.5 + 0.5 ) * w, ( 0.5 - _tmp.y * 0.5 ) * h ];

		}

		function groundBox( radius, w, h ) {

			const pts = [];
			for ( const [ sx, sz ] of [ [ - 1, - 1 ], [ 1, - 1 ], [ 1, 1 ], [ - 1, 1 ] ] ) {

				pts.push( project( T.x + sx * radius, floorY + 0.02, T.z + sz * radius, w, h ) );

			}
			const xs = pts.map( ( p ) => p[ 0 ] ), ys = pts.map( ( p ) => p[ 1 ] );
			return [ Math.min( ...xs ), Math.min( ...ys ), Math.max( ...xs ), Math.max( ...ys ) ];

		}

		function driveIon( t ) {

			const ii = instOf( ionH );
			if ( ! ii ) return;
			const age = t - lastHitT;
			let scale = 0, heatScale = 0, opacity = 0;
			if ( age >= 0 && age <= 4 ) {

				scale = age <= 2.5 ? Math.min( 1, age * 8 ) * Math.min( 1, Math.max( 0, 2.5 - age ) * 2 + 0.1 ) : 0;
				heatScale = age <= 0.6 ? Math.min( 1, age * 12 ) * Math.max( 0.12, 1 - age / 0.6 ) : 0;
				opacity = age < 0.15 ? 0 : age < 0.45 ? 0.35 * ( age - 0.15 ) / 0.3 : age <= 3.4 ? 1 : Math.max( 0, 1 - ( age - 3.4 ) / 0.6 );

			}
			const progress = Number.isFinite( firstHitT ) ? Math.min( 1, Math.max( 0, ( t - firstHitT ) / 1.5 ) ) : 0;
			ii.setDrive( { scale, heatScale, progress, opacity } );

		}

		function makeInspect() {

			const bi = bolts.length ? instOf( bolts[ bolts.length - 1 ] ) || lastBi : lastBi;
			const ii = instOf( ionH );
			const w = director.renderer && director.renderer.domElement ? director.renderer.domElement.clientWidth || 1280 : 1280;
			const h = director.renderer && director.renderer.domElement ? director.renderer.domElement.clientHeight || 720 : 720;
			const sims = [];
			if ( ii ) sims.push( Object.assign( { name: 'ion' }, ii.sim.info() ) );
			const line = bi && bi.boltMesh.userData.lineMetrics ? bi.boltMesh.userData.lineMetrics : { minPx: 0, rawMinPx: 0, foldGain: 0 };
			const out = {
				id: 'D12', t: +director.time.toFixed( 4 ), gap, debugView, beats: D12_BEATS,
				phase: bi ? bi._phase || 'idle' : 'idle',
				scorchHotVisible: bi ? !! bi.scorchMesh.visible : false,
				effectiveGranted: bi ? !! ( bi._granted && bi._flashGrant > 0 ) : false,
				layerNames: [ ...D12_LAYER_NAMES ], fluidLayers: [ ...D12_FLUID_LAYERS ],
				layers: activeLayers ? [ ...activeLayers ] : null,
				branches: bi ? {
					count: bi._branchCount, levels: D12_TIERS[ director.tier ].branchLevels,
					minLinePx: +line.minPx.toFixed( 3 ), rawMinLinePx: +line.rawMinPx.toFixed( 3 ), foldGain: +line.foldGain.toFixed( 3 )
				} : null,
				flashGate: { ...castStats, lastGrantT: +castStats.lastGrantT.toFixed( 4 ), activeBolts: bolts.length },
				castStates: bolts.map( ( h ) => { const b = instOf( h ); return b ? {
					bornAt: b.bornAt, phase: b._phase, effectiveGranted: !! ( b._granted && b._flashGrant > 0 )
				} : null; } ).filter( Boolean ),
				lightDelta: bi ? +bi._lightDelta.toFixed( 4 ) : 0,
				ionProgress: ii ? ii.progress : 0,
				arcs: [ groundBox( 1.1, w, h ) ],
				impactScreen: project( T.x, floorY + 0.05, T.z, w, h ),
				channelTopScreen: project( T.x + 0.12, floorY + 7.2, T.z, w, h ),
				fluid: {
					sims,
					totalAllocatedKB: +sims.reduce( ( s, x ) => s + ( x.allocatedKB || 0 ), 0 ).toFixed( 2 ),
					totalStepPasses: sims.reduce( ( s, x ) => s + ( x.granted ? ( x.passesPerStep || 0 ) : 0 ), 0 )
				},
				slab: ii ? { screenQuad: ii.slab.screenQuad( stage.camera, w, h ), active: ii.sim.active(), backend: ii.sim.info().backend } : null
			};
			Object.defineProperties( out, {
				inspect: { value: () => makeInspect() },
				probe: { value: async ( kind ) => {

					const inst = instOf( ionH );
					if ( ! inst || ! inst.sim.active() ) return kind === 'nan' ? [ 0 ] : null;
					if ( kind === 'nan' ) return [ await inst.sim.probe( 'nan' ) ];
					const arr = await inst.sim.probe( kind );
					return Array.from( arr );

				} },
				setSoloCast: { value: ( bornAt ) => {

					soloBorn = Number.isFinite( bornAt ) ? bornAt : null;
					applyLayers();
					return soloBorn;

				} },
				setLayers: { value: ( list ) => {

					activeLayers = Array.isArray( list ) ? list.filter( ( x ) => D12_LAYER_NAMES.includes( x ) ) : null;
					applyLayers();
					return activeLayers ? [ ...activeLayers ] : null;

				} },
				setDebugView: { value: ( on ) => {

					debugView = !! on;
					const inst = instOf( ionH );
					if ( inst ) inst.setDebugView( debugView );
					return debugView;

				} }
			} );
			return out;

		}

		return {
			hitTime: D12_BEATS.hit,
			endTime: D12_CYCLE,
			reset() { spawnAll(); driveIon( 0 ); },
			hook() { syncSimCamera(); updateCasts( director.time ); driveIon( director.time ); },
			sync() {},
			onKey( code ) {

				if ( code === 'KeyV' ) {

					debugView = ! debugView;
					const inst = instOf( ionH );
					if ( inst ) inst.setDebugView( debugView );
					return true;

				}
				return false;

			},
			inspect: makeInspect,
			note() {

				const parts = [ `gap=${gap}` ];
				if ( debugView ) parts.push( 'view=sim' );
				if ( activeLayers ) parts.push( `layers=${activeLayers.join( ',' )}` );
				return parts.join( ' · ' );

			},
			dispose() { for ( const o of hidden ) o.visible = true; }
		};

	}
};
