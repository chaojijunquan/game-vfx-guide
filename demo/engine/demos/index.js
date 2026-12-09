// 示范清单。D2–D8 先列出、禁用，P2c 实现（设计书 §3.2）。
import { D1 } from './d1.js';

export const DEMOS = [
	D1,
	{ id: 'D2', name: '三连刀光', disabled: true },
	{ id: 'D3', name: '溶解消失', disabled: true },
	{ id: 'D4', name: '护盾受击', disabled: true },
	{ id: 'D5', name: '落地冲击波', disabled: true },
	{ id: 'D6', name: '预警法阵 → 陨石', disabled: true },
	{ id: 'D7', name: '像素冲刺斩', disabled: true },
	{ id: 'D8', name: '冰冻 + 火把 + 拾取 + 高亮', disabled: true }
];
