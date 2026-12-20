import fontkit from '@cantoo/fontkit';
import {
  appendBezierCurve,
  beginText,
  closePath,
  concatTransformationMatrix,
  drawObject,
  drawSvgPath,
  EncryptedPDFError,
  endText,
  fill,
  LineCapStyle,
  LineJoinStyle,
  lineTo,
  moveTo,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFString,
  popGraphicsState,
  pushGraphicsState,
  rgb,
  setFillingRgbColor,
  setFontAndSize,
  setGraphicsState,
  setLineCap,
  setLineJoin,
  setLineWidth,
  setStrokingRgbColor,
  setTextMatrix,
  showText,
  stroke,
  type PDFFont,
  type PDFOperator,
  type PDFRef,
} from '@cantoo/pdf-lib';
import {
  FONTS,
  inkBounds,
  inkOutline,
  type Annotation,
  type AttachmentAnnotation,
  type FontName,
  type InkAnnotation,
  type TextAnnotation,
} from '../annotations/model.ts';
import { fontFile, FONT_SUBSETS } from './fonts.ts';

/**
 * Gera uma cópia do PDF com as anotações. O arquivo original não é alterado:
 * tudo é feito sobre uma cópia carregada na memória.
 *
 * - Modo padrão: anotações do próprio formato PDF (Ink, FreeText e FileAttachment),
 *   que outros leitores mostram e deixam editar.
 * - Modo achatado: o desenho vira parte da página; os anexos vão para a lista de
 *   arquivos do documento.
 */

export interface ExportSources {
  /** Conteúdo de um arquivo de fonte (nome de `fontFile`). */
  font(file: string): Promise<Uint8Array>;
  /** Conteúdo de um anexo, ou null se não estiver disponível. */
  attachment(id: string): Promise<Uint8Array | null>;
}

export interface ExportOptions {
  flatten: boolean;
  /** Senha do PDF, quando ele é protegido. */
  password?: string;
}

export interface ExportResult {
  bytes: Uint8Array;
  /** Nomes dos anexos que não puderam ser incluídos. */
  missing: string[];
  /** O original tinha senha; a cópia sai sem ela. */
  decrypted: boolean;
}

/** O PDF tem senha de abertura e ela não foi informada (ou está errada). */
export class PasswordRequired extends Error {
  wrong: boolean;
  constructor(wrong: boolean) {
    super(wrong ? 'Senha incorreta.' : 'Este PDF é protegido por senha.');
    this.wrong = wrong;
  }
}

/** Indica se o PDF é criptografado (com ou sem senha de abertura). */
export async function isEncrypted(bytes: Uint8Array): Promise<boolean> {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  return doc.isEncrypted;
}

async function open(bytes: Uint8Array, password?: string): Promise<{ doc: PDFDocument; decrypted: boolean }> {
  try {
    return { doc: await PDFDocument.load(bytes, { updateMetadata: false }), decrypted: false };
  } catch (e) {
    if (!(e instanceof EncryptedPDFError)) throw e;
  }
  // Muitos PDFs só têm senha de permissões: abrem com a senha vazia.
  for (const attempt of password === undefined ? [''] : [password, '']) {
    try {
      const doc = await PDFDocument.load(bytes, { updateMetadata: false, password: attempt });
      // A cópia é gravada já decifrada: tira o dicionário de criptografia, que ficaria órfão.
      doc.context.trailerInfo.Encrypt = undefined;
      for (const [ref, object] of doc.context.enumerateIndirectObjects()) {
        if (object instanceof PDFDict && object.get(PDFName.of('Filter')) === PDFName.of('Standard') && object.has(PDFName.of('O'))) {
          doc.context.delete(ref);
        }
      }
      return { doc, decrypted: true };
    } catch {
      // tenta a próxima
    }
  }
  throw new PasswordRequired(password !== undefined);
}

