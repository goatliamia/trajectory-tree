import { ui } from './i18n.mjs';
export const CONTEXT_CATEGORIES = [
  { key: 'system', label: ui('系统提示'), color: '#7065c6' },
  { key: 'tools', label: ui('工具定义'), color: '#bf8b32' },
  { key: 'user', label: ui('用户输入'), color: '#4c946d' },
  { key: 'inject', label: ui('运行时注入'), color: '#ab6ba4' },
  { key: 'skill', label: ui('技能内容'), color: '#cf7950' },
  { key: 'assistant', label: ui('模型输出（含思考）'), color: '#5286bf' },
  { key: 'tool', label: ui('工具输出'), color: '#39a29b' },
];
