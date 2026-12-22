import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Download,
  EllipsisVertical,
  FileDown,
  Maximize,
  MoveHorizontal,
  PanelLeft,
  Search,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AttachmentPanel } from './annotations/AttachmentPanel.tsx';
import { clientToPdf, InputController } from './annotations/input.ts';
import { AnnotationLayers, type PageGeometry } from './annotations/Layer.tsx';
import { newId, type AttachmentAnnotation, type AttachmentData, type FontName, type TextAnnotation } from './annotations/model.ts';
import { updateSettings, useSettings, type Tool } from './annotations/settings.ts';
import { AnnotationStore } from './annotations/store.ts';
import { Sync, type SaveStatus } from './annotations/sync.ts';
import { AnnotationToolbar, SaveIndicator, TOOL_KEYS } from './annotations/Toolbar.tsx';
import { queueUpload, useUploads } from './annotations/uploads.ts';
import { api, fileUrl, limits, type Doc } from './api.ts';
import { exportDocument } from './export/exportDocument.ts';
import { goBack } from './router.ts';
import { Thumbnails } from './Thumbnails.tsx';
import { ask, Menu, toast } from './ui.tsx';
import { initialViewerState, PdfView, type ViewerState } from './viewer.ts';

const AttachmentViewer = lazy(() => import('./annotations/AttachmentViewer.tsx'));

const ICON = 20;
const isWide = () => matchMedia('(min-width: 800px)').matches;

