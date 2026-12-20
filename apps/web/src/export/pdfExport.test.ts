/// <reference types="node" />
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { decodePDFRawStream, degrees, PDFDict, PDFDocument, PDFName, PDFRawStream, StandardFonts } from '@cantoo/pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import type { Annotation } from '../annotations/model.ts';
import { allFontFiles } from './fonts.ts';
import { exportPdf, isEncrypted, parseColor, PasswordRequired, wrapText, type ExportSources } from './pdfExport.ts';

const require = createRequire(import.meta.url);
const fontPath = (file: string) => {
  const { pkg } = allFontFiles().find((f) => f.file === file)!;
  return path.join(path.dirname(require.resolve(pkg)), 'files', file);
};

const ATTACHMENT = new TextEncoder().encode('conteúdo do anexo');
const sources = (files: Record<string, Uint8Array> = { a1: ATTACHMENT }): ExportSources & { fontsLoaded: string[] } => {
  const fontsLoaded: string[] = [];
  return {
    fontsLoaded,
    font: async (file) => {
      fontsLoaded.push(file);
      return new Uint8Array(fs.readFileSync(fontPath(file)));
    },
    attachment: async (id) => files[id] ?? null,
  };
};

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

async function samplePdf(options: { userPassword?: string } = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([595, 842]).drawText('Página original', { x: 50, y: 780, font, size: 14 });
  doc.addPage([595, 842]).setRotation(degrees(90));
  if (options.userPassword !== undefined) doc.encrypt({ userPassword: options.userPassword, ownerPassword: 'dono' });
  return doc.save();
}

const ANNOTATIONS: Annotation[] = [
  {
    id: 'ink1',
    page: 1,
    type: 'ink',
    data: { color: '#d32f2f', width: 2, opacity: 1, highlighter: false, pressure: true, points: [100, 700, 0.5, 150, 720, 0.7, 200, 690, 0.4] },
  },
  {
    id: 'hl1',
    page: 1,
    type: 'ink',
    data: { color: '#ffeb3b', width: 14, opacity: 0.4, highlighter: true, pressure: false, points: [50, 600, 0.5, 250, 600, 0.5] },
  },
  {
    id: 'txt1',
    page: 1,
    type: 'text',
    data: { x: 60, y: 500, width: 120, text: 'Olá, anotação com acentuação e uma frase longa\nαβγ Привет', font: 'serif', size: 12, color: '#1f4fd8' },
  },
  { id: 'txt2', page: 2, type: 'text', data: { x: 100, y: 100, width: 200, text: 'Página girada', font: 'mono', size: 10, color: '#000' } },
  {
    id: 'pin1',
    page: 1,
    type: 'attachment',
    data: { x: 400, y: 400, attachmentId: 'a1', name: 'relatório.txt', size: ATTACHMENT.length, mime: 'text/plain' },
  },
];

async function openWithPdfjs(bytes: Uint8Array) {
  return pdfjs.getDocument({ data: bytes.slice() }).promise;
}

describe('wrapText', () => {
  const measure = (s: string) => s.length;
  it('quebra nos espaços e respeita quebras de linha', () => {
    expect(wrapText('um dois três', 8, measure)).toEqual(['um dois', 'três']);
    expect(wrapText('a\n\nb', 10, measure)).toEqual(['a', '', 'b']);
  });
  it('quebra palavras maiores que a linha', () => {
    expect(wrapText('abcdefghij', 4, measure)).toEqual(['abcd', 'efgh', 'ij']);
  });
  it('espaços no fim da linha não forçam quebra', () => {
    expect(wrapText('abc    def', 5, measure)).toEqual(['abc', 'def']);
  });
});

describe('parseColor', () => {
  it('lê cores curtas e longas', () => {
    expect(parseColor('#fff')).toEqual([1, 1, 1]);
    expect(parseColor('#000000')).toEqual([0, 0, 0]);
    expect(parseColor('inválida')).toEqual([0, 0, 0]);
  });
});

