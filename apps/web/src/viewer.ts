import { api, fileUrl, type Doc } from './api.ts';
import { AnnotationEditorType, AnnotationMode, loadViewer, openPdf, PasswordResponses, type PdfDocument } from './pdf.ts';

export interface ViewerState {
  status: 'loading' | 'ready';
  /** Páginas já desenhadas, cada uma com o elemento onde ficam as anotações. */
  hosts: Map<number, HTMLDivElement>;
  progress: number;
  pdf: PdfDocument | null;
  page: number;
  scale: number;
  find: { current: number; total: number; pending: boolean };
}

export const initialViewerState: ViewerState = {
  status: 'loading',
  progress: 0,
  pdf: null,
  hosts: new Map(),
  page: 1,
  scale: 1,
  find: { current: 0, total: 0, pending: false },
};

export interface ViewerCallbacks {
  onChange: (change: Partial<ViewerState>) => void;
  onError: (message: string) => void;
  /** Devolve a senha digitada, ou null se a pessoa desistir. */
  askPassword: (wrong: boolean) => Promise<string | null>;
}

const MIN_SCALE = 0.1;
const MAX_SCALE = 10;
const FIND_PENDING = 3;
/** Pixels de tela por ponto do PDF com zoom de 100%. */
export const CSS_UNITS = 96 / 72;

export interface PageInfo {
  div: HTMLDivElement;
  viewport: { width: number; height: number; convertToPdfPoint(x: number, y: number): number[] };
}

/** Liga o visualizador do PDF.js ao app: abertura, zoom por gesto, busca e posição de leitura. */
export class PdfView {
  private doc: Doc;
  private cb: ViewerCallbacks;
  private container: HTMLDivElement;
  private task: ReturnType<typeof openPdf>;
  private pdf: PdfDocument | null = null;
  private viewer!: InstanceType<Awaited<ReturnType<typeof loadViewer>>['PDFViewer']>;
  private eventBus!: InstanceType<Awaited<ReturnType<typeof loadViewer>>['EventBus']>;
  private abort = new AbortController();
  private resizeObserver: ResizeObserver | null = null;
  private position: { page: number; top: number | null } | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private tracking = false;
  private hosts = new Map<number, HTMLDivElement>();

  constructor(doc: Doc, container: HTMLDivElement, cb: ViewerCallbacks) {
    this.doc = doc;
    this.container = container;
    this.cb = cb;
    this.task = openPdf(fileUrl(doc));
    this.start().catch((err: Error) => {
      if (this.abort.signal.aborted) return;
      console.error(err);
      cb.onError(
        err.name === 'InvalidPDFException'
          ? 'Este PDF está danificado e não pôde ser aberto.'
          : 'Não foi possível abrir o PDF. Verifique a conexão e tente de novo.',
      );
    });
  }

  private async start(): Promise<void> {
    this.task.onProgress = ({ loaded, total }: { loaded: number; total: number }) => {
      if (total && !this.pdf) this.cb.onChange({ progress: Math.min(1, loaded / total) });
    };
    this.task.onPassword = (update: (password: string | Error) => void, reason: number) => {
      void this.cb
        .askPassword(reason === PasswordResponses.INCORRECT_PASSWORD)
        .then((password) => password !== null && !this.abort.signal.aborted && update(password));
    };
    const [lib, pdf] = await Promise.all([loadViewer(), this.task.promise]);
    if (this.abort.signal.aborted) return;
    this.pdf = pdf;

    const eventBus = (this.eventBus = new lib.EventBus());
    const linkService = new lib.PDFLinkService({ eventBus, externalLinkTarget: lib.LinkTarget.BLANK });
    const findController = new lib.PDFFindController({ linkService, eventBus });
    this.viewer = new lib.PDFViewer({
      container: this.container,
      eventBus,
      linkService,
      findController,
      annotationMode: AnnotationMode.ENABLE,
      annotationEditorMode: AnnotationEditorType.DISABLE,
      imageResourcesPath: '/pdfjs/images/',
      removePageBorders: true,
      // Aceito pelo PDF.js, mas ausente dos tipos publicados.
      ...({ abortSignal: this.abort.signal } as object),
    });
    linkService.setViewer(this.viewer);

    const options = { signal: this.abort.signal };
    eventBus.on('pagesinit', () => this.onPagesInit(), options);
    eventBus.on('pagerendered', (e: { pageNumber: number }) => this.ensureHost(e.pageNumber), options);
    eventBus.on('pagechanging', (e: { pageNumber: number }) => this.cb.onChange({ page: e.pageNumber }), options);
    eventBus.on(
      'scalechanging',
      (e: { scale: number; presetValue?: string }) => {
        this.cb.onChange({ scale: e.scale });
        localStorage.setItem(this.zoomKey, e.presetValue ?? String(e.scale));
      },
      options,
    );
    eventBus.on(
      'updateviewarea',
      (e: { location: { pageNumber: number; top: number } }) => this.onMove(e.location.pageNumber, e.location.top),
      options,
    );
    const onFind = (e: { state?: number; matchesCount: { current: number; total: number } }) =>
      this.cb.onChange({ find: { ...e.matchesCount, pending: e.state === FIND_PENDING } });
    eventBus.on('updatefindmatchescount', onFind, options);
    eventBus.on('updatefindcontrolstate', onFind, options);

    this.listenGestures();
    this.viewer.setDocument(pdf);
    linkService.setDocument(pdf, null);
    this.cb.onChange({ pdf });
  }