export async function exportPdf(
  original: Uint8Array,
  annotations: Annotation[],
  sources: ExportSources,
  options: ExportOptions,
): Promise<ExportResult> {
  const { doc, decrypted } = await open(original, options.password);
  doc.registerFontkit(fontkit);
  const pages = doc.getPages();
  const fonts = new Fonts(doc, sources);
  const missing: string[] = [];
  const now = new Date();

  for (const annotation of annotations) {
    const page = pages[annotation.page - 1];
    if (!page) continue;
    const rotation = (((page.getRotation().angle % 360) + 360) % 360) as 0 | 90 | 180 | 270;
    let built: Built | null = null;
    if (annotation.type === 'ink') built = buildInk(doc, annotation);
    else if (annotation.type === 'text') built = await buildText(doc, fonts, annotation, rotation);
    else {
      const file = await sources.attachment(annotation.data.attachmentId).catch(() => null);
      if (!file) {
        missing.push(annotation.data.name);
        continue;
      }
      built = await buildAttachment(doc, annotation, file, options.flatten);
    }
    if (!built) continue;

    if (options.flatten) {
      const name = page.node.newXObject('Anotacao', built.form);
      page.pushOperators(pushGraphicsState(), drawObject(name), popGraphicsState());
    } else {
      const annot = doc.context.obj({
        Type: 'Annot',
        Rect: built.rect,
        F: 4, // imprimir
        NM: PDFString.of(annotation.id),
        M: PDFString.fromDate(now),
        AP: { N: built.form },
        P: page.ref,
      });
      for (const [key, value] of Object.entries(built.dict)) annot.set(PDFName.of(key), doc.context.obj(value as never));
      page.node.addAnnot(doc.context.register(annot));
    }
  }

  return { bytes: await doc.save(), missing, decrypted };
}

interface Built {
  form: PDFRef;
  rect: number[];
  /** Campos próprios do tipo de anotação. */
  dict: Record<string, unknown>;
}

/* ---------- Cores e geometria ---------- */

export function parseColor(color: string): [number, number, number] {
  let hex = color.trim().replace(/^#/, '');
  if (hex.length === 3) hex = [...hex].map((c) => c + c).join('');
  const n = /^[0-9a-f]{6}$/i.test(hex) ? parseInt(hex, 16) : 0;
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255].map((v) => Math.round(v * 1000) / 1000) as [
    number,
    number,
    number,
  ];
}

const r2 = (n: number) => Math.round(n * 100) / 100;

function boundsOf(points: [number, number][], pad: number): number[] {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return [Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) + pad, Math.max(...ys) + pad].map(r2);
}

function form(doc: PDFDocument, ops: PDFOperator[], rect: number[], resources: Record<string, unknown> = {}): PDFRef {
  const stream = doc.context.formXObject(ops, {
    BBox: rect,
    Resources: doc.context.obj(resources as never),
  });
  return doc.context.register(stream);
}

function opacityState(doc: PDFDocument, opacity: number) {
  return doc.context.obj({ Type: 'ExtGState', CA: opacity, ca: opacity });
}

/* ---------- Traços ---------- */

