// D11 —— 流体火球 + 爆燃（与 D1 图集火球对照）（N1 N2 · S4 写实 · fire · FLUID-DESIGN v1.6 §14.3，ART-D11）
// 配方：F03 流体火球头（velocity 面片 + 实心热核 + 尾端世界系 K01 接力烟团 + 余烬）·
//       F04 流体爆燃（世界系 copyFrom 交接 + 0.12 s 膨胀冲量 + 底边 wall 贴地翻卷火环 + 浮升蘑菇云 + 贴地尘环 + M15 焦痕）·
//       D1 图集退路（池满/预算满自动走 C01b 贴图冲击，HUD 与 inspect 计数）。
// 节拍（3.6 s 一轮，与 D1 同式）：0–0.7 s 蓄力旋吸 → 0.7 s 出手（18 m/s）→ hitTime 命中交接 →
//   0–0.12 s 膨胀冲击 → 0.12–1.0 s 贴地翻卷火环 → 1.0–2.3 s 浮升转烟 → 2.3 s 回收（零残雾）。
// 按键：Space 补发一发 · V 调试视图（slab.swapMaterial）。
// URL：?d11=compare · ?gap=秒 · ?once=1 · ?noeffect=1 · ?view=sim · ?handoff=0 · ?layers=... · ?residual=1 · ?fluidperf=1 · ?backend=gpu|cpu。
import { Vector3 } from 'three/webgpu';
import { loadAtlasSet } from '../../../code/threejs/atlas.js';
import { D1_ATLAS_BASE } from './d1.js';
import { projectileAtlasDef } from '../../../code/threejs/recipes/C02b-projectile-atlas.js';
import { impactAtlasDef, scorchDecalDef } from '../../../code/threejs/recipes/C01b-impact-atlas.js';
import { fluidFireballDef } from '../../../code/threejs/recipes/F03-fluid-fireball.js';
import { fluidBlastDef } from '../../../code/threejs/recipes/F04-fluid-blast.js';
import { detectHalfFloat } from '../../../code/threejs/fluid/fluid-sim.js';
import { fluidRegistry } from '../../../code/threejs/fluid/fluid-core.js';
import {
	D11_BEATS, D11_LAYER_NAMES, D11_FLUID_LAYERS,
	computeHitTime, blastPhase, compareLaneConfig, parseD11Layers, d11LayerVisible, clampD11Gap, fireballFlashGate
} from '../../../code/threejs/recipes/fireball-core.js';

const _projTmp = new Vector3();

function projectWorld( camera, wx, wy, wz, w, h ) {

	_projTmp.set( wx, wy, wz ).project( camera );
	return [ +( ( _projTmp.x * 0.5 + 0.5 ) * w ).toFixed( 2 ), +( ( 0.5 - _projTmp.y * 0.5 ) * h ).toFixed( 2 ) ];

}

