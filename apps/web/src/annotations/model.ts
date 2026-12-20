import { getStroke } from 'perfect-freehand';

/** Coordenadas sempre no espaço do PDF (pontos, origem embaixo à esquerda), independentes de zoom e tela. */

export interface InkData {
  color: string;
  width: number;
  opacity: number;
  highlighter: boolean;
  /** Se a largura varia com a pressão da caneta. */
  pressure: boolean;
  /** [x, y, pressão, x, y, pressão, ...] */
  points: number[];
}

export type FontName = 'sans' | 'serif' | 'mono';

export interface TextData {
  /** Canto superior esquerdo. */
  x: number;
  y: number;
  width: number;
  text: string;
  font: FontName;
  size: number;
  color: string;
}

/** Clipe num ponto da página; o arquivo fica guardado à parte, no servidor. */
export interface AttachmentData {
  /** Ponto da página onde o clipe aponta. */
  x: number;
  y: number;
  attachmentId: string;
  name: string;
  size: number;
  mime: string;
}

export type Annotation =
  | { id: string; page: number; type: 'ink'; data: InkData }
  | { id: string; page: number; type: 'text'; data: TextData }
  | { id: string; page: number; type: 'attachment'; data: AttachmentData };

export type InkAnnotation = Extract<Annotation, { type: 'ink' }>;
export type TextAnnotation = Extract<Annotation, { type: 'text' }>;
export type AttachmentAnnotation = Extract<Annotation, { type: 'attachment' }>;

export const FONTS: Record<FontName, { label: string; css: string }> = {
  sans: { label: 'Sem serifa', css: "'Noto Sans', sans-serif" },
  serif: { label: 'Com serifa', css: "'Noto Serif', serif" },
  mono: { label: 'Monoespaçada', css: "'Noto Sans Mono', monospace" },
};

/** Funciona também fora do HTTPS, onde crypto.randomUUID não existe. */
export function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

const round = (n: number) => Math.round(n * 100) / 100;

export function roundPoints(points: number[]): number[] {
  return points.map(round);
}

/* ---------- Desenho ---------- */

const pathCache = new WeakMap<InkData, string>();

/** Caminho SVG do traço. A caneta vira um contorno preenchido; o marca-texto, uma linha. */
export function inkPath(data: InkData): string {
  const cached = pathCache.get(data);
  if (cached) return cached;
  const p = data.points;
  let d: string;
  if (data.highlighter) {
    d = `M${p[0]} ${p[1]}`;
    for (let i = 3; i < p.length; i += 3) d += `L${p[i]} ${p[i + 1]}`;
    if (p.length === 3) d += `L${p[0]! + 0.01} ${p[1]}`;
  } else {
    d = outlineToPath(inkOutline(data));
  }
  pathCache.set(data, d);
  return d;
}

/** Contorno do traço da caneta (polígono suavizado). Usado na tela e na exportação. */
export function inkOutline(data: InkData): number[][] {
  const p = data.points;
  const input: number[][] = [];
  for (let i = 0; i < p.length; i += 3) input.push([p[i]!, p[i + 1]!, data.pressure ? p[i + 2]! : 0.5]);
  return getStroke(input, {
    size: data.width,
    thinning: data.pressure ? 0.6 : 0,
    smoothing: 0.5,
    streamline: 0.35,
    simulatePressure: false,
    last: true,
  });
}

function outlineToPath(points: number[][]): string {
  if (points.length < 2) return '';
  const f = (n: number) => n.toFixed(2);
  let d = `M${f(points[0]![0]!)} ${f(points[0]![1]!)}Q`;
  for (let i = 0; i < points.length; i++) {
    const [x0, y0] = points[i]!;
    const [x1, y1] = points[(i + 1) % points.length]!;
    d += `${f(x0!)} ${f(y0!)} ${f((x0! + x1!) / 2)} ${f((y0! + y1!) / 2)} `;
  }
  return `${d}Z`;
}

/* ---------- Geometria ---------- */

export type Box = [minX: number, minY: number, maxX: number, maxY: number];

export function inkBounds(data: InkData): Box {
  const p = data.points;
  let box: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) {
    box = [Math.min(box[0], p[i]!), Math.min(box[1], p[i + 1]!), Math.max(box[2], p[i]!), Math.max(box[3], p[i + 1]!)];
  }
  const half = data.width / 2;
  return [box[0] - half, box[1] - half, box[2] + half, box[3] + half];
}

