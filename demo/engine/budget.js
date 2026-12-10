// budget.js —— 实验室预算 JSON（vfx_budget_check.py 的输入格式）的组装。纯函数，不碰 three（tests/engine/budget.test.mjs）。
//
// lab.js 的 budgetJson() 从 Director 实读每个特效组的数据（probe），交给这里拼成预算 JSON。p2-notes §8.6 第 2 条：
// 贴图清单、particles_note、duration_ms 不再写死 —— 贴图按配方材质里实际挂着的贴图去重求和，说明由各子特效的系统名与发射参数拼出，
// 时长取实测寿命（spawn 到正常回收），draw call 取整段实际画出的峰值（档位与可见性都算进去，Director.footprint）。
//
// probe：{ id, start_ms, flash_times_ms, post_passes, particles（整段峰值）, has_low_tier_fallback?,
//          group: { drawCalls（整段峰值，组内批去重）, drawCallsMax }（Director 的组足迹）,
//          defs: [ { id, tierMask（null = 三档都出）, systems: [{ name, baseBurst?, baseRate?, spacing?, bursts? }], meshes: [名字],
//                    textures: [{ key, kb }], footprint: { emitters, drawCalls, drawCallsMax }, life: { maxLifeS, ends }, peakParticles,
//                    systems[].trail?（尾迹带段数）, ribbons?: [名字]（刀光带，ENG-3） } ],
//          layer_count?, layer_lint?, strips?: [{ name, kind }]（条带清单，Director.layerManifest，ENG-3）, bright_coverage_pct?, fullscreen_flash? }
import { TIER_MULT } from '../../code/threejs/director-core.js';

export const DRAW_CALLS_NOTE = '单特效 draw_calls = 这个特效组里各实例在同一个固定步里真会画的网格数 + 用到且有在场粒子的 quarks 批数（组内同一个批只算一次），'
	+ '取整段峰值（Director.trackFootprint / footprint）：档位关掉的网格、出场前后隐藏的网格、没有粒子的批都不算；结构上限（网格数 + 批数）另记在 '
	+ 'draw_calls_max。整帧 frame_draw_calls 是 renderer.info.render.drawCalls 的峰值，另含场景物体、后处理的全屏绘制和软粒子深度载体；'
	+ '几个特效共用一个批时整帧里只画一次，所以各特效 draw_calls 相加可能多于整帧里特效那一部分（_meta.draw_calls_frame：vfx_peak 是全部特效去重后的峰值，non_vfx_peak 是每帧「整帧 − 当帧特效」的峰值，frame_peak <= vfx_peak + non_vfx_peak）';
export const DURATION_NOTE = 'duration_ms = 特效组里各预设实例从 spawn 到正常回收（update 返回 false）的最长寿命（Director 按固定步记），'
	+ '要至少完整播完一次才有；没量到就不写这个字段（预算脚本记缺失），不回退到估算值';
export const TEXTURE_NOTE = 'texture_kb = 特效组里各预设的网格材质、quarks 批材质与源材质上实际挂着的贴图（深度贴图、渲染目标除外）按贴图去重，'
	+ '每张按 RGBA8 + mipmap 估（textures.js textureKB）；清单在 textures';

const inTier = ( def, tier ) => ! def.tierMask || def.tierMask.includes( tier );

export function activeDefs( probe, tier ) {

	return probe.defs.filter( ( d ) => inTier( d, tier ) );

}

/** 当前档出现的子特效用到的贴图，按 key 去重。 */
export function uniqueTextures( probe, tier ) {

	const seen = new Map();
	for ( const d of activeDefs( probe, tier ) ) for ( const t of d.textures || [] ) {

		const prev = seen.get( t.key );
		if ( prev ) prev.defs.push( d.id );
		else seen.set( t.key, { key: t.key, kb: t.kb, defs: [ d.id ] } );

	}

	return [ ...seen.values() ];

}