  /**
   * Cada página ganha um elemento fixo para as anotações. O PDF.js limpa a página a cada
   * zoom; quando isso acontece, o elemento volta para o lugar com o conteúdo intacto.
   */
  private ensureHost(page: number): void {
    if (this.hosts.has(page)) return;
    const div = this.viewer.getPageView(page - 1)?.div as HTMLDivElement | undefined;
    if (!div) return;
    const host = document.createElement('div');
    host.className = 'ann-host';
    div.append(host);
    const observer = new MutationObserver(() => {
      if (host.parentNode !== div) div.append(host);
    });
    observer.observe(div, { childList: true });
    this.abort.signal.addEventListener('abort', () => observer.disconnect());
    this.hosts.set(page, host);
    this.cb.onChange({ hosts: new Map(this.hosts) });
  }

  pageInfo(page: number): PageInfo | null {
    const view = this.viewer?.getPageView(page - 1);
    return view?.div ? { div: view.div, viewport: view.viewport } : null;
  }

  /** Tamanho na tela, em pixels, de uma unidade do PDF. */
  get pixelsPerUnit(): number {
    return (this.viewer?.currentScale ?? 1) * CSS_UNITS;
  }

  private get zoomKey(): string {
    return `zoom:${this.doc.id}`;
  }

  private async onPagesInit(): Promise<void> {
    this.viewer.currentScaleValue = localStorage.getItem(this.zoomKey) ?? 'auto';
    this.restorePosition();
    this.cb.onChange({ status: 'ready', page: this.viewer.currentPageNumber });
    this.container.focus({ preventScroll: true });
    this.resizeObserver = new ResizeObserver(() => {
      // Ajustes automáticos ("largura", "página") acompanham o tamanho da janela.
      const value = this.viewer.currentScaleValue;
      if (value && Number.isNaN(Number(value))) this.viewer.currentScaleValue = value;
    });
    this.resizeObserver.observe(this.container);

    // Com páginas de tamanhos diferentes, as alturas só ficam certas depois que todas carregam.
    let touched = false;
    const touch = () => (touched = true);
    for (const type of ['pointerdown', 'wheel', 'keydown']) {
      this.container.addEventListener(type, touch, { once: true, passive: true, signal: this.abort.signal });
    }
    await this.viewer.pagesPromise;
    if (this.abort.signal.aborted) return;
    if (!touched && !this.viewer.hasEqualPageSizes) this.restorePosition();
    this.tracking = true;
  }

  private restorePosition(): void {
    const { page, top } = this.doc;
    if (!page || page > this.viewer.pagesCount) return;
    this.viewer.scrollPageIntoView({
      pageNumber: page,
      destArray: top === null ? null : [null, { name: 'XYZ' }, null, top, null],
      ignoreDestinationZoom: true,
      allowNegativeOffset: true,
    } as unknown as Parameters<typeof this.viewer.scrollPageIntoView>[0]);
  }

