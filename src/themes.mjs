// Named theme presets: `theme: dark` or `theme: {preset: dark, box: '#123'}`.
import { DEFAULT_THEME } from './measure.mjs';

const fills = (box, reg, op) => ({ box, reg, op, gate: op });
export const THEMES = {
  light: DEFAULT_THEME,
  dark: { ...DEFAULT_THEME, stroke: '#d4d4d4', bg: '#1e1e1e', text: '#ececec', bubble: '#1e1e1e', ...fills('#24425f', '#2a4d2a', '#5c4520'), groupFill: '#262a31', groupStroke: '#8a9bb0' },
  mono: { ...DEFAULT_THEME, ...fills('#fff', '#fff', '#fff'), groupFill: '#fff', groupStroke: '#555' },
  print: { ...DEFAULT_THEME, wire: 1.6, ...fills('#e8e8e8', '#d6d6d6', '#f4f4f4'), groupFill: '#fafafa', groupStroke: '#666' },
  blueprint: { ...DEFAULT_THEME, stroke: '#e6f0ff', bg: '#15407a', text: '#fff', bubble: '#15407a', ...fills('#1d5294', '#1d5294', '#2560a8'), muted: '#a8b8cc', groupFill: '#18488a', groupStroke: '#9cc3ff' },
};
