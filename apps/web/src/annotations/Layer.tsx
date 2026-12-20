import { Paperclip } from 'lucide-react';
import { memo, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { FONTS, inkPath, type Annotation, type AttachmentAnnotation, type InkAnnotation, type TextAnnotation } from './model.ts';
import { getSettings } from './settings.ts';
import { useUploads } from './uploads.ts';
import type { AnnotationStore } from './store.ts';

/** Parte da janela de visualização usada para posicionar as anotações (tamanho 1:1 com o PDF). */
export interface PageGeometry {
  width: number;
  height: number;
  transform: number[];
  convertToViewportPoint(x: number, y: number): number[];
}

interface LayersProps {
  store: AnnotationStore;
  hosts: Map<number, HTMLDivElement>;
  geometry: (page: number) => PageGeometry | null;
  onFinishEdit: (annotation: TextAnnotation, text: string) => void;
  onOpenPin: (annotation: AttachmentAnnotation, anchor: DOMRect) => void;
}

export function AnnotationLayers({ store, hosts, geometry, onFinishEdit, onOpenPin }: LayersProps) {
  return (
    <>
      {[...hosts].map(([page, host]) => {
        const g = geometry(page);
        return g && createPortal(
            <PageLayer store={store} page={page} geometry={g} onFinishEdit={onFinishEdit} onOpenPin={onOpenPin} />,
            host,
            page,
          )
      })}
    </>
  );
}

interface PageProps {
  store: AnnotationStore;
  page: number;
  geometry: PageGeometry;
  onFinishEdit: (annotation: TextAnnotation, text: string) => void;
  onOpenPin: (annotation: AttachmentAnnotation, anchor: DOMRect) => void;
}

const PageLayer = memo(function PageLayer({ store, page, geometry, onFinishEdit, onOpenPin }: PageProps) {
  const items = useSyncExternalStore(store.subscribe, () => store.byPage(page));
  const selection = useSyncExternalStore(store.subscribe, () => store.selection);
  const editing = useSyncExternalStore(store.subscribe, () => store.editing);
  const draft = useSyncExternalStore(store.subscribe, () => (store.draft?.page === page ? store.draft : null));
  const { width, height, transform } = geometry;

  const inks = items.filter((a): a is InkAnnotation => a.type === 'ink');
  const texts = items.filter((a): a is TextAnnotation => a.type === 'text');
  if (draft?.type === 'text') texts.push(draft);
  const pins = items.filter((a): a is AttachmentAnnotation => a.type === 'attachment');

  return (
    <>
      <svg className="ann-svg" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden>
        <g transform={`matrix(${transform.join(' ')})`}>
          {inks.map((a) => (
            <Ink key={a.id} annotation={a} />
          ))}
          <g className="ann-live" />
        </g>
      </svg>
      {texts.map((a) => (
        <TextBox
          key={a.id}
          annotation={a}
          geometry={geometry}
          editing={editing === a.id}
          onFinish={(text) => onFinishEdit(a, text)}
        />
      ))}
      {pins.map((a) => (
        <Pin key={a.id} annotation={a} geometry={geometry} onOpen={onOpenPin} />
      ))}
      {selection.length > 0 && <SelectionBox ids={selection} items={items} />}
    </>
  );
});

const Ink = memo(function Ink({ annotation: { id, data } }: { annotation: InkAnnotation }) {
  const d = inkPath(data);
  return data.highlighter ? (
    <path
      data-ann-id={id}
      d={d}
      fill="none"
      stroke={data.color}
      strokeWidth={data.width}
      strokeOpacity={data.opacity}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ) : (
    <path data-ann-id={id} d={d} fill={data.color} fillOpacity={data.opacity} />
  );
});

function Pin({
  annotation,
  geometry,
  onOpen,
}: {
  annotation: AttachmentAnnotation;
  geometry: PageGeometry;
  onOpen: (annotation: AttachmentAnnotation, anchor: DOMRect) => void;
}) {
  const { data } = annotation;
  const pending = useUploads().pending.has(data.attachmentId);
  const [x, y] = geometry.convertToViewportPoint(data.x, data.y) as [number, number];
  return (
    <button
      type="button"
      data-ann-id={annotation.id}
      className={pending ? 'ann-pin pending' : 'ann-pin'}
      style={{ left: `${(x / geometry.width) * 100}%`, top: `${(y / geometry.height) * 100}%` }}
      aria-label={`Anexo: ${data.name}${pending ? ' (enviando)' : ''}`}
      title={data.name}
      onClick={(e) => {
        // Com "Selecionar", o toque seleciona e arrasta; o painel abre pela barra.
        if (getSettings().tool !== 'select') onOpen(annotation, e.currentTarget.getBoundingClientRect());
      }}
    >
      <Paperclip size={18} strokeWidth={2.4} />
    </button>
  );
}

interface TextBoxProps {
  annotation: TextAnnotation;
  geometry: PageGeometry;
  editing: boolean;
  onFinish: (text: string) => void;
}

function TextBox({ annotation: { id, data }, geometry, editing, onFinish }: TextBoxProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [x, y] = geometry.convertToViewportPoint(data.x, data.y) as [number, number];

  useEffect(() => {
    const el = ref.current!;
    if (!editing) return;
    el.textContent = data.text;
    el.focus({ preventScroll: true });
    // Cursor no fim do texto.
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    getSelection()?.removeAllRanges();
    getSelection()?.addRange(range);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- só ao entrar em edição
  }, [editing]);

  return (
    <div
      ref={ref}
      data-ann-id={id}
      className={editing ? 'ann-text editing' : 'ann-text'}
      style={{
        left: `${(x / geometry.width) * 100}%`,
        top: `${(y / geometry.height) * 100}%`,
        width: `${(data.width / geometry.width) * 100}%`,
        fontFamily: FONTS[data.font].css,
        fontSize: `calc(var(--total-scale-factor) * ${data.size}px)`,
        color: data.color,
      }}
      contentEditable={editing ? 'plaintext-only' : undefined}
      suppressContentEditableWarning
      role={editing ? 'textbox' : undefined}
      aria-multiline={editing || undefined}
      aria-label={editing ? 'Texto da anotação' : undefined}
      spellCheck={editing}
      onBlur={editing ? (e) => onFinish(e.currentTarget.innerText.replace(/\n$/, '')) : undefined}
      onKeyDown={
        editing
          ? (e) => {
              e.stopPropagation();
              if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) e.currentTarget.blur();
            }
          : undefined
      }
    >
      {editing ? null : data.text}
    </div>
  );
}

