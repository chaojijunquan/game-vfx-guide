// fluid-light.js —— FluidLight：由注入参数推出的 CPU 光源模型（FLUID-DESIGN v1.6 §9.2），不读 GPU、不读墙钟。
//
// 光强 = Σ 源的 fuel × heat × 档位系数，一阶低通（τ 0.25 s）× (1 + 0.12 · flicker(seed, step))；颜色取色带在平均温度处；
// 位置 = 源强度加权中心 + 0.35 m 上方（世界）。闪动 ±12%、≤ 4 Hz 平滑（flicker 每 15 步一个格点，地面照度相对变化 < 0.10）。
// 接 director.light() 光池：handle 由配方在 start 里申请、在 onHide 里还；本类只算数（纯部分 fluidLightModel 在 Node 可测）。
import { Color } from 'three/webgpu';
import { flicker, fireRampCpu, rampU } from './fluid-core.js';

export const FLUID_LIGHT = Object.freeze( { tau: 0.25, flicker: 0.12, lift: 0.35, gain: 3.2, tier: Object.freeze( { high: 1, med: 0.9, low: 0.75 } ), tempRef: 1.6 } );

/**
 * 纯函数一步：st = { level }（低通状态），sources = setSources 的原始列表，返回 { intensity, color: [r, g, b] 线性, offset: [x, y]（相对发射体锚点的面片米，+lift 后）}。
 */
export function fluidLightModel( st, sources, { dt, seed, step, tier = 'high', ambientScale = 1 } ) {

	let sum = 0, wx = 0, wy = 0, tw = 0;
	for ( const s of sources || [] ) {

		const w = ( s.fuel || 0 ) * ( s.heat || 0 );
		sum += w;
		const at = s.at || [ 0, 0 ];
		wx += w * at[ 0 ]; wy += w * at[ 1 ];
		tw += w * ( s.heat || 0 );

	}

	const target = sum * ( FLUID_LIGHT.tier[ tier ] ?? 1 );
	const a = 1 - Math.exp( - dt / FLUID_LIGHT.tau );
	st.level = ( st.level ?? 0 ) + ( target - ( st.level ?? 0 ) ) * a;
	const fl = 1 + FLUID_LIGHT.flicker * flicker( seed >>> 0, step );
	const meanT = sum > 0 ? tw / sum * FLUID_LIGHT.tempRef : 0;
	const color = fireRampCpu( rampU( meanT ) );
	return {
		intensity: st.level * fl * FLUID_LIGHT.gain * ambientScale,
		color,
		offset: sum > 0 ? [ wx / sum, wy / sum + FLUID_LIGHT.lift ] : [ 0, FLUID_LIGHT.lift ]
	};

}

export class FluidLight {

	/** slab：FluidSlab（取面片坐标系与发射体位置）；o = { tier, ambientScale }。 */
	constructor( slab, o = {} ) {

		this.slab = slab;
		this.tier = o.tier || 'high';
		this.ambientScale = o.ambientScale ?? 1;
		this.st = { level: 0 };
		this.color = new Color();
		this.out = { intensity: 0, color: [ 1, 0.4, 0.1 ], world: [ 0, 0, 0 ] };

	}

	reset() {

		this.st.level = 0;

	}

	/** 每个固定步：按 sim 当前源算一步，写进 handle（director.light() 的句柄，可选）。 */
	update( dt, handle = null ) {

		const sim = this.slab.sim;
		const r = fluidLightModel( this.st, sim.sources, { dt, seed: sim.seed, step: sim.advanced, tier: sim.tier, ambientScale: this.ambientScale } );
		const p = this.slab.position, T = this.slab.T, B = this.slab.B;
		this.out.intensity = r.intensity;
		this.out.color = r.color;
		this.out.world = [ p.x + T.x * r.offset[ 0 ] + B.x * r.offset[ 1 ], p.y + T.y * r.offset[ 0 ] + B.y * r.offset[ 1 ], p.z + T.z * r.offset[ 0 ] + B.z * r.offset[ 1 ] ];
		if ( handle && handle.light ) {

			const L = handle.light;
			L.position.set( ...this.out.world );
			this.color.setRGB( r.color[ 0 ], r.color[ 1 ], r.color[ 2 ] );
			L.color.copy( this.color );
			handle.peak = r.intensity;

		}

		return this.out;

	}

}
