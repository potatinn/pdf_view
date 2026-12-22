import { Download, Eye, Paperclip, Trash2, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AttachmentAnnotation, AttachmentData } from './model.ts';
import { previewKind, sniffMime } from './preview.ts';
import { localFile, useUploads } from './uploads.ts';

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1048576).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB`;
}

interface Props {
  annotation: AttachmentAnnotation;
  anchor: DOMRect;
  onView: (data: AttachmentData) => void;
  onDelete: () => void;
  onClose: () => void;
}

/** Painel do clipe: mostra uma prévia e permite visualizar, baixar ou excluir. */
export function AttachmentPanel({ annotation, anchor, onView, onDelete, onClose }: Props) {
  const { attachmentId, name, size, mime } = annotation.data;
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number }>({ left: anchor.left, top: anchor.bottom + 6 });
  const pending = useUploads().pending.has(attachmentId);
  const [localUrl, setLocalUrl] = useState<string | null>(null);
  const url = localUrl ?? `/api/attachments/${attachmentId}`;
  // Só para arquivos que o nome e o tipo não identificam: undefined = ainda conferindo.
  const [detected, setDetected] = useState<string | null | undefined>(undefined);
  const known = previewKind(name, mime);
  const kind = known ?? (detected ? previewKind('', detected) : null);
  // SVG só aparece no visualizador, que o abre como imagem isolada.
  const preview = kind === 'image' && (!mime.startsWith('image/') || mime.includes('svg')) ? null : kind;

  // Enquanto o envio não termina, o arquivo vem do próprio aparelho.
  useEffect(() => {
    if (!pending) return setLocalUrl(null);
    let created: string | null = null;
    void localFile(attachmentId).then((blob) => {
      if (blob) setLocalUrl((created = URL.createObjectURL(blob)));
    });
    return () => {
      if (created) URL.revokeObjectURL(created);
    };
  }, [pending, attachmentId]);

  useEffect(() => {
    if (known) return;
    let cancelled = false;
    void (async () => {
      const blob =
        (await localFile(attachmentId)) ??
        (await fetch(`/api/attachments/${attachmentId}`, { headers: { Range: 'bytes=0-4095' } }).then((r) => (r.ok ? r.blob() : null)));
      return blob && sniffMime(new Uint8Array(await blob.slice(0, 4096).arrayBuffer()));
    })()
      .catch(() => null)
      .then((found) => !cancelled && setDetected(found));
    return () => {
      cancelled = true;
    };
  }, [known, attachmentId]);

  useLayoutEffect(() => {
    const rect = ref.current!.getBoundingClientRect();
    const left = Math.max(8, Math.min(anchor.left + anchor.width / 2 - rect.width / 2, innerWidth - rect.width - 8));
    const below = anchor.bottom + 6;
    const top = below + rect.height > innerHeight - 8 ? Math.max(8, anchor.top - rect.height - 6) : below;
    setPosition({ left, top });
  }, [anchor, localUrl, detected]);

  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('a, button')?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    const onDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement;
      if (!ref.current?.contains(target) && !target.closest(`[data-ann-id="${CSS.escape(annotation.id)}"]`)) onClose();
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown, true);
    };
  }, [annotation.id, onClose]);

  return (
    <div ref={ref} className="attachment-panel" role="dialog" aria-label={`Anexo ${name}`} style={position}>
      <div className="attachment-head">
        <Paperclip size={18} aria-hidden />
        <div>
          <strong>{name}</strong>
          <small>
            {formatBytes(size)}
            {pending && ' · ainda não enviado ao servidor'}
          </small>
        </div>
        <button className="icon-button" aria-label="Fechar" onClick={onClose}>
          <X size={18} />
        </button>
      </div>
      {preview === 'image' && <img src={url} alt="" />}
      {preview === 'audio' && <audio src={url} controls preload="metadata" />}
      {preview === 'video' && <video src={url} controls preload="metadata" />}
      {!kind && detected === null && <small>Este tipo de arquivo não tem visualização no app.</small>}
      <div className="attachment-actions">
        {kind && (
          <button className="button primary" onClick={() => onView(known ? annotation.data : { ...annotation.data, mime: detected! })}>
            <Eye size={18} /> Visualizar
          </button>
        )}
        <a className={kind ? 'button' : 'button primary'} href={localUrl ?? `${url}?download`} download={name}>
          <Download size={18} /> Baixar
        </a>
        <button className="button danger" onClick={onDelete}>
          <Trash2 size={18} /> Excluir
        </button>
      </div>
    </div>
  );
}
