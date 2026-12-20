import {
  eraseInk,
  hitsInk,
  inkPath,
  newId,
  roundPoints,
  simplify,
  translate,
  type Annotation,
  type InkAnnotation,
  type TextAnnotation,
} from './model.ts';
import { getSettings, updateSettings, type Tool } from './settings.ts';
import type { AnnotationStore } from './store.ts';

export interface InputEnv {
  container: HTMLDivElement;
  store: AnnotationStore;
  pageInfo: (page: number) => {
    div: HTMLDivElement;
    viewport: { width: number; height: number; convertToPdfPoint(x: number, y: number): number[] };
  } | null;
  /** Pixels de tela por unidade do PDF no zoom atual. */
  pixelsPerUnit: () => number;
  /** Ferramenta de anexo: escolher o arquivo para este ponto. */
  onAttach: (page: number, x: number, y: number) => void;
}

/** Converte um ponto da tela para as coordenadas do PDF na página. */
export function clientToPdf(info: NonNullable<ReturnType<InputEnv['pageInfo']>>, x: number, y: number): [number, number] {
  const rect = info.div.getBoundingClientRect();
  const vx = ((x - rect.left) * info.viewport.width) / rect.width;
  const vy = ((y - rect.top) * info.viewport.height) / rect.height;
  const [px, py] = info.viewport.convertToPdfPoint(vx, vy);
  return [px!, py!];
}

type Gesture =
  | { kind: 'draw'; page: number; points: number[]; pressure: boolean; highlighter: boolean; path: SVGPathElement; frame: number }
  | { kind: 'erase'; page: number; last: [number, number] }
  | { kind: 'pan'; x: number; y: number; startX: number; startY: number; time: number; tap: boolean; vx: number; vy: number }
  | { kind: 'tap'; page: number; x: number; y: number; startX: number; startY: number; target: string | null }
  | { kind: 'move'; page: number; start: [number, number]; originals: Annotation[]; moved: boolean; startX: number; startY: number }
  | { kind: 'resize'; page: number; start: [number, number]; original: TextAnnotation; side: 'e' | 'w' }
  | { kind: 'marquee'; page: number; startX: number; startY: number; box: HTMLDivElement };

const TAP_SLOP = 8;
/** Contato maior que isso (em pixels) é tratado como palma da mão. */
const PALM_SIZE = 60;
const HIT_TOLERANCE = 8;
const DOUBLE_TAP = 350;
/** Velocidade máxima da inércia, em pixels por milissegundo. */
const MAX_GLIDE = 4;

/**
 * Traduz caneta, dedo e mouse em ações de anotação.
 * Com caneta detectada, o dedo só rola e amplia (a não ser que "Dedo desenha" esteja
 * ligado), e qualquer toque enquanto a caneta encosta na tela é ignorado (palma da mão).
 */
export class InputController {
  private env: InputEnv;
  private gestures = new Map<number, Gesture>();
  private touches = new Set<number>();
  private penDown = false;
  private abort = new AbortController();
  private momentum = 0;
  private cursor: HTMLDivElement;
  private lastTap = { id: '', time: 0 };

  constructor(env: InputEnv) {
    this.env = env;
    const { container } = env;
    const options = { capture: true, signal: this.abort.signal };
    container.addEventListener('pointerdown', (e) => this.down(e), options);
    container.addEventListener('pointermove', (e) => this.move(e), options);
    container.addEventListener('pointerup', (e) => this.up(e), options);
    container.addEventListener('pointercancel', (e) => this.cancel(e), options);
    container.addEventListener('pointerleave', () => (this.cursor.hidden = true), options);
    container.addEventListener('dblclick', (e) => this.doubleClick(e), options);
    // Impede o menu de contexto e a seleção de texto ao segurar o dedo com uma ferramenta ativa.
    // Rolar com a roda ou o touchpad interrompe a inércia.
    container.addEventListener('wheel', () => cancelAnimationFrame(this.momentum), { passive: true, signal: this.abort.signal });
    container.addEventListener('contextmenu', (e) => this.tool !== 'read' && e.preventDefault(), options);
    this.cursor = document.createElement('div');
    this.cursor.className = 'eraser-cursor';
    this.cursor.hidden = true;
    container.parentElement!.append(this.cursor);
  }

  destroy(): void {
    this.abort.abort();
    cancelAnimationFrame(this.momentum);
    this.cursor.remove();
  }

  private get tool(): Tool {
    return getSettings().tool;
  }

  /* ---------- Conversões ---------- */

