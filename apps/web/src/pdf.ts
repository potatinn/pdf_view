/**
 * Ponto único de acesso ao PDF.js. Usa a versão "legacy", que traz os
 * complementos necessários para navegadores um pouco mais antigos.
 */
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import 'pdfjs-dist/legacy/web/pdf_viewer.css';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export type PdfDocument = pdfjs.PDFDocumentProxy;
export type PdfLoadingTask = pdfjs.PDFDocumentLoadingTask;

export function openPdf(url: string): PdfLoadingTask {
  return pdfjs.getDocument({
    url,
    cMapUrl: '/pdfjs/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/pdfjs/standard_fonts/',
    wasmUrl: '/pdfjs/wasm/',
    iccUrl: '/pdfjs/iccs/',
  });
}

export const { AnnotationMode, AnnotationEditorType, PasswordResponses } = pdfjs;

/** O visualizador lê a biblioteca de globalThis, então só pode ser carregado depois dela. */
export async function loadViewer() {
  (globalThis as { pdfjsLib?: typeof pdfjs }).pdfjsLib = pdfjs;
  return import('pdfjs-dist/legacy/web/pdf_viewer.mjs');
}