export default function Reader({ id }: { id: string }) {
  const container = useRef<HTMLDivElement>(null);
  const view = useRef<PdfView | null>(null);
  const [doc, setDoc] = useState<Doc | null>(null);
  const [state, setState] = useState<ViewerState>(initialViewerState);
  const [error, setError] = useState('');
  const [thumbs, setThumbs] = useState(false);
  const [searching, setSearching] = useState(false);
  const store = useMemo(() => new AnnotationStore(), [id]);
  const [annotationsReady, setAnnotationsReady] = useState(false);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>({ state: 'saved', pending: 0 });
  const { tool } = useSettings();
  const geometries = useRef(new Map<number, PageGeometry>());
  const fileInput = useRef<HTMLInputElement>(null);
  const attachPoint = useRef<{ page: number; x: number; y: number } | null>(null);
  const [panel, setPanel] = useState<{ annotation: AttachmentAnnotation; anchor: DOMRect } | null>(null);
  const [viewing, setViewing] = useState<AttachmentData | null>(null);
  const uploads = useUploads();

  const back = () => goBack(doc?.folderId ? `/pasta/${doc.folderId}` : '/');

  useEffect(() => {
    let current: PdfView | null = null;
    let cancelled = false;
    updateSettings({ tool: 'read' });
    const sync = new Sync(id, store, setSaveStatus);
    sync.watch();
    sync.load().then(
      ({ offline }) => {
        if (cancelled) return;
        setAnnotationsReady(true);
        if (offline) toast('Sem conexão: mostrando as anotações guardadas neste aparelho.');
      },
      (e: Error) => !cancelled && toast(`Não foi possível carregar as anotações: ${e.message}`, { error: true }),
    );
    api<Doc>('GET', `/api/documents/${id}`).then(
      (loaded) => {
        if (cancelled) return;
        setDoc(loaded);
        document.title = loaded.name;
        current = view.current = new PdfView(loaded, container.current!, {
          onChange: (change) => setState((s) => ({ ...s, ...change })),
          onError: setError,
          askPassword: async (wrong) => {
            const answer = await ask({
              title: wrong ? 'Senha incorreta' : 'PDF protegido por senha',
              message: wrong ? 'Confira a senha e tente de novo.' : 'Digite a senha deste PDF. Ela não é guardada.',
              fields: [{ name: 'password', label: 'Senha do PDF', type: 'password' }],
              confirm: 'Abrir',
            });
            if (!answer && !cancelled) goBack('/');
            return answer ? answer.password! : null;
          },
        });
      },
      (e: Error) => !cancelled && setError(e.message),
    );
    const onHide = () => document.visibilityState === 'hidden' && current?.savePosition();
    document.addEventListener('visibilitychange', onHide);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onHide);
      current?.destroy();
      sync.destroy();
    };
  }, [id, store]);

  const ready = state.status === 'ready';
  const canAnnotate = ready && annotationsReady;

  useEffect(() => {
    if (!canAnnotate) return;
    const controller = new InputController({
      container: container.current!,
      store,
      pageInfo: (page) => view.current!.pageInfo(page),
      pixelsPerUnit: () => view.current!.pixelsPerUnit,
      onAttach: (page, x, y) => {
        attachPoint.current = { page, x, y };
        fileInput.current!.click();
      },
    });
    return () => controller.destroy();
  }, [canAnnotate, store]);

  const geometry = useCallback((page: number): PageGeometry | null => {
    const cached = geometries.current.get(page);
    if (cached) return cached;
    const info = view.current?.pageInfo(page);
    if (!info) return null;
    const g = (info.viewport as unknown as { clone(o: { scale: number }): PageGeometry }).clone({ scale: 1 });
    geometries.current.set(page, g);
    return g;
  }, []);

  const finishEdit = useCallback(
    (annotation: TextAnnotation, text: string) => {
      if (store.editing !== annotation.id) return;
      const isDraft = store.draft?.id === annotation.id;
      store.setUi({ editing: null, draft: null });
      const current = isDraft ? annotation : store.get(annotation.id);
      if (!current || current.type !== 'text') return;
      if (!text.trim()) {
        if (!isDraft) store.remove(current.id);
      } else if (isDraft || text !== current.data.text) {
        store.set({ ...current, data: { ...current.data, text } });
      }
    },
    [store],
  );

  /** Conclui a edição de texto em andamento (o foco pode ter se perdido no zoom). */
  const finishActiveEdit = useCallback(() => {
    const el = document.querySelector<HTMLElement>('.ann-text.editing');
    const annotation = store.editing ? (store.draft ?? store.get(store.editing)) : null;
    if (el && annotation?.type === 'text') finishEdit(annotation, el.innerText.replace(/\n$/, ''));
  }, [store, finishEdit]);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (store.editing && !(e.target as HTMLElement).closest('.ann-text.editing')) finishActiveEdit();
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [store, finishActiveEdit]);

  const chooseTool = useCallback(
    (next: Tool) => {
      finishActiveEdit();
      store.setUi({ selection: [] });
      updateSettings({ tool: next });
    },
    [store, finishActiveEdit],
  );

  /** Cria um clipe para cada arquivo, a partir do ponto escolhido, e põe os arquivos na fila de envio. */
  const attachFiles = useCallback(
    (files: File[], point: { page: number; x: number; y: number }) => {
      const accepted = files.filter((file) => {
        if (file.size <= limits.maxUploadBytes) return true;
        toast(`“${file.name}” passa do limite de ${Math.floor(limits.maxUploadBytes / 1048576)} MB.`, { error: true });
        return false;
      });
      if (!accepted.length) return;
      store.begin();
      accepted.forEach((file, i) => {
        const attachmentId = newId();
        store.set({
          id: newId(),
          page: point.page,
          type: 'attachment',
          data: {
            // Vários arquivos de uma vez ficam lado a lado.
            x: Math.round((point.x + i * 14) * 100) / 100,
            y: Math.round(point.y * 100) / 100,
            attachmentId,
            name: [...file.name].slice(0, 200).join('') || 'arquivo',
            size: file.size,
            mime: file.type || 'application/octet-stream',
          },
        });
        void queueUpload(id, attachmentId, file);
      });
      store.commit();
    },
    [id, store],
  );

  const openAttachment = useCallback((annotationId: string) => {
    const annotation = store.get(annotationId);
    const pin = document.querySelector(`.ann-pin[data-ann-id="${CSS.escape(annotationId)}"]`);
    if (annotation?.type === 'attachment' && pin) setPanel({ annotation, anchor: pin.getBoundingClientRect() });
  }, [store]);

  const deleteSelection = useCallback(() => {
    if (!store.selection.length) return;
    store.begin();
    for (const id of store.selection) store.remove(id);
    store.commit();
  }, [store]);

  const restyle = useCallback(
    (change: { color?: string; font?: FontName; size?: number }) => {
      store.begin();
      for (const id of store.selection) {
        const a = store.get(id);
        if (a?.type === 'text') store.set({ ...a, data: { ...a.data, ...change } });
        else if (a?.type === 'ink' && change.color) store.set({ ...a, data: { ...a.data, color: change.color } });
      }
      store.commit();
    },
    [store],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const typing = target.closest('input, textarea, select, [contenteditable]');
      if (e.altKey || document.querySelector('dialog[open]') || typing) return;
      if (!(e.ctrlKey || e.metaKey)) {
        if ((e.key === 'Delete' || e.key === 'Backspace') && store.selection.length) {
          e.preventDefault();
          deleteSelection();
        } else if (e.key === 'Escape' && store.selection.length) {
          store.setUi({ selection: [] });
        } else if (TOOL_KEYS[e.key.toLowerCase()] && canAnnotate && !e.shiftKey) {
          chooseTool(TOOL_KEYS[e.key.toLowerCase()]!);
        }
        return;
      }
      const action: Record<string, () => void> = {
        z: () => (e.shiftKey ? store.redo() : store.undo()),
        y: () => store.redo(),
        f: () => setSearching(true),
        '=': () => view.current?.zoom(1),
        '+': () => view.current?.zoom(1),
        '-': () => view.current?.zoom(-1),
        '0': () => view.current?.fit('page-width'),
      };
      const run = action[e.key.toLowerCase()];
      if (!run) return;
      e.preventDefault();
      run();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [store, canAnnotate, chooseTool, deleteSelection]);

  return (
    <div className="reader">
      <header className="reader-bar">
        <button className="icon-button" onClick={back} aria-label="Voltar à biblioteca" title="Voltar à biblioteca">
          <ArrowLeft size={ICON} />
        </button>
        <button
          className="icon-button"
          aria-label="Miniaturas"
          title="Miniaturas"
          aria-pressed={thumbs}
          disabled={!ready}
          onClick={() => setThumbs(!thumbs)}
        >
          <PanelLeft size={ICON} />
        </button>
        <h1>{doc?.name}</h1>
        <SaveIndicator
          status={
            uploads.pending.size && saveStatus.state === 'saved'
              ? { state: uploads.offline ? 'offline' : 'saving', pending: uploads.pending.size }
              : saveStatus
          }
        />
        <button
          className="icon-button"
          aria-label="Buscar no texto"
          title="Buscar no texto (Ctrl+F)"
          aria-pressed={searching}
          disabled={!ready}
          onClick={() => setSearching(!searching)}
        >
          <Search size={ICON} />
        </button>
        <Menu
          label="Mais opções"
          icon={<EllipsisVertical size={ICON} />}
          items={[
            {
              label: 'Ajustar à largura',
              icon: <MoveHorizontal size={18} />,
              run: () => ready && view.current?.fit('page-width'),
            },
            { label: 'Página inteira', icon: <Maximize size={18} />, run: () => ready && view.current?.fit('page-fit') },
            {
              label: 'Exportar PDF',
              icon: <FileDown size={18} />,
              run: () => {
                if (!doc || !canAnnotate) return toast('Espere o documento terminar de abrir.');
                finishActiveEdit();
                void exportDocument(doc, store.all());
              },
            },
            {
              label: 'Baixar original',
              icon: <Download size={18} />,
              run: () => doc && location.assign(`${fileUrl(doc)}?download`),
            },
          ]}
        />
      </header>

      <AnnotationToolbar
        store={store}
        disabled={!canAnnotate}
        onTool={chooseTool}
        onDelete={deleteSelection}
        onRestyle={restyle}
        onOpenAttachment={openAttachment}
      />

      {searching && ready && (
        <FindBar
          find={state.find}
          onFind={(query, options) => view.current!.find(query, options)}
          onClose={() => {
            view.current?.closeFind();
            setSearching(false);
            container.current?.focus({ preventScroll: true });
          }}
        />
      )}

      <div className="reader-body">
        {thumbs && state.pdf && (
          <Thumbnails
            pdf={state.pdf}
            page={state.page}
            onSelect={(page) => {
              view.current!.goToPage(page);
              if (!isWide()) setThumbs(false);
            }}
          />
        )}
        <div
          className="viewport"
          onDragOver={(e) => {
            if (canAnnotate && e.dataTransfer.types.includes('Files')) {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'copy';
            }
          }}
          onDrop={(e) => {
            if (!canAnnotate || !e.dataTransfer.files.length) return;
            e.preventDefault();
            const pageEl = document
              .elementsFromPoint(e.clientX, e.clientY)
              .map((el) => el.closest<HTMLElement>('.page'))
              .find(Boolean);
            const page = Number(pageEl?.dataset.pageNumber);
            const info = page ? view.current!.pageInfo(page) : null;
            if (!info) return toast('Solte o arquivo sobre uma página.', { error: true });
            const [x, y] = clientToPdf(info, e.clientX, e.clientY);
            attachFiles([...e.dataTransfer.files], { page, x, y });
          }}
        >
          {/* O PDF.js controla o conteúdo deste bloco; o React não mexe nele. */}
          <div
            className={tool === 'read' ? 'pdf-container' : `pdf-container annotating tool-${tool}`}
            ref={container}
            tabIndex={0}
            aria-label="Páginas do PDF"
          >
            <div className="pdfViewer" />
          </div>
          {annotationsReady && (
            <AnnotationLayers
              store={store}
              hosts={state.hosts}
              geometry={geometry}
              onFinishEdit={finishEdit}
              onOpenPin={(annotation, anchor) => setPanel({ annotation, anchor })}
            />
          )}
          {error ? (
            <div className="center over" role="alert">
              <p>{error}</p>
              <button className="button primary" onClick={back}>
                Voltar à biblioteca
              </button>
            </div>
          ) : (
            !ready && (
              <div className="center over">
                <p>Abrindo…</p>
                {state.progress > 0 && <progress value={state.progress} max={1} />}
              </div>
            )
          )}
          {ready && (
            <div className="page-pill">
              <PageInput page={state.page} total={state.pdf!.numPages} onGo={(p) => view.current!.goToPage(p)} />
              <button className="icon-button" aria-label="Diminuir zoom" title="Diminuir zoom" onClick={() => view.current!.zoom(-1)}>
                <ZoomOut size={ICON} />
              </button>
              <button className="zoom-value" title="Ajustar à largura" onClick={() => view.current!.fit('page-width')}>
                {Math.round(state.scale * 100)}%
              </button>
              <button className="icon-button" aria-label="Aumentar zoom" title="Aumentar zoom" onClick={() => view.current!.zoom(1)}>
                <ZoomIn size={ICON} />
              </button>
            </div>
          )}
        </div>
      </div>
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        aria-label="Arquivo para anexar"
        onChange={(e) => {
          const point = attachPoint.current;
          if (point && e.target.files?.length) attachFiles([...e.target.files], point);
          attachPoint.current = null;
          e.target.value = '';
        }}
      />
      {panel && (
        <AttachmentPanel
          annotation={panel.annotation}
          anchor={panel.anchor}
          onClose={() => setPanel(null)}
          onView={(data) => {
            setViewing(data);
            setPanel(null);
          }}
          onDelete={() => {
            store.remove(panel.annotation.id);
            setPanel(null);
            toast(`Anexo “${panel.annotation.data.name}” excluído.`, { action: { label: 'Desfazer', run: () => store.undo() } });
          }}
        />
      )}
      {viewing && (
        <Suspense>
          <AttachmentViewer data={viewing} onClose={() => setViewing(null)} />
        </Suspense>
      )}
    </div>
  );
}