/** 一个特效组的预算条目。 */
export function effectEntry( probe, tier ) {

	const defs = activeDefs( probe, tier );
	const e = { id: probe.id, particles: probe.particles };
	e.emitters = defs.reduce( ( s, d ) => s + ( d.footprint ? d.footprint.emitters : 0 ), 0 );
	if ( probe.group && Number.isFinite( probe.group.drawCalls ) ) e.draw_calls = probe.group.drawCalls;
	if ( probe.group && Number.isFinite( probe.group.drawCallsMax ) ) e.draw_calls_max = probe.group.drawCallsMax;
	e.post_passes = probe.post_passes;
	e.texture_kb = uniqueTextures( probe, tier ).reduce( ( s, t ) => s + t.kb, 0 );
	let life = 0;
	for ( const d of defs ) if ( d.life && d.life.ends > 0 && d.life.maxLifeS > life ) life = d.life.maxLifeS;
	if ( life > 0 ) e.duration_ms = Math.round( life * 1000 );
	e.flash_times_ms = probe.flash_times_ms;
	e.start_ms = probe.start_ms;
	e.has_low_tier_fallback = probe.has_low_tier_fallback ?? true;
	for ( const k of [ 'layer_count', 'layer_lint', 'strips', 'bright_coverage_pct', 'fullscreen_flash' ] ) if ( probe[ k ] !== undefined ) e[ k ] = probe[ k ];
	return e;

}

function systemText( s ) {

	const parts = [];
	if ( s.baseBurst ) parts.push( `爆发 ${s.baseBurst}` );
	if ( s.bursts ) parts.push( `爆点表 ${s.bursts} 次` );
	if ( s.baseRate ) parts.push( `${+s.baseRate.toFixed( 2 )}/s` );
	if ( s.spacing ) parts.push( `每 ${+s.spacing.toFixed( 3 )} m 一颗` );
	const name = s.trail ? `${s.name}（尾迹带 ${s.trail} 段）` : s.name;
	return parts.length ? `${name} ${parts.join( ' + ' )}` : name;

}

function defText( d, tier ) {

	const ribbons = d.ribbons && d.ribbons.length ? `（含刀光带 ${d.ribbons.length} 条）` : '';
	const body = d.systems.length
		? d.systems.map( systemText ).join( '、' ) + ( d.meshes && d.meshes.length ? `；网格 ${d.meshes.length} 个${ribbons}` : '' )
		: `纯网格 ${d.meshes ? d.meshes.length : 0} 个${ribbons}`;
	const mask = d.tierMask ? `；只在 ${d.tierMask.join( ' / ' )} 出${inTier( d, tier ) ? '' : '，本档不出'}` : '';
	return `${d.id}（${body}${mask}）`;

}

/** particles_note：各组的子特效、系统名与 high 档发射参数（配方里写的 baseBurst / baseRate / spacing / 爆点表），加本档实测峰值。 */
export function particlesNote( probes, tier ) {

	return probes.map( ( p ) => `${p.id} = ${p.defs.map( ( d ) => defText( d, tier ) ).join( ' + ' )}，本档峰值 ${p.particles} 颗` ).join( '；' )
		+ `（发射参数是配方的 high 档基数，med / low 乘发射乘子 ${TIER_MULT.med} / ${TIER_MULT.low}）`;

}

/** 整份预算 JSON。scene / accessibility 原样放进去；meta 合进 _meta。 */
export function buildBudgetJson( { platform = 'pc', tier, effects, scene = {}, accessibility = {}, meta = {} } ) {

	const textures = {};
	for ( const p of effects ) textures[ p.id ] = uniqueTextures( p, tier );
	return {
		platform,
		tier,
		effects: effects.map( ( p ) => effectEntry( p, tier ) ),
		scene,
		accessibility,
		_meta: Object.assign( {}, meta, {
			particles_note: particlesNote( effects, tier ),
			textures,
			texture_kb: TEXTURE_NOTE,
			draw_calls: DRAW_CALLS_NOTE,
			duration_ms: DURATION_NOTE
		} )
	};

}
