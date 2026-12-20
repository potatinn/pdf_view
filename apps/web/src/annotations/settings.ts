import { useSyncExternalStore } from 'react';
import type { FontName } from './model.ts';

export type Tool = 'read' | 'pen' | 'highlighter' | 'eraser' | 'text' | 'attach' | 'select';

export interface Settings {
  tool: Tool;
  pen: { color: string; width: number };
  highlighter: { color: string; width: number };
  eraser: { mode: 'stroke' | 'partial'; size: number };
  text: { font: FontName; size: number; color: string };
  /** Com caneta detectada, o dedo só rola e amplia, a não ser que isto esteja ligado. */
  fingerDraw: boolean;
  penDetected: boolean;
}

export const PEN_COLORS = ['#1a1a1a', '#1f4fd8', '#d32f2f', '#2e7d32', '#ef6c00', '#7b1fa2', '#ffffff'];
export const HIGHLIGHTER_COLORS = ['#ffd43b', '#69db7c', '#74c0fc', '#f783ac', '#ffa94d'];
export const ERASER_SIZES = [8, 16, 32];

const KEY = 'ferramentas';
const defaults: Settings = {
  tool: 'read',
  pen: { color: PEN_COLORS[1]!, width: 2 },
  highlighter: { color: HIGHLIGHTER_COLORS[0]!, width: 14 },
  eraser: { mode: 'stroke', size: 16 },
  text: { font: 'sans', size: 14, color: '#1a1a1a' },
  fingerDraw: false,
  penDetected: false,
};

function load(): Settings {
  try {
    // A ferramenta sempre começa em "Ler", para um toque não riscar o PDF sem querer.
    return { ...defaults, ...JSON.parse(localStorage.getItem(KEY) ?? '{}'), tool: 'read' };
  } catch {
    return defaults;
  }
}

let settings = load();
const listeners = new Set<() => void>();

export const getSettings = () => settings;

export function updateSettings(change: Partial<Settings>): void {
  settings = { ...settings, ...change };
  const { tool: _tool, ...saved } = settings;
  localStorage.setItem(KEY, JSON.stringify(saved));
  listeners.forEach((l) => l());
}

export function useSettings(): Settings {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => settings,
  );
}
