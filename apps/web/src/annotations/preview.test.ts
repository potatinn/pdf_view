import { describe, expect, test } from 'vitest';
import { cellText, decodeText, parseCsv, previewKind, sniffMime } from './preview.ts';

describe('previewKind', () => {
  test.each([
    ['foto.JPG', '', 'image'],
    ['dados.csv', 'application/vnd.ms-excel', 'csv'],
    ['contrato.docx', 'application/octet-stream', 'word'],
    ['planilha.xlsx', '', 'excel'],
    ['LEIAME.md', '', 'text'],
    ['sem-extensao', 'application/pdf', 'pdf'],
    ['sem-extensao', 'video/mp4', 'video'],
  ])('%s (%s) → %s', (name, mime, kind) => expect(previewKind(name, mime)).toBe(kind));

  test.each([
    ['antigo.xls', 'application/vnd.ms-excel'],
    ['antigo.doc', 'application/msword'],
    ['pacote.zip', 'application/zip'],
    ['foto.heic', 'image/heic'],
  ])('%s não tem visualização', (name, mime) => expect(previewKind(name, mime)).toBeNull());
});

test('decodeText: UTF-8, Windows-1252 e caractere cortado no fim', () => {
  expect(decodeText(new TextEncoder().encode('ação'))).toBe('ação');
  expect(decodeText(Uint8Array.from([0x61, 0xe7, 0xe3, 0x6f]))).toBe('ação');
  expect(decodeText(new TextEncoder().encode('açã').slice(0, -1))).toBe('aç');
});

describe('parseCsv', () => {
  test('ponto e vírgula, aspas e quebra de linha dentro da célula', () => {
    expect(parseCsv('nome;valor\r\n"Silva; João";"1,50"\r\n"duas\nlinhas";"diz ""oi"""')).toEqual([
      ['nome', 'valor'],
      ['Silva; João', '1,50'],
      ['duas\nlinhas', 'diz "oi"'],
    ]);
  });
  test('vírgula, células vazias e limite de linhas', () => {
    expect(parseCsv('a,,c\n1,2,\n3,4,5\n', 2)).toEqual([
      ['a', '', 'c'],
      ['1', '2', ''],
    ]);
    expect(parseCsv('')).toEqual([]);
  });
});

test('cellText: datas, números e lógicos', () => {
  expect(cellText(new Date(Date.UTC(2026, 11, 22)))).toBe('22/12/2026');
  expect(cellText(1234.5)).toBe('1234,5');
  expect(cellText(false)).toBe('FALSO');
  expect(cellText(null)).toBe('');
});

test('sniffMime: reconhece pelo conteúdo', () => {
  const bytes = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));
  expect(sniffMime(bytes('%PDF-1.7'))).toBe('application/pdf');
  expect(sniffMime(bytes('\x89PNG\r\n\x1a\n'))).toBe('image/png');
  expect(sniffMime(bytes('\xff\xd8\xff\xe0'))).toBe('image/jpeg');
  expect(sniffMime(bytes('PK\x03\x04....word/document.xml'))).toMatch(/wordprocessingml/);
  expect(sniffMime(bytes('PK\x03\x04....foto.txt'))).toBeNull();
  expect(sniffMime(bytes(''))).toBeNull();
});