/** Retângulo em volta dos itens selecionados, medido nos próprios elementos. */
function SelectionBox({ ids, items }: { ids: string[]; items: Annotation[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const single = ids.length === 1 ? items.find((a) => a.id === ids[0]) : undefined;

  useLayoutEffect(() => {
    const host = ref.current?.parentElement;
    if (!host) return;
    const measure = () => {
      const area = host.getBoundingClientRect();
      let [l, t, r, b] = [Infinity, Infinity, -Infinity, -Infinity];
      for (const id of ids) {
        const el = host.querySelector(`[data-ann-id="${CSS.escape(id)}"]`);
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        [l, t, r, b] = [Math.min(l, rect.left), Math.min(t, rect.top), Math.max(r, rect.right), Math.max(b, rect.bottom)];
      }
      if (l === Infinity || !area.width) return setBox(null);
      const pad = 4;
      setBox({
        left: ((l - pad - area.left) / area.width) * 100,
        top: ((t - pad - area.top) / area.height) * 100,
        width: ((r - l + 2 * pad) / area.width) * 100,
        height: ((b - t + 2 * pad) / area.height) * 100,
      });
    };
    measure();
    // Texto muda de altura quando a fonte carrega ou o zoom muda.
    const observer = new ResizeObserver(measure);
    host.querySelectorAll('.ann-text').forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [ids, items]);

  return (
    <div
      ref={ref}
      className="ann-selection"
      hidden={!box}
      style={box ? { left: `${box.left}%`, top: `${box.top}%`, width: `${box.width}%`, height: `${box.height}%` } : undefined}
    >
      {single?.type === 'text' && (
        <>
          <span className="ann-handle" data-handle="w" />
          <span className="ann-handle" data-handle="e" />
        </>
      )}
    </div>
  );
}