  private pageAt(x: number, y: number): number | null {
    for (const el of document.elementsFromPoint(x, y)) {
      const page = el.closest<HTMLElement>('.page');
      if (page && this.env.container.contains(page)) return Number(page.dataset.pageNumber);
    }
    return null;
  }

  private toPdf(page: number, x: number, y: number): [number, number] {
    return clientToPdf(this.env.pageInfo(page)!, x, y);
  }

  private units(pixels: number): number {
    return pixels / this.env.pixelsPerUnit();
  }

  /* ---------- Eventos ---------- */

  private down(e: PointerEvent): void {
    const tool = this.tool;
    if (tool === 'read') return;
    const target = e.target as HTMLElement;
    if (target.closest('[contenteditable]')) return;
    // O clipe abre o painel do anexo com um toque (exceto em "Selecionar", que o move).
    if (tool !== 'select' && target.closest('.ann-pin')) return;
    cancelAnimationFrame(this.momentum);

    if (e.pointerType === 'pen') {
      if (!getSettings().penDetected) updateSettings({ penDetected: true });
      this.penDown = true;
      // A palma pode ter encostado antes da caneta.
      for (const [id, g] of this.gestures) if (this.isTouchGesture(id)) this.drop(id, g);
    }
    if (e.pointerType === 'touch') {
      this.touches.add(e.pointerId);
      const palm = e.width > PALM_SIZE || e.height > PALM_SIZE;
      if (this.penDown || palm) return e.preventDefault();
      if (this.touches.size > 1) {
        // Dois dedos: a pinça cuida do zoom e da rolagem.
        for (const [id, g] of this.gestures) this.drop(id, g);
        return;
      }
    }
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    e.preventDefault();
    const page = this.pageAt(e.clientX, e.clientY);
    const fingerNavigates = e.pointerType === 'touch' && getSettings().penDetected && !getSettings().fingerDraw;
    const eraserButton = e.pointerType === 'pen' && (e.buttons & 32) !== 0;

    let gesture: Gesture | null = null;
    if (fingerNavigates || !page) {
      gesture = e.pointerType === 'touch' ? this.startPan(e) : null;
      // Um toque rápido do dedo ainda seleciona ou cria texto.
      if (gesture?.kind === 'pan' && page && (tool === 'select' || tool === 'text' || tool === 'attach')) gesture.tap = true;
    } else if (eraserButton || tool === 'eraser') {
      this.env.store.begin();
      const point = this.toPdf(page, e.clientX, e.clientY);
      gesture = { kind: 'erase', page, last: point };
      this.eraseAt(page, point);
    } else if (tool === 'pen' || tool === 'highlighter') {
      gesture = this.startDraw(e, page, tool === 'highlighter');
    } else if (tool === 'text' || tool === 'attach') {
      gesture = { kind: 'tap', page, x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, target: this.textAt(target) };
    } else if (tool === 'select') {
      gesture = this.startSelect(e, page, target);
    }
    if (!gesture) return;
    this.gestures.set(e.pointerId, gesture);
    try {
      this.env.container.setPointerCapture(e.pointerId);
    } catch {
      // Eventos sintéticos (testes) não têm captura.
    }
  }