  private onMove(page: number, top: number): void {
    if (!this.tracking || (this.position?.page === page && this.position.top === top)) return;
    this.position = { page, top };
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.savePosition(), 1000);
  }

  savePosition = (): void => {
    clearTimeout(this.saveTimer);
    const position = this.position;
    if (!position || !this.pdf) return;
    this.position = null;
    const body = { ...position, pageCount: this.pdf.numPages };
    api('PUT', `/api/documents/${this.doc.id}/state`, body, { keepalive: true }).catch(() => {
      // Sem conexão: tenta outra vez no próximo movimento ou ao sair.
      this.position ??= position;
    });
  };

  private listenGestures(): void {
    const { container } = this;
    const { signal } = this.abort;
    let target = 0;
    let idle: ReturnType<typeof setTimeout> | undefined;
    const zoomTo = (scale: number, origin: [number, number]) => {
      const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
      this.viewer.updateScale({ drawingDelay: 300, scaleFactor: next / this.viewer.currentScale, origin });
    };

    // Ctrl + roda, e também o gesto de pinça dos touchpads.
    container.addEventListener(
      'wheel',
      (e) => {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        if (this.viewer.currentScale === 0) return;
        target ||= this.viewer.currentScale;
        const delta = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? e.deltaY * 30 : e.deltaY;
        target *= Math.exp(-Math.max(-60, Math.min(60, delta)) / 300);
        target = Math.min(MAX_SCALE, Math.max(MIN_SCALE, target));
        zoomTo(target, [e.clientX, e.clientY]);
        clearTimeout(idle);
        idle = setTimeout(() => (target = 0), 250);
      },
      { passive: false, signal },
    );

    // Pinça com dois dedos.
    let pinch: { distance: number; scale: number; x: number; y: number } | null = null;
    const middle = (t: TouchList) => [(t[0]!.clientX + t[1]!.clientX) / 2, (t[0]!.clientY + t[1]!.clientY) / 2] as const;
    const distance = (t: TouchList) => Math.hypot(t[0]!.clientX - t[1]!.clientX, t[0]!.clientY - t[1]!.clientY);
    container.addEventListener(
      'touchstart',
      (e) => {
        if (e.touches.length === 2) {
          const [x, y] = middle(e.touches);
          pinch = { distance: distance(e.touches), scale: this.viewer.currentScale, x, y };
        } else {
          pinch = null;
        }
        if (pinch) e.preventDefault();
      },
      { passive: false, signal },
    );
    container.addEventListener(
      'touchmove',
      (e) => {
        if (!pinch || e.touches.length !== 2) return;
        e.preventDefault();
        const [x, y] = middle(e.touches);
        zoomTo((pinch.scale * distance(e.touches)) / pinch.distance, [x, y]);
        // Arrastar com os dois dedos também rola a página.
        container.scrollBy(pinch.x - x, pinch.y - y);
        pinch.x = x;
        pinch.y = y;
      },
      { passive: false, signal },
    );
    const end = () => (pinch = null);
    container.addEventListener('touchend', end, { signal });
    container.addEventListener('touchcancel', end, { signal });
  }

  goToPage(page: number): void {
    if (page >= 1 && page <= this.viewer.pagesCount) this.viewer.currentPageNumber = page;
  }

  zoom(direction: 1 | -1): void {
    this.viewer.updateScale({ steps: direction });
  }

  fit(mode: 'page-width' | 'page-fit'): void {
    this.viewer.currentScaleValue = mode;
  }

  find(query: string, options: { again?: boolean; previous?: boolean } = {}): void {
    this.eventBus?.dispatch('find', {
      source: this,
      type: options.again ? 'again' : '',
      query,
      caseSensitive: false,
      entireWord: false,
      highlightAll: true,
      findPrevious: options.previous ?? false,
      matchDiacritics: false,
    });
  }

  closeFind(): void {
    this.eventBus?.dispatch('findbarclose', { source: this });
  }

  destroy(): void {
    if (this.viewer) this.savePosition();
    this.abort.abort();
    this.resizeObserver?.disconnect();
    if (this.viewer) this.viewer.setDocument(null as unknown as PdfDocument);
    void this.task.destroy();
  }
}