describe('exportPdf', () => {
  it('grava anotações padrão do PDF sem alterar o original', async () => {
    const original = await samplePdf();
    const before = sha(original);
    const src = sources();
    const result = await exportPdf(original, ANNOTATIONS, src, { flatten: false });
    expect(sha(original)).toBe(before);
    expect(result.missing).toEqual([]);
    expect(result.decrypted).toBe(false);
    // Só as partes de fonte necessárias: latim + grego + cirílico da serifada, latim da mono.
    expect(src.fontsLoaded).toContain('noto-serif-greek-400-normal.woff');
    expect(src.fontsLoaded).toContain('noto-serif-cyrillic-400-normal.woff');
    expect(src.fontsLoaded).not.toContain('noto-sans-latin-400-normal.woff');

    const pdf = await openWithPdfjs(result.bytes);
    expect(pdf.numPages).toBe(2);
    const page1 = await (await pdf.getPage(1)).getAnnotations();
    const bySubtype = (s: string) => page1.filter((a: { subtype: string }) => a.subtype === s);
    expect(bySubtype('Ink')).toHaveLength(2);
    const [text] = bySubtype('FreeText');
    expect(text.contentsObj.str).toBe(ANNOTATIONS[2]!.type === 'text' && ANNOTATIONS[2]!.data.text);
    expect(text.hasAppearance).toBe(true);
    const [pin] = bySubtype('FileAttachment');
    expect(pin.file.filename).toBe('relatório.txt');
    // O arquivo vai embutido na própria anotação.
    const copy = await PDFDocument.load(result.bytes);
    const annot = copy.getPage(0).node.Annots()!.asArray().map((ref) => copy.context.lookup(ref, PDFDict)).find((d) => d.get(PDFName.of('Subtype')) === PDFName.of('FileAttachment'))!;
    const stream = annot.lookup(PDFName.of('FS'), PDFDict).lookup(PDFName.of('EF'), PDFDict).lookup(PDFName.of('F')) as PDFRawStream;
    expect(new TextDecoder().decode(decodePDFRawStream(stream).decode())).toBe('conteúdo do anexo');
    const page2 = await (await pdf.getPage(2)).getAnnotations();
    expect(page2.map((a: { subtype: string }) => a.subtype)).toEqual(['FreeText']);

    // O texto da caixa fica dentro da aparência, com as fontes embutidas.
    const ops = await (await pdf.getPage(1)).getOperatorList({ annotationMode: pdfjs.AnnotationMode.ENABLE });
    expect(ops.fnArray).toContain(pdfjs.OPS.showText);
    await pdf.loadingTask.destroy();
  });

  it('achata o desenho na página e guarda os anexos no documento', async () => {
    const original = await samplePdf();
    const result = await exportPdf(original, ANNOTATIONS, sources(), { flatten: true });
    const pdf = await openWithPdfjs(result.bytes);
    expect(await (await pdf.getPage(1)).getAnnotations()).toEqual([]);
    const text = await (await pdf.getPage(1)).getTextContent();
    const all = text.items.map((i) => ('str' in i ? i.str : '')).join(' ');
    expect(all).toContain('Página original');
    expect(all).toContain('anotação');
    const attachments = await pdf.getAttachments();
    expect([...(attachments ?? new Map()).values()].map((f) => f.filename)).toEqual(['relatório.txt']);
    const [id] = [...attachments!.keys()];
    expect(new TextDecoder().decode((await pdf.getAttachmentContent(id!))!)).toBe('conteúdo do anexo');
    await pdf.loadingTask.destroy();
  });

  it('informa anexos que não estão disponíveis', async () => {
    const result = await exportPdf(await samplePdf(), ANNOTATIONS, sources({}), { flatten: false });
    expect(result.missing).toEqual(['relatório.txt']);
  });

  it('pede a senha de PDFs protegidos e grava a cópia sem ela', async () => {
    const original = await samplePdf({ userPassword: 'segredo' });
    const before = sha(original);
    expect(await isEncrypted(original)).toBe(true);
    await expect(exportPdf(original, ANNOTATIONS, sources(), { flatten: false })).rejects.toMatchObject({ wrong: false });
    const wrong = await exportPdf(original, ANNOTATIONS, sources(), { flatten: false, password: 'errada' }).catch((e) => e);
    expect(wrong).toBeInstanceOf(PasswordRequired);
    expect(wrong.wrong).toBe(true);

    const result = await exportPdf(original, ANNOTATIONS, sources(), { flatten: false, password: 'segredo' });
    expect(result.decrypted).toBe(true);
    expect(sha(original)).toBe(before);
    expect(await isEncrypted(result.bytes)).toBe(false);
    const pdf = await openWithPdfjs(result.bytes);
    const text = await (await pdf.getPage(1)).getTextContent();
    expect(text.items.map((i) => ('str' in i ? i.str : '')).join('')).toContain('Página original');
    await pdf.loadingTask.destroy();
  });

  it('abre sem pedir senha os PDFs que só têm senha de permissões', async () => {
    const original = await samplePdf({ userPassword: '' });
    const result = await exportPdf(original, ANNOTATIONS, sources(), { flatten: false });
    expect(result.decrypted).toBe(true);
  });
});