  private move(e: PointerEvent): void {
    this.updateCursor(e);
    const g = this.gestures.get(e.pointerId);
    if (!g) return;
    e.preventDefault();
    switch (g.kind) {
      case 'draw': {
        for (const ev of coalesced(e)) {
          const [x, y] = this.toPdf(g.page, ev.clientX, ev.clientY);
          g.points.push(x, y, pressureOf(ev));
        }
        g.frame ||= requestAnimationFrame(() => {
          g.frame = 0;
          g.path.setAttribute('d', inkPath(this.inkData(g)));
        });
        break;
      }
      case 'erase': {
        const [x, y] = this.toPdf(g.page, e.clientX, e.clientY);
        // Percorre o caminho entre os eventos, para um movimento rápido não pular traços.
        const radius = this.units(getSettings().eraser.size / 2);
        const steps = Math.max(1, Math.ceil(Math.hypot(x - g.last[0], y - g.last[1]) / radius));
        for (let i = 1; i <= steps; i++) {
          this.eraseAt(g.page, [g.last[0] + ((x - g.last[0]) * i) / steps, g.last[1] + ((y - g.last[1]) * i) / steps]);
        }
        g.last = [x, y];
        break;
      }
      case 'pan': {
        const now = performance.now();
        const dx = e.clientX - g.x;
        const dy = e.clientY - g.y;
        if (Math.hypot(e.clientX - g.startX, e.clientY - g.startY) > TAP_SLOP) g.tap = false;
        this.env.container.scrollBy(-dx, -dy);
        const dt = Math.max(1, now - g.time);
        g.vx = 0.8 * (dx / dt) + 0.2 * g.vx;
        g.vy = 0.8 * (dy / dt) + 0.2 * g.vy;
        Object.assign(g, { x: e.clientX, y: e.clientY, time: now });
        break;
      }
      case 'tap':
        if (Math.hypot(e.clientX - g.startX, e.clientY - g.startY) > TAP_SLOP) {
          this.gestures.set(e.pointerId, { ...this.startPan(e), tap: false });
        }
        break;
      case 'move': {
        const [x, y] = this.toPdf(g.page, e.clientX, e.clientY);
        if (!g.moved && Math.hypot(e.clientX - g.startX, e.clientY - g.startY) < TAP_SLOP / 2) return;
        g.moved = true;
        for (const original of g.originals) this.env.store.set(translate(original, x - g.start[0], y - g.start[1]));
        break;
      }
      case 'resize': {
        const [x] = this.toPdf(g.page, e.clientX, e.clientY);
        const dx = x - g.start[0];
        const { data } = g.original;
        const width = Math.max(20, g.side === 'e' ? data.width + dx : data.width - dx);
        const left = g.side === 'w' ? data.x + data.width - width : data.x;
        this.env.store.set({ ...g.original, data: { ...data, width: Math.round(width), x: Math.round(left * 100) / 100 } });
        break;
      }
      case 'marquee': {
        const [l, r] = [Math.min(g.startX, e.clientX), Math.max(g.startX, e.clientX)];
        const [t, b] = [Math.min(g.startY, e.clientY), Math.max(g.startY, e.clientY)];
        const area = g.box.parentElement!.getBoundingClientRect();
        Object.assign(g.box.style, {
          left: `${l - area.left}px`,
          top: `${t - area.top}px`,
          width: `${r - l}px`,
          height: `${b - t}px`,
        });
        break;
      }
    }
  }

  private up(e: PointerEvent): void {
    if (e.pointerType === 'pen') this.penDown = false;
    this.touches.delete(e.pointerId);
    const g = this.gestures.get(e.pointerId);
    if (!g) return;
    this.gestures.delete(e.pointerId);
    const { store } = this.env;
    switch (g.kind) {
      case 'draw': {
        cancelAnimationFrame(g.frame);
        g.path.remove();
        const data = this.inkData(g);
        data.points = simplify(roundPoints(data.points), this.units(0.3));
        store.set({ id: newId(), page: g.page, type: 'ink', data });
        break;
      }
      case 'erase':
        store.commit();
        break;
      case 'pan':
        if (g.tap) this.tap(e, this.pageAt(e.clientX, e.clientY));
        else this.glide(g.vx, g.vy);
        break;
      case 'tap':
        this.tap(e, g.page, g.target);
        break;
      case 'move':
        if (g.moved) store.commit();
        else {
          store.rollback();
          const id = g.originals.length === 1 ? g.originals[0]!.id : '';
          const now = performance.now();
          // Toque duplo numa caixa de texto: editar.
          const double = id && this.lastTap.id === id && now - this.lastTap.time < DOUBLE_TAP;
          if (double && g.originals[0]!.type === 'text') this.edit(id);
          // Depois de um toque duplo, a contagem recomeça.
          this.lastTap = double ? { id: '', time: 0 } : { id, time: now };
        }
        break;
      case 'resize':
        store.commit();
        break;
      case 'marquee':
        this.finishMarquee(g, e);
        break;
    }
  }

  private cancel(e: PointerEvent): void {
    if (e.pointerType === 'pen') this.penDown = false;
    this.touches.delete(e.pointerId);
    const g = this.gestures.get(e.pointerId);
    if (g) this.drop(e.pointerId, g);
  }

  /** Abandona um gesto sem deixar marcas (por exemplo, a palma que encostou antes da caneta). */
  private drop(id: number, g: Gesture): void {
    this.gestures.delete(id);
    if (g.kind === 'draw') {
      cancelAnimationFrame(g.frame);
      g.path.remove();
    } else if (g.kind === 'erase' || g.kind === 'move' || g.kind === 'resize') {
      this.env.store.rollback();
    } else if (g.kind === 'marquee') {
      g.box.remove();
    }
  }

  private isTouchGesture(id: number): boolean {
    return this.touches.has(id);
  }

