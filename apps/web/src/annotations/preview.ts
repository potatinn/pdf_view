/** Escolhe como mostrar um anexo dentro do app e lê os formatos de texto. */

export type PreviewKind = 'image' | 'audio' | 'video' | 'pdf' | 'word' | 'excel' | 'csv' | 'text';

const IMAGES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jfif: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
};

const EXTENSIONS: Record<Exclude<PreviewKind, 'image'>, string> = {
  audio: 'mp3 m4a aac wav ogg oga opus flac weba',
  video: 'mp4 m4v webm ogv mov',
  pdf: 'pdf',
  word: 'docx docm dotx',
  excel: 'xlsx xlsm xltx',
  csv: 'csv tsv',
  text:
    'txt text log md markdown json jsonl xml html htm css js mjs cjs ts tsx jsx py java kt c h cpp hpp cs go rs rb php sh bash ps1 bat ' +
    'sql yml yaml toml ini cfg conf env srt vtt tex diff patch ics vcf',
};

const BY_EXTENSION = new Map<string, PreviewKind>([
  ...Object.keys(IMAGES).map((ext) => [ext, 'image'] as const),
  ...Object.entries(EXTENSIONS).flatMap(([kind, list]) => list.split(' ').map((ext) => [ext, kind as PreviewKind] as const)),
]);

const BY_MIME: [RegExp, PreviewKind][] = [
  [/^image\/(png|jpeg|gif|webp|avif|bmp|svg\+xml)$/, 'image'],
  [/^audio\//, 'audio'],
  [/^video\//, 'video'],
  [/^application\/pdf$/, 'pdf'],
  [/^application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document$/, 'word'],
  [/^application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet$/, 'excel'],
  [/^text\/csv$/, 'csv'],
  [/^(text\/.+|application\/(json|xml))$/, 'text'],
];

const extensionOf = (name: string) => /\.([^.]+)$/.exec(name)?.[1]!.toLowerCase() ?? '';

/** A extensão vale mais que o tipo informado: o Windows, por exemplo, diz que um .csv é do Excel. */
export function previewKind(name: string, mime: string): PreviewKind | null {
  return BY_EXTENSION.get(extensionOf(name)) ?? BY_MIME.find(([re]) => re.test(mime))?.[1] ?? null;
}

export const imageType = (name: string, mime: string) => IMAGES[extensionOf(name)] ?? mime;

/**
 * Reconhece pelo começo do arquivo os tipos mais comuns, para anexos sem extensão
 * nem tipo (como os documentos recebidos pelo WhatsApp).
 */
export function sniffMime(bytes: Uint8Array): string | null {
  const start = new TextDecoder('latin1').decode(bytes);
  if (start.slice(0, 1024).includes('%PDF-')) return 'application/pdf';
  if (start.startsWith('\u2030PNG\r\n')) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (start.startsWith('GIF8')) return 'image/gif';
  if (start.startsWith('RIFF') && start.slice(8, 12) === 'WEBP') return 'image/webp';
  if (start.startsWith('PK\u0003\u0004')) {
    // Arquivos do Office são ZIPs com pastas conhecidas.
    if (start.includes('word/')) return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    if (start.includes('xl/')) return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  }
  return null;
}

/** UTF-8 ou, se não for válido, Windows-1252, comum em arquivos antigos e planilhas exportadas. */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    // "stream" aceita um caractere cortado no fim, quando só o começo do arquivo é lido.
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: true });
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** Lê até `maxRows` linhas. O separador (; , ou tabulação) é o mais usado na primeira linha. */
export function parseCsv(text: string, maxRows = Infinity): string[][] {
  const firstLine = (/^(?:"(?:[^"]|"")*"|[^"\r\n])*/.exec(text)?.[0] ?? '').replace(/"(?:[^"]|"")*"/g, '');
  const count = (separator: string) => firstLine.split(separator).length;
  const separator = [';', ',', '\t'].reduce((best, s) => (count(s) > count(best) ? s : best));

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const endRow = () => {
    row.push(cell);
    rows.push(row);
    row = [];
    cell = '';
  };
  for (let i = 0; i < text.length && rows.length < maxRows; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === separator) {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      endRow();
    } else cell += c;
  }
  if ((cell || row.length) && rows.length < maxRows) endRow();
  return rows;
}

const dateOnly = new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC' });
const dateTime = new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC', dateStyle: 'short', timeStyle: 'short' });
const number = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 10, useGrouping: false });

/** Texto de uma célula do Excel. As datas vêm em UTC. */
export function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return (value.getTime() % 86_400_000 ? dateTime : dateOnly).format(value);
  if (typeof value === 'number') return number.format(value);
  if (typeof value === 'boolean') return value ? 'VERDADEIRO' : 'FALSO';
  return String(value);
}