export const D11 = {
	id: 'D11',
	name: '流体火球 + 爆燃（对照 D1）',
	covers: 'N1 N2',
	style: 'S4 写实（fire）',
	recipes: 'F03 F04 K01 + D1 图集退路/对照',
	cycle: D11_BEATS.cycle,
	effectIds: { 'fluid-fireball': [ 'd11-fireball', 'd11-blast', 'd11-scorch' ] },
	async preload( { tier, renderer } = {} ) {

		await loadAtlasSet( D1_ATLAS_BASE, { tier } );
		if ( renderer ) await detectHalfFloat( renderer );

	},
	setup( { director, stage, onEvent, once = false, query } ) {

		const qs = query || ( typeof location !== 'undefined' ? new URLSearchParams( location.search ) : new URLSearchParams() );
		const d11Param = ( qs.get( 'd11' ) || '' ).toLowerCase();
		const compareMode = d11Param === 'compare';
		const onceMode = Boolean( once ) || qs.get( 'once' ) === '1';
		const noEffect = qs.get( 'noeffect' ) === '1';
		const gap = clampD11Gap( qs.get( 'gap' ) );
		const backendParam = ( qs.get( 'backend' ) || 'auto' ).toLowerCase();
		const backend = backendParam === 'cpu' || backendParam === 'gpu' ? backendParam : 'auto';
		const residualProbe = qs.get( 'residual' ) === '1';
		const fluidPerf = qs.get( 'fluidperf' ) === '1';
		let debugView = ( qs.get( 'view' ) || '' ).toLowerCase() === 'sim';
		let handoffVisible = qs.get( 'handoff' ) !== '0';
		let activeLayers = parseD11Layers( qs.get( 'layers' ) );

		const baseFrom = stage.casterHand.clone();
		const baseTo = stage.targetPoint.clone();
		const floorY = stage.floorY ?? 0;
		const hitTime = computeHitTime( baseFrom, baseTo, D11_BEATS.speed, D11_BEATS.chargeTime );

		// 并排对照 D1：D11 走后上车道、D1 走前下车道，同距同步命中且在画面内上下完全分离零重叠
		const cmpCfg = compareLaneConfig( baseFrom, baseTo );
		const from = compareMode ? new Vector3( ...cmpCfg.d11From ) : baseFrom;
		const to = compareMode ? new Vector3( ...cmpCfg.d11To ) : baseTo;
		const cmpFrom = new Vector3( ...cmpCfg.d1From );
		const cmpTo = new Vector3( ...cmpCfg.d1To );
		if ( compareMode && ! qs.get( 'cam' ) && stage && stage.camera ) {

			stage.camera.position.set( ...cmpCfg.camPos );
			stage.camera.lookAt( ...cmpCfg.camTarget );
			stage.camera.updateMatrixWorld( true );
			if ( stage.cameraBase ) {

				stage.cameraBase.position.copy( stage.camera.position );
				stage.cameraBase.quaternion.copy( stage.camera.quaternion );

			}

		}

		// 注册不撞名预设（同落点焦痕 maxPool: 1 避免连放多张余烬贴花叠画过亮）
		director.register( scorchDecalDef( { id: 'd11-scorch', maxPool: 1, preload: 1 } ) );
		director.register( impactAtlasDef( { id: 'd11-fallback-impact', scorch: 'd11-scorch', maxPool: 6, preload: 0 } ) );
		director.register( projectileAtlasDef( { id: 'd11-fallback-fireball', impact: 'd11-fallback-impact', maxPool: 6, preload: 0 } ) );
		director.register( fluidBlastDef( { id: 'd11-blast', backend, residualProbe } ) );
		director.register( fluidFireballDef( {
			id: 'd11-fireball',
			blastId: 'd11-blast',
			fallbackId: 'd11-fallback-impact',
			scorchId: 'd11-scorch',
			backend,
			residualProbe
		} ) );

		if ( compareMode ) {

			director.register( scorchDecalDef( { id: 'd1-cmp-scorch', maxPool: 4, preload: 1 } ) );
			director.register( impactAtlasDef( { id: 'd1-cmp-impact', scorch: 'd1-cmp-scorch', maxPool: 4, preload: 1 } ) );
			director.register( projectileAtlasDef( { id: 'd1-cmp-fireball', impact: 'd1-cmp-impact', maxPool: 4, preload: 1 } ) );

		}

		// 运行期追踪状态（reset 时全部归零，保证 seek 重放确定性）
		let nextCastAt = 0;
		let castCount = 0;
		let fallbackCount = 0;
		let fallbackReasons = [];
		let d11Hits = [];
		let compareHits = [];
		let stepPassesPeak = 0;
		let simsPeak = 0;
		let grantedCount = 0;
		let dimCount = 0;
		let stepCount = 0;

		function currentLayerSet() {

			return activeLayers ? new Set( activeLayers ) : null;

		}

		function allInsts( id ) {

			const out = [];
			if ( ! Array.isArray( director._all ) ) return out;
			for ( let i = 0; i < director._all.length; i ++ ) {

				const inst = director._all[ i ];
				if ( inst.def.id === id ) out.push( inst );

			}

			return out;

		}

		function activeInsts( id ) {

			return allInsts( id ).filter( ( i ) => i.slot && i.slot.active );

		}

		function syncScorchVisibility() {

			const ls = currentLayerSet();
			const show = ! debugView && d11LayerVisible( ls, 'scorch' );
			for ( const s of allInsts( 'd11-scorch' ) ) {

				if ( s.slot && s.slot.active ) s.group.visible = show;

			}

		}

		function applyLayers( list ) {

			activeLayers = Array.isArray( list ) ? [ ...list ] : null;
			const ls = currentLayerSet();
			for ( const h of allInsts( 'd11-fireball' ) ) h.setLayerSet( ls );
			for ( const b of allInsts( 'd11-blast' ) ) b.setLayerSet( ls );
			syncScorchVisibility();

		}

		function applyHandoff( on ) {

			handoffVisible = !! on;
			for ( const h of allInsts( 'd11-fireball' ) ) h.setHandoffVisible( handoffVisible );

		}

		function applyDebugView( on ) {

			debugView = !! on;
			for ( const h of allInsts( 'd11-fireball' ) ) h.setDebugView( debugView );
			for ( const b of allInsts( 'd11-blast' ) ) b.setDebugView( debugView );
			syncScorchVisibility();

		}

		function castShot() {

			if ( noEffect ) return;
			castCount ++;
			const ls = currentLayerSet();
			// 若两枚流体火球头都在飞行（maxPool=2 已满），后来者直接走 D1 图集投射+冲击退路，严禁淘汰在飞火球！
			const liveFluidHeads = activeInsts( 'd11-fireball' ).length;
			if ( liveFluidHeads >= 2 ) {

				fallbackCount ++;
				fallbackReasons.push( { t: +director.time.toFixed( 4 ), reason: 'head-pool' } );
				director.spawn( 'd11-fallback-fireball', {
					from,
					to,
					floorY,
					power: 0.32,
					scale: 0.48,
					speed: D11_BEATS.speed,
					chargeTime: D11_BEATS.chargeTime
				} );
				if ( onEvent ) onEvent( `头池已满 → D1 图集退路（第 ${fallbackCount} 次）` );
				return;

			}

			const h = director.spawn( 'd11-fireball', {
				from,
				to,
				floorY,
				shotIndex: castCount - 1,
				speed: D11_BEATS.speed,
				chargeTime: D11_BEATS.chargeTime,
				layerSet: ls,
				handoffVisible,
				debugView,
				onFallback: ( reason ) => {

					fallbackCount ++;
					fallbackReasons.push( { t: +director.time.toFixed( 4 ), reason } );
					if ( onEvent ) onEvent( `爆燃池/预算满 → D1 图集退路（第 ${fallbackCount} 次，${reason}）` );

				},
				onHit: ( info ) => {

					d11Hits.push( {
						step: stepCount,
						t: +info.t.toFixed( 4 ),
						spawnIndex: info.spawnIndex,
						usedFallback: info.usedFallback,
						flash: info.flash,
						dim: info.dim
					} );
					syncScorchVisibility();

				}
			} );

			if ( h && ! h.rejected && h._inst ) {

				if ( h._inst.dimMode ) dimCount ++;
				else grantedCount ++;

			}

			if ( compareMode ) {

				director.spawn( 'd1-cmp-fireball', {
					from: cmpFrom,
					to: cmpTo,
					floorY,
					speed: D11_BEATS.speed,
					chargeTime: D11_BEATS.chargeTime,
					scorch: 'd1-cmp-scorch'
				} );

			}

		}

		const offHit = director.on( 'hit', ( ev ) => {

			if ( ev.source === 'd1-cmp-fireball' ) {

				compareHits.push( { step: stepCount, t: +director.time.toFixed( 4 ), role: ev.role, source: ev.source } );

			} else if ( ev.source === 'd11-fallback-fireball' ) {

				d11Hits.push( { step: stepCount, t: +director.time.toFixed( 4 ), spawnIndex: ev.index, usedFallback: true, flash: 0, dim: true } );

			}

		} );

		const hook = () => {

			if ( ! noEffect ) {

				const t = director.time;
				if ( onceMode ) {

					if ( castCount === 0 && t <= 1e-6 ) {

						castShot();
						nextCastAt = Infinity;

					}

				} else if ( gap > 0 ) {

					if ( t + 1e-6 >= nextCastAt ) {

						castShot();
						nextCastAt += gap;

					}

				} else if ( t + 1e-6 >= nextCastAt ) {

					castShot();
					nextCastAt += D11_BEATS.cycle;

				}

			}

			syncScorchVisibility();
			const reg = fluidRegistry( director );
			const used = reg.used( director.tier );
			if ( used > stepPassesPeak ) stepPassesPeak = used;
			const liveSims = reg.entries.filter( ( e ) => e.granted ).length;
			if ( liveSims > simsPeak ) simsPeak = liveSims;
			stepCount ++;

		};

		function resetState() {

			nextCastAt = 0;
			castCount = 0;
			fallbackCount = 0;
			fallbackReasons = [];
			d11Hits = [];
			compareHits = [];
			stepPassesPeak = 0;
			simsPeak = 0;
			grantedCount = 0;
			dimCount = 0;
			stepCount = 0;
			fireballFlashGate( director ).reset();
			// seek(0) 重放前同步归位相机到未震屏基准姿态，确保沿速度坐标系与爆燃初朝向逐位确定性
			if ( stage && stage.camera && stage.cameraBase ) {

				stage.camera.position.copy( stage.cameraBase.position );
				stage.camera.quaternion.copy( stage.cameraBase.quaternion );
				stage.camera.updateMatrixWorld( true );

			}

		}

		function slabSnap( inst, w, h ) {

			const s = inst.slab;
			return {
				active: inst.sim.active(),
				position: [ +s.position.x.toFixed( 4 ), +s.position.y.toFixed( 4 ), +s.position.z.toFixed( 4 ) ],
				origin: [ +s.origin.x.toFixed( 4 ), +s.origin.y.toFixed( 4 ), +s.origin.z.toFixed( 4 ) ],
				T: [ +s.T.x.toFixed( 4 ), +s.T.y.toFixed( 4 ), +s.T.z.toFixed( 4 ) ],
				B: [ +s.B.x.toFixed( 4 ), +s.B.y.toFixed( 4 ), +s.B.z.toFixed( 4 ) ],
				N: [ +s.N.x.toFixed( 4 ), +s.N.y.toFixed( 4 ), +s.N.z.toFixed( 4 ) ],
				size: [ ...inst.sim.size ],
				screenQuad: s.screenQuad( stage.camera, w, h )
			};

		}

		function makeInspect() {

			const dom = director.renderer && director.renderer.domElement;
			const w = ( dom && ( dom.clientWidth || dom.width ) ) || 960;
			const h = ( dom && ( dom.clientHeight || dom.height ) ) || 540;
			const heads = allInsts( 'd11-fireball' );
			const blasts = allInsts( 'd11-blast' );
			const liveHeads = heads.filter( ( x ) => x.slot && x.slot.active );
			const liveBlasts = blasts.filter( ( x ) => x.slot && x.slot.active );
			const curHead = liveHeads[ liveHeads.length - 1 ] || null;
			const curBlast = liveBlasts[ liveBlasts.length - 1 ] || null;

			const sims = [];
			for ( let i = 0; i < heads.length; i ++ ) {

				sims.push( Object.assign( { name: `head-${i}` }, heads[ i ].sim.info() ) );

			}

			for ( let i = 0; i < blasts.length; i ++ ) {

				sims.push( Object.assign( { name: `blast-${i}` }, blasts[ i ].sim.info() ) );

			}

			const rtKb = +sims.reduce( ( s, x ) => s + ( x.allocatedKB || 0 ), 0 ).toFixed( 2 );
			const reg = fluidRegistry( director );

			// 投影头尾真实出口事件到当前帧面片侵蚀带内沿→外沿，供 common.handoff_continuity 直接使用
			const exits = [];
			for ( const hi of liveHeads ) {

				const sl = hi.slab;
				for ( const e of hi.recentExits || [] ) {

					let iw = e.world;
					let ew = [
						e.world[ 0 ] + e.outward[ 0 ] * e.bandM,
						e.world[ 1 ] + e.outward[ 1 ] * e.bandM,
						e.world[ 2 ] + e.outward[ 2 ] * e.bandM
					];
					if ( sl && e.edge === 'left' && Number.isFinite( e.localY ) ) {

						const ly = Math.min( Math.max( e.localY, 0.08 ), hi.sim.size[ 1 ] - 0.08 );
						iw = [
							sl.origin.x + sl.T.x * e.bandM + sl.B.x * ly,
							sl.origin.y + sl.T.y * e.bandM + sl.B.y * ly,
							sl.origin.z + sl.T.z * e.bandM + sl.B.z * ly
						];
						ew = [
							sl.origin.x + sl.B.x * ly,
							sl.origin.y + sl.B.y * ly,
							sl.origin.z + sl.B.z * ly
						];

					}

					const inn = projectWorld( stage.camera, iw[ 0 ], iw[ 1 ], iw[ 2 ], w, h );
					const edg = projectWorld( stage.camera, ew[ 0 ], ew[ 1 ], ew[ 2 ], w, h );
					const dx = edg[ 0 ] - inn[ 0 ], dy = edg[ 1 ] - inn[ 1 ];
					const dl = Math.hypot( dx, dy );
					if ( dl < 1e-3 ) continue;
					exits.push( {
						t: e.t,
						edgeName: e.edge,
						soot: e.soot,
						world: e.world,
						inner: inn,
						edge: edg,
						dir: [ +( dx / dl ).toFixed( 4 ), +( dy / dl ).toFixed( 4 ) ]
					} );

				}

			}

			const relaySamples = [];
			for ( const hi of liveHeads ) {

				for ( const rs of hi.relayWorldSamples || [] ) {

					relaySamples.push( {
						t: rs.t,
						world: rs.pos,
						screen: projectWorld( stage.camera, rs.pos[ 0 ], rs.pos[ 1 ], rs.pos[ 2 ], w, h )
					} );

				}

			}

			const out = {
				id: 'D11',
				t: +director.time.toFixed( 4 ),
				step: stepCount,
				cycle: D11_BEATS.cycle,
				hitTime: +hitTime.toFixed( 4 ),
				compare: compareMode,
				gap,
				once: onceMode,
				noeffect: noEffect,
				debugView,
				handoffVisible,
				fluidPerf,
				layerNames: [ ...D11_LAYER_NAMES ],
				fluidLayers: [ ...D11_FLUID_LAYERS ],
				layers: activeLayers ? [ ...activeLayers ] : null,
				casts: castCount,
				grantedCount,
				dimCount,
				fallbackCount,
				fallbackReasons: fallbackReasons.slice(),
				hits: d11Hits.slice(),
				compareHits: compareHits.slice(),
				sims,
				registry: {
					used: reg.used( director.tier ),
					budget: reg.budget( director.tier ),
					peak: reg.peak,
					stepPassesPeak,
					simsPeak
				},
				metaFluid: {
					sims,
					passes_per_step_max: stepPassesPeak,
					sims_peak: simsPeak,
					rt_kb: rtKb,
					fallbackCount
				},
				head: curHead ? Object.assign( {
					phase: curHead.phase,
					t: +curHead.t.toFixed( 4 ),
					pos: [ +curHead.pos.x.toFixed( 4 ), +curHead.pos.y.toFixed( 4 ), +curHead.pos.z.toFixed( 4 ) ],
					screenPos: projectWorld( stage.camera, curHead.pos.x, curHead.pos.y, curHead.pos.z, w, h ),
					basis: curHead.lastBasis,
					flash: curHead.flashGrant,
					dim: curHead.dimMode,
					exitTotal: curHead.exitTotal,
					relayEmitted: curHead.relayThrottle.emitted,
					relayAlive: curHead.relay.ps.particleNum,
					embersAlive: curHead.embers.ps.particleNum
				}, slabSnap( curHead, w, h ) ) : null,
				blast: curBlast ? Object.assign( {
					t: +curBlast.t.toFixed( 4 ),
					phase: blastPhase( curBlast.t ),
					mode: curBlast.slab.mode,
					flash: curBlast.flashGrant,
					dim: curBlast.dimMode,
					hitPos: [ +curBlast.hitPos.x.toFixed( 4 ), +curBlast.hitPos.y.toFixed( 4 ), +curBlast.hitPos.z.toFixed( 4 ) ],
					basePos: [ +curBlast.basePos.x.toFixed( 4 ), +curBlast.basePos.y.toFixed( 4 ), +curBlast.basePos.z.toFixed( 4 ) ],
					screenHitPos: projectWorld( stage.camera, curBlast.hitPos.x, curBlast.hitPos.y, curBlast.hitPos.z, w, h ),
					screenBasePos: projectWorld( stage.camera, curBlast.basePos.x, curBlast.basePos.y, curBlast.basePos.z, w, h )
				}, slabSnap( curBlast, w, h ) ) : null,
				exits,
				relaySamples
			};
			Object.defineProperties( out, {
				inspect: { value: makeInspect },
				setLayers: { value: applyLayers },
				setHandoff: { value: applyHandoff },
				setDebugView: { value: applyDebugView },
				probe: {
					value: async ( kind ) => {

						const res = [];
						for ( const hi of heads ) res.push( await hi.sim.probe( kind ) );
						for ( const bi of blasts ) res.push( await bi.sim.probe( kind ) );
						return res;

					}
				}
			} );
			return out;

		}

		const onKey = ( code ) => {

			if ( code === 'Space' ) { castShot(); return true; }
			if ( code === 'KeyV' ) { applyDebugView( ! debugView ); return true; }
			return false;

		};

		function note() {

			const reg = fluidRegistry( director );
			const parts = [ `pass ${reg.used( director.tier )}/${reg.budget( director.tier )}` ];
			if ( fallbackCount > 0 ) parts.push( `退路 ${fallbackCount}` );
			if ( compareMode ) parts.push( '对照 D1' );
			if ( debugView ) parts.push( 'view=sim' );
			if ( fluidPerf ) parts.push( `峰值 ${stepPassesPeak}p` );
			return parts.join( ' · ' );

		}

		return {
			hitTime,
			endTime: D11_BEATS.cycle,
			reset: resetState,
			hook,
			onKey,
			inspect: makeInspect,
			note,
			dispose() {

				if ( offHit ) offHit();

			}
		};

	}
};