  private doubleClick(e: MouseEvent): void {
    if (this.tool !== 'select') return;
    const target = e.target as HTMLElement;
    const { selection } = this.env.store;
    const selectedText = selection.length === 1 && this.env.store.get(selection[0]!)?.type === 'text' ? selection[0]! : null;
    const id = this.textAt(target) ?? (target.closest('.ann-selection') ? selectedText : null);
    if (id) this.edit(id);
  }

  /* ---------- Ferramentas ---------- */

  private startDraw(e: PointerEvent, page: number, highlighter: boolean): Gesture | null {
    const host = this.env.pageInfo(page)?.div.querySelector('.ann-live');
    if (!host) return null;
    const settings = getSettings();
    const style = highlighter ? settings.highlighter : settings.pen;
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    if (highlighter) {
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', style.color);
      path.setAttribute('stroke-width', String(style.width));
      path.setAttribute('stroke-opacity', '0.4');
      path.setAttribute('stroke-linecap', 'round');
      path.setAttribute('stroke-linejoin', 'round');
    } else {
      path.setAttribute('fill', style.color);
    }
    host.append(path);
    const [x, y] = this.toPdf(page, e.clientX, e.clientY);
    const g: Gesture = {
      kind: 'draw',
      page,
      points: [x, y, pressureOf(e)],
      pressure: e.pointerType === 'pen' && !highlighter,
      highlighter,
      path,
      frame: 0,
    };
    path.setAttribute('d', inkPath(this.inkData(g)));
    return g;
  }

  private inkData(g: Extract<Gesture, { kind: 'draw' }>): InkAnnotation['data'] {
    const settings = getSettings();
    const style = g.highlighter ? settings.highlighter : settings.pen;
    return {
      color: style.color,
      width: style.width,
      opacity: g.highlighter ? 0.4 : 1,
      highlighter: g.highlighter,
      pressure: g.pressure,
      points: [...g.points],
    };
  }

  private eraseAt(page: number, [x, y]: [number, number]): void {
    const { store } = this.env;
    const { mode, size } = getSettings().eraser;
    const radius = this.units(size / 2);
    for (const a of store.byPage(page)) {
      if (a.type !== 'ink') continue;
      if (mode === 'stroke') {
        if (hitsInk(a.data, x, y, radius)) store.remove(a.id);
        continue;
      }
      const pieces = eraseInk(a.data, x, y, radius);
      if (!pieces) continue;
      store.remove(a.id);
      for (const points of pieces) store.set({ id: newId(), page, type: 'ink', data: { ...a.data, points } });
    }
  }

  private startPan(e: PointerEvent): Extract<Gesture, { kind: 'pan' }> {
    const now = performance.now();
    return { kind: 'pan', x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, time: now, tap: false, vx: 0, vy: 0 };
  }

  /** Rolagem com inércia depois de soltar o dedo. */
  private glide(vx: number, vy: number): void {
    let last = performance.now();
    const step = (now: number) => {
      const dt = now - last;
      last = now;
      vx *= 0.95 ** (dt / 16);
      vy *= 0.95 ** (dt / 16);
      if (Math.hypot(vx, vy) < 0.02) return;
      this.env.container.scrollBy(-vx * dt, -vy * dt);
      this.momentum = requestAnimationFrame(step);
    };
    // Limita a velocidade: eventos muito próximos no tempo dariam um arremesso exagerado.
    const speed = Math.hypot(vx, vy);
    if (speed > MAX_GLIDE) [vx, vy] = [(vx / speed) * MAX_GLIDE, (vy / speed) * MAX_GLIDE];
    if (speed > 0.1) this.momentum = requestAnimationFrame(step);
  }

  private textAt(target: HTMLElement): string | null {
    const el = target.closest<HTMLElement>('.ann-text');
    return el?.dataset.annId ?? null;
  }

  private hitAt(page: number, target: HTMLElement, x: number, y: number): string | null {
    const element = target.closest<HTMLElement>('.ann-text, .ann-pin')?.dataset.annId;
    if (element) return element;
    const [px, py] = this.toPdf(page, x, y);
    const tolerance = this.units(HIT_TOLERANCE);
    const items = this.env.store.byPage(page);
    for (let i = items.length - 1; i >= 0; i--) {
      const a = items[i]!;
      if (a.type === 'ink' && hitsInk(a.data, px, py, tolerance)) return a.id;
    }
    return null;
  }