function PageInput({ page, total, onGo }: { page: number; total: number; onGo: (page: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft) onGo(Math.min(total, Math.max(1, Number(draft))));
    setDraft(null);
  };
  return (
    <form
      className="page-input"
      onSubmit={(e) => {
        e.preventDefault();
        commit();
      }}
    >
      <input
        aria-label="Ir para a página"
        inputMode="numeric"
        value={draft ?? page}
        style={{ width: `${String(total).length + 1.5}ch` }}
        onFocus={(e) => e.target.select()}
        onChange={(e) => setDraft(e.target.value.replace(/\D/g, ''))}
        onBlur={commit}
      />
      <span>de {total}</span>
    </form>
  );
}

interface FindBarProps {
  find: ViewerState['find'];
  onFind: (query: string, options?: { again?: boolean; previous?: boolean }) => void;
  onClose: () => void;
}

function FindBar({ find, onFind, onClose }: FindBarProps) {
  const [query, setQuery] = useState('');
  const result = !query
    ? ''
    : find.total
      ? `${find.current} de ${find.total}`
      : find.pending
        ? 'Buscando…'
        : 'Nada encontrado';
  return (
    <form
      className="find-bar"
      role="search"
      onKeyDown={(e) => e.key === 'Escape' && onClose()}
      onSubmit={(e) => {
        e.preventDefault();
        onFind(query, { again: true });
      }}
    >
      <input
        type="search"
        autoFocus
        placeholder="Buscar no PDF"
        aria-label="Buscar no PDF"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          onFind(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && e.shiftKey) {
            e.preventDefault();
            onFind(query, { again: true, previous: true });
          }
        }}
      />
      <span role="status">{result}</span>
      <button
        type="button"
        className="icon-button"
        aria-label="Resultado anterior"
        disabled={!find.total}
        onClick={() => onFind(query, { again: true, previous: true })}
      >
        <ChevronUp size={ICON} />
      </button>
      <button type="submit" className="icon-button" aria-label="Próximo resultado" disabled={!find.total}>
        <ChevronDown size={ICON} />
      </button>
      <button type="button" className="icon-button" aria-label="Fechar busca" onClick={onClose}>
        <X size={ICON} />
      </button>
    </form>
  );
}
