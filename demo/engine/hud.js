// hud.js —— 实验室读数面板（DOM 叠层，不进画面读回）
// 读不到的值一律显示「N/A（原因）」，不显示 0。高亮屏占比 > 8% 变黄、> 10% 变红；闪光 > 3 次/秒变红；全屏闪警报红色。
// overdraw 两行（?meter=overdraw 或 __lab.overdraw.setLive(true) 时有数）：覆盖区 p95 > 3 层（移动上限）变黄、> 5 层（PC 上限）变红。
import { LAB_CONSTANTS, PROBE_CONSTANTS } from '../../code/threejs/meters.js';

const ROWS = [
	[ 'backend', '后端' ],
	[ 'tier', '档位' ],
	[ 'frame', '帧耗时' ],
	[ 'draw', 'draw call' ],
	[ 'particles', '在场粒子' ],
	[ 'cover', 'VFX 覆盖率' ],
	[ 'bright', '高亮屏占比' ],
	[ 'flash', '闪光 / 秒' ],
	[ 'alarm', '全屏闪警报' ],
	[ 'odRasterized', 'overdraw 光栅' ],
	[ 'odSurviving', 'overdraw 可见' ],
	[ 'hit', 'hit 事件' ]
];

export class Hud {

	constructor( host ) {

		this.host = host;
		this.cells = {};
		const table = document.createElement( 'div' );
		table.className = 'hud-table';
		for ( const [ key, label ] of ROWS ) {

			const row = document.createElement( 'div' );
			row.className = 'hud-row';
			const l = document.createElement( 'span' );
			l.className = 'hud-label';
			l.textContent = label;
			const v = document.createElement( 'span' );
			v.className = 'hud-value';
			v.dataset.key = key;
			row.append( l, v );
			table.append( row );
			this.cells[ key ] = v;

		}

		this.note = document.createElement( 'div' );
		this.note.className = 'hud-note';
		host.append( table, this.note );

	}

	set( key, text, level = '' ) {

		const c = this.cells[ key ];
		if ( ! c ) return;
		if ( c.textContent !== text ) c.textContent = text;
		const cls = 'hud-value' + ( level ? ' ' + level : '' );
		if ( c.className !== cls ) c.className = cls;

	}

	setNote( text ) {

		if ( this.note.textContent !== text ) this.note.textContent = text;

	}

	/** v：lab 汇总的读数。 */
	update( v ) {

		this.set( 'backend', v.backend + ( v.capsNote ? '（compute 降级）' : '' ), v.capsNote ? 'warn' : '' );
		this.set( 'tier', v.auto ? `auto → ${v.tier}${v.tierReason ? '（' + v.tierReason + '）' : ''}` : v.tier );
		const cpu = v.cpuMs != null ? `CPU ${v.cpuMs.toFixed( 1 )} ms` : 'CPU N/A';
		const gpu = v.gpuMs != null ? `GPU ${v.gpuMs.toFixed( 2 )} ms（时间戳量化，参考）` : 'GPU N/A（时间戳不可用）';
		this.set( 'frame', `${cpu} · ${gpu}` );
		this.set( 'draw', v.drawCalls != null ? String( v.drawCalls ) : 'N/A' );
		this.set( 'particles', `${v.particles}（峰值 ${v.peakParticles}）` );
		if ( ! v.meterAvailable ) {

			const why = `N/A（${v.meterReason || '后端不支持'}）`;
			for ( const k of [ 'cover', 'bright', 'flash', 'alarm' ] ) this.set( k, why, 'na' );

		} else {

			const r = v.readings, p = v.peaks;
			this.set( 'cover', r.coveragePct == null ? 'N/A（等待首个样本）' : `${r.coveragePct.toFixed( 2 )}%（峰值 ${p.coveragePct.toFixed( 2 )}%）`, r.coveragePct == null ? 'na' : '' );
			const b = r.brightPct, pb = p.brightPct;
			const lvl = ( x ) => ( x > PROBE_CONSTANTS.max_vfx_screen_coverage_pct ? 'bad' : x > LAB_CONSTANTS.hud_warn_bright_pct ? 'warn' : 'ok' );
			this.set( 'bright', b == null ? 'N/A（等待首个样本）' : `${b.toFixed( 2 )}%（峰值 ${pb.toFixed( 2 )}%）`, b == null ? 'na' : lvl( Math.max( b, pb ) ) );
			const f = r.flashes1s, pf = p.flashes1s;
			this.set( 'flash', f == null ? 'N/A（等待首个样本）' : `${f}（峰值 ${pf}）`, f == null ? 'na' : pf > PROBE_CONSTANTS.max_flashes_per_sec ? 'bad' : 'ok' );
			this.set( 'alarm', r.alarm ? `警报：${r.alarmReason}` : p.alarms ? `无（累计 ${p.alarms} 次：${p.alarmReasons.slice( - 2 ).join( '、' )}）` : '无', r.alarm || p.alarms ? 'bad' : 'ok' );

		}

		this.updateOverdraw( v.overdraw );
		const h = v.lastHit;
		this.set( 'hit', h ? `${h.role} · 建议 shake ${h.shake} / hitStop ${h.hitStop} s${v.hitfeelOff ? '（hitfeel=off：消费端置 0）' : ''}` : '—' );

	}

	/** overdraw 读数：rasterized（光栅化的全部片元，预算口径）与 surviving（输出看得见的片元）。o：lab 汇总的 { live, available, reason, readings, peaks }。 */
	updateOverdraw( o ) {

		const keys = { rasterized: 'odRasterized', surviving: 'odSurviving' };
		for ( const [ mode, key ] of Object.entries( keys ) ) {

			if ( ! o || ! o.live && o.available !== false ) {

				this.set( key, '—（?meter=overdraw 打开）', 'na' );
				continue;

			}

			if ( o.available === false ) {

				this.set( key, `N/A（${o.reason || '后端不支持'}）`, 'na' );
				continue;

			}

			const r = o.readings && o.readings.total ? o.readings.total[ mode ] : null;
			if ( ! r ) {

				this.set( key, 'N/A（等待首个样本）', 'na' );
				continue;

			}

			const pk = o.peaks[ mode ];
			const lvl = Math.max( r.p95, pk.p95 ) > 5 ? 'bad' : Math.max( r.p95, pk.p95 ) > 3 ? 'warn' : 'ok';
			this.set( key, `p95 ${r.p95} 层 · 平均 ${r.fragmentsPerCovered.toFixed( 2 )} · 最大 ${r.max} · 覆盖 ${r.coveredPct.toFixed( 2 )}%（峰值 p95 ${pk.p95}）`, lvl );

		}

	}

}