  private startSelect(e: PointerEvent, page: number, target: HTMLElement): Gesture {
    const { store } = this.env;
    const handle = target.closest<HTMLElement>('[data-handle]')?.dataset.handle as 'e' | 'w' | undefined;
    const selected = store.selection.map((id) => store.get(id)).filter((a): a is Annotation => !!a);
    const start = this.toPdf(page, e.clientX, e.clientY);
    if (handle && selected[0]?.type === 'text') {
      store.begin();
      return { kind: 'resize', page, start, original: selected[0], side: handle };
    }
    const hit = this.hitAt(page, target, e.clientX, e.clientY);
    const insideSelection = !!target.closest('.ann-selection');
    if (hit || insideSelection) {
      let originals = selected;
      if (hit && !store.selection.includes(hit)) {
        store.setUi({ selection: [hit] });
        originals = [store.get(hit)!];
      }
      store.begin();
      return { kind: 'move', page, start, originals, moved: false, startX: e.clientX, startY: e.clientY };
    }
    store.setUi({ selection: [] });
    const host = this.env.pageInfo(page)!.div.querySelector<HTMLElement>('.ann-host')!;
    const box = document.createElement('div');
    box.className = 'ann-marquee';
    host.append(box);
    return { kind: 'marquee', page, startX: e.clientX, startY: e.clientY, box };
  }

  private finishMarquee(g: Extract<Gesture, { kind: 'marquee' }>, e: PointerEvent): void {
    const area = g.box.getBoundingClientRect();
    const host = g.box.parentElement!;
    g.box.remove();
    if (Math.hypot(e.clientX - g.startX, e.clientY - g.startY) < TAP_SLOP) return;
    const ids = [...host.querySelectorAll<HTMLElement | SVGElement>('[data-ann-id]')]
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.left < area.right && r.right > area.left && r.top < area.bottom && r.bottom > area.top;
      })
      .map((el) => el.dataset.annId!);
    this.env.store.setUi({ selection: [...new Set(ids)] });
  }

  private tap(e: PointerEvent, page: number | null, target: string | null = null): void {
    if (!page) return;
    const { store } = this.env;
    const id = target ?? this.textAt(document.elementFromPoint(e.clientX, e.clientY) as HTMLElement);
    if (this.tool === 'select') {
      const hit = this.hitAt(page, document.elementFromPoint(e.clientX, e.clientY) as HTMLElement, e.clientX, e.clientY);
      store.setUi({ selection: hit ? [hit] : [] });
      return;
    }
    if (this.tool === 'attach') {
      const [x, y] = this.toPdf(page, e.clientX, e.clientY);
      this.env.onAttach(page, x, y);
      return;
    }
    if (id) return this.edit(id);
    const settings = getSettings().text;
    const [x, y] = this.toPdf(page, e.clientX, e.clientY);
    const info = this.env.pageInfo(page)!;
    const pageWidth = info.viewport.width / this.env.pixelsPerUnit();
    // A linha de texto fica centrada no ponto tocado.
    const top = y + settings.size * 0.7;
    const draft: TextAnnotation = {
      id: newId(),
      page,
      type: 'text',
      data: {
        x: Math.round(x * 100) / 100,
        y: Math.round(top * 100) / 100,
        width: Math.max(60, Math.min(240, Math.round(pageWidth * 0.9 - x))),
        text: '',
        ...settings,
      },
    };
    store.setUi({ draft, editing: draft.id, selection: [] });
  }

  private edit(id: string): void {
    this.env.store.setUi({ editing: id, selection: [] });
  }

  private updateCursor(e: PointerEvent): void {
    const erasing = this.tool === 'eraser' || (e.pointerType === 'pen' && (e.buttons & 32) !== 0);
    const show = erasing && e.pointerType !== 'touch';
    this.cursor.hidden = !show;
    if (!show) return;
    const size = getSettings().eraser.size;
    const area = this.cursor.parentElement!.getBoundingClientRect();
    Object.assign(this.cursor.style, {
      width: `${size}px`,
      height: `${size}px`,
      transform: `translate(${e.clientX - area.left - size / 2}px, ${e.clientY - area.top - size / 2}px)`,
    });
  }
}

function coalesced(e: PointerEvent): PointerEvent[] {
  const list = e.getCoalescedEvents?.();
  return list?.length ? list : [e];
}

function pressureOf(e: PointerEvent): number {
  // Algumas canetas informam 0 no primeiro contato.
  return e.pointerType === 'pen' && e.pressure > 0 ? Math.round(e.pressure * 100) / 100 : 0.5;
}
