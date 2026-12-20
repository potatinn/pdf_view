import { Download, ExternalLink, Paperclip, Trash2, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AttachmentAnnotation } from './model.ts';
import { localFile, useUploads } from './uploads.ts';

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1048576).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB`;
}

interface Props {
  annotation: AttachmentAnnotation;
  anchor: DOMRect;
  onDelete: () => void;
  onClose: () => void;
}

/** Painel do clipe: mostra o arquivo e permite abrir, baixar ou excluir. */
export function AttachmentPanel({ annotation, anchor, onDelete, onClose }: Props) {
  const { attachmentId, name, size, mime } = annotation.data;
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number }>({ left: anchor.left, top: anchor.bottom + 6 });
  const pending = useUploads().pending.has(attachmentId);
  const [localUrl, setLocalUrl] = useState<string | null>(null);
  const url = localUrl ?? `/api/attachments/${attachmentId}`;
  const preview = mime.startsWith('image/') && !mime.includes('svg') ? 'image' : mime.startsWith('audio/') ? 'audio' : mime.startsWith('video/') ? 'video' : null;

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

  useLayoutEffect(() => {
    const rect = ref.current!.getBoundingClientRect();
    const left = Math.max(8, Math.min(anchor.left + anchor.width / 2 - rect.width / 2, innerWidth - rect.width - 8));
    const below = anchor.bottom + 6;
    const top = below + rect.height > innerHeight - 8 ? Math.max(8, anchor.top - rect.height - 6) : below;
    setPosition({ left, top });
  }, [anchor, localUrl]);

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
      <div className="attachment-actions">
        <a className="button primary" href={url} target="_blank" rel="noopener">
          <ExternalLink size={18} /> Abrir
        </a>
        <a className="button" href={localUrl ?? `${url}?download`} download={name}>
          <Download size={18} /> Baixar
        </a>
        <button className="button danger" onClick={onDelete}>
          <Trash2 size={18} /> Excluir
        </button>
      </div>
    </div>
  );
}
