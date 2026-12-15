// D13 —— 风刃 + 尘卷（N5 N2 N3 N13 · S3 赛璐璐 wind · ART-D13 · FLUID-DESIGN §14.5）。
import { Vector3 } from 'three/webgpu';
import { windWakeDef } from '../../../code/threejs/recipes/F06-wind-wake.js';
import { dustDevilDef } from '../../../code/threejs/recipes/F07-dust-devil.js';
import {
	D13_CYCLE, D13_BEATS, D13_LAYER_NAMES, D13_FLUID_LAYERS, D13_TIERS, parseD13Layers, clampGap, funnelProfile
} from '../../../code/threejs/recipes/wind-core.js';

export const D13 = {
	id: 'D13',
	name: '风刃 + 尘卷（狂风）',
	covers: 'N5 N2 N3 N13',
	style: 'S3 赛璐璐（wind）',
	recipes: 'F06 F07 T1 K01 distortion',
	cycle: D13_CYCLE,
	camera: 'mid',
	effectIds: { wind: [ 'wake', 'devil' ] },
	groupMeta: { wind: { start: 0, post: true, bright: 'all' } },

	async preload() {},

	setup( { director, stage, query = null } ) {

		const q = ( k ) => ( query ? query.get( k ) : null );
		const gap = clampGap( q( 'gap' ) );
		const mode = [ 'blade', 'devil', 'both' ].includes( q( 'd13' ) ) ? q( 'd13' ) : 'both';
		let debugView = q( 'view' ) === 'sim';
		let activeLayers = parseD13Layers( q( 'layers' ), q( 'handoff' ) );
		const hidden = [];
		for ( const name of [ 'caster', 'attacker' ] ) {

			const o = stage.scene.getObjectByName( name );
			if ( o && o.visible ) { o.visible = false; hidden.push( o ); }

		}
		const floorY = stage.floorY ?? 0;
		const T = stage.targetPos.clone().setY( floorY );
		const wakePos = T.clone().add( new Vector3( - 4.2, 0.02, 0 ) );
		const bladeOrigin = T.clone().add( new Vector3( - 8.4, 0, 0 ) );
		const devilPos = T.clone().add( new Vector3( 2.2, 0, - 3.2 ) );
		if ( stage.look === 'scene' ) devilPos.z += 0.45;
		director.register( windWakeDef( { id: 'wake', maxPool: 28 } ) );
		director.register( dustDevilDef( { id: 'devil', backend: 'gpu', maxPool: 28 } ) );
		let wakes = [], devils = [], nextCastT = 0, castIndex = 0;
		let stats = { spawns: 0, casts: 0, rejects: 0, approved: 0, lastGrantT: - 100 };
		const flashClock = { nextT: 0 };
		let seen = new Set();
		const instOf = ( h ) => ( h && h.active ? h._inst : null );
		const currentLayerSet = () => ( activeLayers ? new Set( activeLayers ) : null );

		function applyLayers() {

			for ( const h of [ ...wakes, ...devils ] ) { const i = instOf( h ); if ( i ) i.setLayerSet( currentLayerSet() ); }

		}

		function spawnCycle( bornAt ) {

			if ( mode !== 'devil' ) wakes.push( director.spawn( 'wake', { position: wakePos, origin: bladeOrigin, bornAt, castIndex, layerSet: currentLayerSet(), debugView, flashClock } ) );
			if ( mode !== 'blade' ) devils.push( director.spawn( 'devil', { position: devilPos, bornAt, castIndex, layerSet: currentLayerSet(), debugView } ) );
			stats.spawns ++;
			castIndex ++;

		}

		function spawnAll() {

			wakes = []; devils = []; nextCastT = 0; castIndex = 0;
			stats = { spawns: 0, casts: 0, rejects: 0, approved: 0, lastGrantT: - 100 };
			flashClock.nextT = 0;
			seen = new Set();
			spawnCycle( 0 );
			nextCastT = gap > 0 ? gap : D13_CYCLE;

		}

		function updateCasts( t ) {

			const interval = gap > 0 ? gap : D13_CYCLE;
			while ( t + 1e-6 >= nextCastT ) { spawnCycle( nextCastT ); nextCastT += interval; }
			for ( const h of wakes ) {

				const w = instOf( h );
				if ( ! w || w._castK < 0 || seen.has( w._castK ) || ! w._hitSent ) continue;
				seen.add( w._castK );
				stats.casts ++;
				if ( w._granted ) stats.approved ++; else stats.rejects ++;
				stats.lastGrantT = Math.max( stats.lastGrantT, w._lastGrantT );

			}
			wakes = wakes.filter( ( h ) => h && h.active );
			devils = devils.filter( ( h ) => h && h.active );

		}

		function latest() {

			for ( let i = wakes.length - 1; i >= 0; i -- ) { const w = instOf( wakes[ i ] ); if ( w ) return w; }
			return null;

		}

		function latestDevil() {

			for ( let i = devils.length - 1; i >= 0; i -- ) { const d = instOf( devils[ i ] ); if ( d ) return d; }
			return null;

		}

		function makeInspect() {

			const w = latest(), d = latestDevil(), sims = [];
			if ( w ) { const info = w.sim.info(); sims.push( Object.assign( { name: 'wake-cpu', cpuMs: +w.cpuMs.toFixed( 4 ), cpuPassesPerStep: info.passesPerStep }, info, { passesPerStep: 0 } ) ); }
			if ( d ) sims.push( Object.assign( { name: 'devil-gpu' }, d.sim.info() ) );
			const width = director.renderer && director.renderer.domElement ? director.renderer.domElement.clientWidth || 1280 : 1280;
			const height = director.renderer && director.renderer.domElement ? director.renderer.domElement.clientHeight || 720 : 720;
			const localT = d ? d.t : director.time;
			const profile = funnelProfile( 0, localT );
			const out = {
				id: 'D13', t: +director.time.toFixed( 4 ), gap, mode, debugView, beats: D13_BEATS,
				layerNames: [ ...D13_LAYER_NAMES ], fluidLayers: [ ...D13_FLUID_LAYERS ], layers: activeLayers ? [ ...activeLayers ] : null,
				phase: localT < 3 ? 'blade' : localT < 5.8 ? 'devil' : localT < 6.6 ? 'roping' : 'scar',
				flashGate: { ...stats, activeWake: wakes.length, activeDevils: devils.length },
				blade: w ? { speedLines: w.speedMesh.count, distortion: !! w.distortMesh.userData.vfxWant, granted: w._granted, hitSent: w._hitSent, hitVisible: w.hitMesh.visible,
					wakeVisible: w.wakeMesh.visible, speedVisible: w.speedMesh.visible, leavesVisible: w.leafMesh.visible, wakeFade: +w.uniforms.wakeFade.value.toFixed( 4 ) } : { speedLines: 0, distortion: false, granted: false, hitSent: false, hitVisible: false, wakeVisible: false, speedVisible: false, leavesVisible: false, wakeFade: 0 },
				leaves: w ? {
					count: w.leafMesh.count, maxError: w.leafError, wakeLag: +w.wakeLag.toFixed( 4 ), bladeX: w.bladeX,
					samples: w._leaves.slice( 0, w.leafMesh.count ).map( ( p ) => ( { x: p.sampleX, z: p.sampleZ, vx: p.sampleVX, vz: p.sampleVZ } ) )
				} : { count: 0, maxError: 0, wakeLag: 0, samples: [] },
				cpuField: { backend: w ? w.sim.info().backend : 'cpu', grid: w ? w.sim.info().res : [ 0, 0 ] },
				profile: {
					gain: profile.gain, neckWidth: +profile.neckWidth.toFixed( 4 ), topWidth: +profile.topWidth.toFixed( 4 ), skirtWidth: +profile.skirtWidth.toFixed( 4 ),
					rows: Array.from( { length: 12 }, ( _, i ) => +funnelProfile( ( i + 0.5 ) / 12 * 3.8, localT ).width.toFixed( 4 ) )
				},
				spiral: d ? { omega: D13_TIERS[ director.tier ].spiralOmega, angularSignRatio: d.angularSignRatio, bands: D13_TIERS[ director.tier ].bands } : { omega: D13_TIERS[ director.tier ].spiralOmega, angularSignRatio: 0, bands: D13_TIERS[ director.tier ].bands },
				fluid: {
					sims,
					totalAllocatedKB: +sims.reduce( ( s, x ) => s + ( x.allocatedKB || 0 ), 0 ).toFixed( 2 ),
					totalStepPasses: sims.reduce( ( s, x ) => s + ( x.granted && x.backend !== 'cpu' ? ( x.passesPerStep || 0 ) : 0 ), 0 )
				},
				slab: d ? { screenQuad: d.slab.screenQuad( stage.camera, width, height ), active: d.sim.active(), backend: d.sim.info().backend } : null,
				wakeSlab: w ? { screenQuad: w.slab.screenQuad( stage.camera, width, height ), active: w.sim.active(), backend: w.sim.info().backend } : null
			};
			Object.defineProperties( out, {
				inspect: { value: () => makeInspect() },
				sampleCpu: { value: ( x, z ) => w ? w.sim.sampleVelocity( x - wakePos.x, wakePos.z - z ) : [ 0, 0 ] },
				probe: { value: async ( kind ) => {
					const arr = [];
					for ( const i of [ w, d ] ) if ( i && i.sim.active() ) {
						if ( kind === 'nan' ) arr.push( await i.sim.probe( 'nan' ) );
						else arr.push( Array.from( await i.sim.probe( kind ) ) );
					}
					return arr;
				} },
				setLayers: { value: ( list ) => {
					activeLayers = Array.isArray( list ) ? list.filter( ( x ) => D13_LAYER_NAMES.includes( x ) ) : null;
					applyLayers();
					return activeLayers ? [ ...activeLayers ] : null;
				} },
				setDebugView: { value: ( on ) => {
					debugView = !! on;
					for ( const h of [ ...wakes, ...devils ] ) { const i = instOf( h ); if ( i ) i.setDebugView( debugView ); }
					return debugView;
				} }
			} );
			return out;

		}

		return {
			hitTime: D13_BEATS.bladeHit,
			endTime: D13_CYCLE,
			reset() { spawnAll(); },
			hook() { updateCasts( director.time ); },
			sync() {},
			onKey( code ) {
				if ( code === 'KeyB' && mode !== 'devil' ) { wakes.push( director.spawn( 'wake', { position: wakePos, origin: bladeOrigin, bornAt: director.time, castIndex: castIndex ++, layerSet: currentLayerSet(), debugView, flashClock } ) ); return true; }
				if ( code === 'KeyG' && mode !== 'blade' ) { devils.push( director.spawn( 'devil', { position: devilPos, bornAt: director.time - 3.0, castIndex: castIndex ++, layerSet: currentLayerSet(), debugView } ) ); return true; }
				if ( code === 'KeyV' ) { makeInspect().setDebugView( ! debugView ); return true; }
				return false;
			},
			inspect: makeInspect,
			note() {
				const parts = [ `mode=${mode}`, `gap=${gap}` ];
				if ( debugView ) parts.push( 'view=sim' );
				if ( activeLayers ) parts.push( `layers=${activeLayers.join( ',' )}` );
				return parts.join( ' · ' );
			},
			dispose() { for ( const o of hidden ) o.visible = true; }
		};

	}
};