function segmentDistance(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Distância do ponto à linha central do traço. */
export function inkDistance(data: InkData, x: number, y: number): number {
  const p = data.points;
  if (p.length === 3) return Math.hypot(x - p[0]!, y - p[1]!);
  let best = Infinity;
  for (let i = 3; i < p.length; i += 3) {
    best = Math.min(best, segmentDistance(x, y, p[i - 3]!, p[i - 2]!, p[i]!, p[i + 1]!));
  }
  return best;
}

export function hitsInk(data: InkData, x: number, y: number, tolerance: number): boolean {
  const [a, b, c, d] = inkBounds(data);
  if (x < a - tolerance || x > c + tolerance || y < b - tolerance || y > d + tolerance) return false;
  return inkDistance(data, x, y) <= tolerance + data.width / 2;
}

/**
 * Apaga a parte do traço dentro do círculo. Devolve null se nada foi tocado,
 * ou os pedaços que sobraram (pode ser uma lista vazia).
 */
export function eraseInk(data: InkData, x: number, y: number, radius: number): number[][] | null {
  const reach = radius + data.width / 2;
  if (!hitsInk(data, x, y, radius)) return null;
  const p = data.points;
  const step = Math.max(radius / 3, 0.05);
  // Refina só os segmentos próximos da borracha, para o corte ficar preciso.
  const dense: number[] = [p[0]!, p[1]!, p[2]!];
  for (let i = 3; i < p.length; i += 3) {
    const [ax, ay, ap, bx, by, bp] = [p[i - 3]!, p[i - 2]!, p[i - 1]!, p[i]!, p[i + 1]!, p[i + 2]!];
    const near = segmentDistance(x, y, ax, ay, bx, by) <= reach + step;
    const parts = near ? Math.min(500, Math.ceil(Math.hypot(bx - ax, by - ay) / step)) : 1;
    for (let k = 1; k <= parts; k++) {
      const t = k / parts;
      dense.push(ax + (bx - ax) * t, ay + (by - ay) * t, ap + (bp - ap) * t);
    }
  }
  const runs: number[][] = [];
  let run: number[] = [];
  let removed = false;
  for (let i = 0; i < dense.length; i += 3) {
    if (Math.hypot(dense[i]! - x, dense[i + 1]! - y) <= reach) {
      removed = true;
      if (run.length) runs.push(run);
      run = [];
    } else {
      run.push(dense[i]!, dense[i + 1]!, dense[i + 2]!);
    }
  }
  if (run.length) runs.push(run);
  if (!removed) return null;
  return runs.map((r) => simplify(roundPoints(r)));
}

/** Remove pontos quase alinhados criados pelo refinamento (Ramer–Douglas–Peucker). */
export function simplify(points: number[], tolerance = 0.05): number[] {
  const n = points.length / 3;
  if (n <= 2) return points;
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let worst = -1;
    let index = -1;
    for (let i = a + 1; i < b; i++) {
      const d = segmentDistance(points[i * 3]!, points[i * 3 + 1]!, points[a * 3]!, points[a * 3 + 1]!, points[b * 3]!, points[b * 3 + 1]!);
      // Mantém mudanças de pressão perceptíveis.
      const dp = Math.abs(points[i * 3 + 2]! - (points[a * 3 + 2]! + points[b * 3 + 2]!) / 2);
      const score = Math.max(d, dp > 0.1 ? Infinity : 0);
      if (score > worst) [worst, index] = [score, i];
    }
    if (worst > tolerance) {
      keep[index] = 1;
      stack.push([a, index], [index, b]);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(points[i * 3]!, points[i * 3 + 1]!, points[i * 3 + 2]!);
  return out;
}

export function translate(annotation: Annotation, dx: number, dy: number): Annotation {
  if (annotation.type === 'text' || annotation.type === 'attachment') {
    const data = { ...annotation.data, x: round(annotation.data.x + dx), y: round(annotation.data.y + dy) };
    return { ...annotation, data } as Annotation;
  }
  const points = annotation.data.points.map((v, i) => (i % 3 === 0 ? round(v + dx) : i % 3 === 1 ? round(v + dy) : v));
  return { ...annotation, data: { ...annotation.data, points } };
}