function buildInk(doc: PDFDocument, { data }: InkAnnotation): Built | null {
  const p = data.points;
  if (p.length < 3) return null;
  const [r, g, b] = parseColor(data.color);
  const ops: PDFOperator[] = [];
  const resources: Record<string, unknown> = {};
  if (data.opacity < 1) {
    resources.ExtGState = { GS0: opacityState(doc, data.opacity) };
    ops.push(setGraphicsState('GS0'));
  }
  const corners: [number, number][] = [];
  const box = inkBounds(data);
  corners.push([box[0], box[1]], [box[2], box[3]]);

  if (data.highlighter) {
    ops.push(
      setStrokingRgbColor(r, g, b),
      setLineWidth(data.width),
      setLineCap(LineCapStyle.Round),
      setLineJoin(LineJoinStyle.Round),
      moveTo(p[0]!, p[1]!),
    );
    for (let i = 3; i < p.length; i += 3) ops.push(lineTo(p[i]!, p[i + 1]!));
    if (p.length === 3) ops.push(lineTo(p[0]! + 0.01, p[1]!));
    ops.push(stroke());
  } else {
    const outline = inkOutline(data);
    if (outline.length < 2) return null;
    // Mesmo desenho da tela: curvas quadráticas entre os pontos médios do contorno,
    // convertidas em curvas cúbicas (o PDF só tem cúbicas).
    ops.push(setFillingRgbColor(r, g, b), moveTo(r2(outline[0]![0]!), r2(outline[0]![1]!)));
    let [cx, cy] = [outline[0]![0]!, outline[0]![1]!];
    for (let i = 0; i < outline.length; i++) {
      const [qx, qy] = outline[i]!;
      const [nx, ny] = outline[(i + 1) % outline.length]!;
      const [ex, ey] = [(qx! + nx!) / 2, (qy! + ny!) / 2];
      ops.push(
        appendBezierCurve(
          r2(cx + (2 / 3) * (qx! - cx)),
          r2(cy + (2 / 3) * (qy! - cy)),
          r2(ex + (2 / 3) * (qx! - ex)),
          r2(ey + (2 / 3) * (qy! - ey)),
          r2(ex),
          r2(ey),
        ),
      );
      [cx, cy] = [ex, ey];
      corners.push([qx!, qy!]);
    }
    ops.push(closePath(), fill());
  }

  const rect = boundsOf(corners, 1);
  const inkList: number[] = [];
  for (let i = 0; i < p.length; i += 3) inkList.push(p[i]!, p[i + 1]!);
  return {
    form: form(doc, ops, rect, resources),
    rect,
    dict: {
      Subtype: 'Ink',
      InkList: [inkList],
      C: [r, g, b],
      CA: data.opacity,
      BS: { W: data.width },
    },
  };
}

/* ---------- Texto ---------- */

interface Face {
  has(codePoint: number): boolean;
  ascent: number;
  descent: number;
  bytes: Uint8Array;
  pdf?: PDFFont;
}

/** Carrega as partes das fontes sob demanda e embute só as que o texto usa. */
class Fonts {
  private faces = new Map<string, Promise<Face | null>>();
  constructor(
    private doc: PDFDocument,
    private sources: ExportSources,
  ) {}

  private face(font: FontName, subset: string): Promise<Face | null> {
    const key = fontFile(font, subset);
    let face = this.faces.get(key);
    if (!face) {
      face = this.sources.font(key).then(
        (bytes) => {
          const parsed = fontkit.create(bytes) as unknown as {
            hasGlyphForCodePoint(cp: number): boolean;
            ascent: number;
            descent: number;
            unitsPerEm: number;
          };
          return {
            has: (cp: number) => parsed.hasGlyphForCodePoint(cp),
            ascent: parsed.ascent / parsed.unitsPerEm,
            descent: parsed.descent / parsed.unitsPerEm,
            bytes,
          };
        },
        () => null,
      );
      this.faces.set(key, face);
    }
    return face;
  }

  /** As partes da fonte necessárias para o texto; a primeira é a latina. */
  async forText(font: FontName, text: string): Promise<Face[]> {
    const latin = await this.face(font, FONT_SUBSETS[0]!);
    if (!latin) throw new Error('Não foi possível carregar as fontes para exportar o texto.');
    const used = [latin];
    let pending = [...new Set([...text].map((c) => c.codePointAt(0)!))].filter((cp) => cp > 32 && !latin.has(cp));
    for (const subset of FONT_SUBSETS.slice(1)) {
      if (!pending.length) break;
      const face = await this.face(font, subset);
      if (!face) continue;
      const covered = pending.filter((cp) => face.has(cp));
      if (covered.length) {
        used.push(face);
        pending = pending.filter((cp) => !face.has(cp));
      }
    }
    for (const face of used) face.pdf ??= await this.doc.embedFont(face.bytes, { subset: true });
    return used;
  }
}

