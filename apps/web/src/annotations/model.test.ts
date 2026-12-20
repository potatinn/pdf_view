import { describe, expect, test } from 'vitest';
import { eraseInk, hitsInk, inkPath, simplify, translate, type InkData } from './model.ts';
import { AnnotationStore } from './store.ts';

const line = (points: number[]): InkData => ({
  color: '#000000',
  width: 2,
  opacity: 1,
  highlighter: false,
  pressure: false,
  points,
});
// Linha horizontal de x=0 a x=100 na altura y=50.
const horizontal = line([0, 50, 0.5, 100, 50, 0.5]);

describe('geometria', () => {
  test('acerta o traço considerando a espessura', () => {
    expect(hitsInk(horizontal, 50, 51.4, 0.5)).toBe(true);
    expect(hitsInk(horizontal, 50, 55, 0.5)).toBe(false);
    expect(hitsInk(horizontal, 120, 50, 5)).toBe(false);
  });

  test('borracha parcial corta o traço em dois pedaços', () => {
    const pieces = eraseInk(horizontal, 50, 50, 5)!;
    expect(pieces).toHaveLength(2);
    const [left, right] = pieces;
    expect(left![0]).toBe(0);
    expect(Math.max(...left!.filter((_, i) => i % 3 === 0))).toBeLessThan(44);
    expect(Math.min(...right!.filter((_, i) => i % 3 === 0))).toBeGreaterThan(56);
    expect(right!.at(-3)).toBe(100);
  });

  test('borracha parcial fora do traço não muda nada e na ponta só encurta', () => {
    expect(eraseInk(horizontal, 50, 80, 5)).toBeNull();
    const pieces = eraseInk(horizontal, 100, 50, 5)!;
    expect(pieces).toHaveLength(1);
    expect(Math.max(...pieces[0]!.filter((_, i) => i % 3 === 0))).toBeLessThan(95);
  });

  test('apagar um ponto isolado remove tudo', () => {
    expect(eraseInk(line([10, 10, 0.5]), 10, 10, 3)).toEqual([]);
  });

  test('simplificação mantém extremos e mudanças de pressão', () => {
    const straight = [0, 0, 0.5, 1, 0, 0.5, 2, 0, 0.5, 3, 0, 0.5];
    expect(simplify(straight)).toEqual([0, 0, 0.5, 3, 0, 0.5]);
    const pressured = [0, 0, 0.2, 1, 0, 0.9, 2, 0, 0.2];
    expect(simplify(pressured)).toEqual(pressured);
  });

  test('gera caminho SVG e move o traço', () => {
    expect(inkPath(horizontal)).toMatch(/^M[\d.]+ [\d.]+Q/);
    expect(inkPath({ ...horizontal, highlighter: true })).toBe('M0 50L100 50');
    const moved = translate({ id: 'a', page: 1, type: 'ink', data: horizontal }, 10, -5);
    expect(moved.data).toMatchObject({ points: [10, 45, 0.5, 110, 45, 0.5] });
  });
});

describe('desfazer e refazer', () => {
  const ink = (id: string, color = '#000000') => ({ id, page: 1, type: 'ink' as const, data: { ...horizontal, color } });

  test('cada transação vira um passo, e o salvamento recebe só o resultado final', () => {
    const store = new AnnotationStore();
    const saved: unknown[][] = [];
    store.onPersist = (changes) => saved.push(changes);

    store.set(ink('a'));
    store.begin();
    store.remove('a');
    store.set(ink('b'));
    store.set(ink('c'));
    store.remove('c'); // criada e apagada no mesmo gesto: não chega ao servidor
    store.commit();

    expect(store.all().map((a) => a.id)).toEqual(['b']);
    expect(saved).toHaveLength(2);
    expect(saved[1]).toHaveLength(2);

    store.undo();
    expect(store.all().map((a) => a.id)).toEqual(['a']);
    store.undo();
    expect(store.all()).toEqual([]);
    expect(store.canUndo).toBe(false);
    store.redo();
    store.redo();
    expect(store.all().map((a) => a.id)).toEqual(['b']);
    expect(saved).toHaveLength(6);
  });

  test('nova alteração apaga o refazer; cancelar volta ao estado anterior', () => {
    const store = new AnnotationStore();
    store.set(ink('a'));
    store.undo();
    store.set(ink('b'));
    expect(store.canRedo).toBe(false);
    store.begin();
    store.set(ink('b', '#ff0000'));
    store.rollback();
    expect((store.get('b')!.data as InkData).color).toBe('#000000');
  });

  test('a lista por página só muda quando a página muda', () => {
    const store = new AnnotationStore();
    store.set(ink('a'));
    const before = store.byPage(1);
    const other = store.byPage(2);
    store.set({ ...ink('b'), page: 2 });
    expect(store.byPage(1)).toBe(before);
    expect(store.byPage(2)).not.toBe(other);
  });
});