/**
 * Quebra o texto em linhas como a caixa na tela (CSS `white-space: pre-wrap` com
 * `overflow-wrap: anywhere`): quebra nos espaços e, se uma palavra não cabe numa
 * linha sozinha, no meio dela.
 */
export function wrapText(text: string, width: number, measure: (s: string) => number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.replace(/\t/g, '    ').split('\n')) {
    let line = '';
    for (const token of paragraph.split(/( +)/)) {
      if (!token) continue;
      if (token.startsWith(' ')) {
        // Espaços no fim da linha "penduram" e não forçam quebra.
        line += token;
        continue;
      }
      if (measure(line + token) <= width) {
        line += token;
        continue;
      }
      if (line.trim()) {
        lines.push(line.trimEnd());
        line = '';
      }
      for (const char of token) {
        if (line && measure(line + char) > width) {
          lines.push(line);
          line = '';
        }
        line += char;
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

/** Direções da tela (direita, para baixo) no espaço do PDF, conforme a rotação da página. */
const SCREEN_AXES: Record<0 | 90 | 180 | 270, { right: [number, number]; down: [number, number] }> = {
  0: { right: [1, 0], down: [0, -1] },
  90: { right: [0, 1], down: [1, 0] },
  180: { right: [-1, 0], down: [0, 1] },
  270: { right: [0, -1], down: [-1, 0] },
};

async function buildText(doc: PDFDocument, fonts: Fonts, { data }: TextAnnotation, rotation: 0 | 90 | 180 | 270): Promise<Built | null> {
  if (!data.text.trim()) return null;
  const faces = await fonts.forText(data.font, data.text);
  const size = data.size;
  const pick = (cp: number) => (cp <= 32 ? faces[0]! : (faces.find((f) => f.has(cp)) ?? faces[0]!));

  /** Divide em trechos de uma mesma parte da fonte. */
  const runs = (s: string) => {
    const out: { face: Face; text: string }[] = [];
    for (const char of s) {
      const face = pick(char.codePointAt(0)!);
      const last = out[out.length - 1];
      if (last?.face === face) last.text += char;
      else out.push({ face, text: char });
    }
    return out;
  };
  const measure = (s: string) => runs(s).reduce((sum, run) => sum + run.face.pdf!.widthOfTextAtSize(run.text, size), 0);

  const lines = wrapText(data.text, data.width, measure);
  const lineHeight = 1.2 * size;
  const { ascent, descent } = faces[0]!;
  // Mesma posição da linha de base que o navegador usa com line-height: 1.2.
  const baseline = (lineHeight - (ascent - descent) * size) / 2 + ascent * size;
  const height = Math.max(1, lines.length) * lineHeight;

  const { right, down } = SCREEN_AXES[rotation];
  const toPdf = (lx: number, ly: number): [number, number] => [
    data.x + lx * right[0] + ly * down[0],
    data.y + lx * right[1] + ly * down[1],
  ];
  const rect = boundsOf([toPdf(0, 0), toPdf(data.width, 0), toPdf(0, height), toPdf(data.width, height)], 0);

  const names = new Map<Face, string>();
  faces.forEach((face, i) => names.set(face, `F${i}`));
  const [r, g, b] = parseColor(data.color);
  // Sistema local: origem no canto superior esquerdo da caixa, x para a direita, y para cima.
  const ops: PDFOperator[] = [
    pushGraphicsState(),
    concatTransformationMatrix(right[0], right[1], -down[0], -down[1], data.x, data.y),
    setFillingRgbColor(r, g, b),
    beginText(),
  ];
  lines.forEach((line, i) => {
    let x = 0;
    const y = -(i * lineHeight + baseline);
    for (const run of runs(line)) {
      ops.push(
        setFontAndSize(names.get(run.face)!, size),
        setTextMatrix(1, 0, 0, 1, r2(x), r2(y)),
        showText(run.face.pdf!.encodeText(run.text)),
      );
      x += run.face.pdf!.widthOfTextAtSize(run.text, size);
    }
  });
  ops.push(endText(), popGraphicsState());

  const family = FONTS[data.font].css.split(',')[0]!.replace(/'/g, '');
  return {
    form: form(doc, ops, rect, { Font: Object.fromEntries(faces.map((f) => [names.get(f)!, f.pdf!.ref])) }),
    rect,
    dict: {
      Subtype: 'FreeText',
      Contents: PDFHexString.fromText(data.text),
      DA: PDFString.of(`/Helv ${size} Tf ${r} ${g} ${b} rg`),
      DS: PDFString.of(`font: ${size}pt '${family}'; color: ${data.color}`),
      Q: 0,
      BS: { W: 0 },
      ...(rotation ? { Rotate: rotation } : {}),
    },
  };
}

/* ---------- Anexos ---------- */

const PIN_RADIUS = 9;
const PAPERCLIP = 'm16 6-8.414 8.586a2 2 0 0 0 2.829 2.829l8.414-8.586a4 4 0 1 0-5.657-5.657l-8.379 8.551a6 6 0 1 0 8.485 8.485l8.379-8.551';
/** Círculo por quatro curvas de Bézier. */
function circle(cx: number, cy: number, radius: number): PDFOperator[] {
  const k = 0.5523 * radius;
  return [
    moveTo(cx + radius, cy),
    appendBezierCurve(cx + radius, cy + k, cx + k, cy + radius, cx, cy + radius),
    appendBezierCurve(cx - k, cy + radius, cx - radius, cy + k, cx - radius, cy),
    appendBezierCurve(cx - radius, cy - k, cx - k, cy - radius, cx, cy - radius),
    appendBezierCurve(cx + k, cy - radius, cx + radius, cy - k, cx + radius, cy),
    closePath(),
  ];
}

/** Nome em ASCII simples para o campo antigo /F (o nome completo vai em /UF). */
const asciiName = (name: string) => name.replace(/[^\x20-\x7e]|[()\\]/g, '_') || 'anexo';

async function buildAttachment(doc: PDFDocument, { data }: AttachmentAnnotation, file: Uint8Array, flatten: boolean): Promise<Built> {
  const { x, y } = data;
  const rect = [x - PIN_RADIUS, y - PIN_RADIUS, x + PIN_RADIUS, y + PIN_RADIUS].map(r2);
  const scale = 0.5;
  const ops: PDFOperator[] = [
    pushGraphicsState(),
    setFillingRgbColor(0.137, 0.251, 0.557),
    ...circle(x, y, PIN_RADIUS - 0.75),
    fill(),
    setStrokingRgbColor(1, 1, 1),
    setLineWidth(1.5),
    ...circle(x, y, PIN_RADIUS - 0.75),
    stroke(),
    popGraphicsState(),
    ...drawSvgPath(PAPERCLIP, {
      x: x - 12 * scale,
      y: y + 12 * scale,
      scale,
      borderColor: rgb(1, 1, 1),
      borderWidth: 2.4,
      borderLineCap: LineCapStyle.Round,
      color: undefined,
    }),
  ];

  if (flatten) {
    // Sem anotação para guardar o arquivo: ele vai para a lista de anexos do documento.
    await doc.attach(file, data.name, { mimeType: data.mime, description: data.name });
    return { form: form(doc, ops, rect), rect, dict: {} };
  }

  const embedded = doc.context.register(
    doc.context.flateStream(file, {
      Type: 'EmbeddedFile',
      Subtype: data.mime,
      Params: { Size: file.length },
    }),
  );
  const spec = doc.context.register(
    doc.context.obj({
      Type: 'Filespec',
      F: PDFString.of(asciiName(data.name)),
      UF: PDFHexString.fromText(data.name),
      EF: { F: embedded },
      Desc: PDFHexString.fromText(data.name),
    }),
  );
  return {
    form: form(doc, ops, rect),
    rect,
    dict: {
      Subtype: 'FileAttachment',
      FS: spec,
      Name: 'Paperclip',
      Contents: PDFHexString.fromText(data.name),
      C: [0.137, 0.251, 0.557],
    },
  };
}
