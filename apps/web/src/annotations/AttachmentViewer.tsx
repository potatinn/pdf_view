import { Download, ExternalLink, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { PageCanvas } from '../PageCanvas.tsx';
import { openPdf, PasswordResponses, type PdfDocument } from '../pdf.ts';
import { ask } from '../ui.tsx';
import type { AttachmentData } from './model.ts';
import { cellText, decodeText, imageType, parseCsv, previewKind } from './preview.ts';
import { localFile } from './uploads.ts';

/** Word, Excel e texto são lidos inteiros na memória. */
const MAX_PARSED = 30 * 1048576;
const MAX_TEXT = 1048576;
const MAX_ROWS = 1000;
const MAX_COLUMNS = 100;

interface BodyProps {
  data: AttachmentData;
  url: string;
  onError: (message: string) => void;
}

async function load(url: string): Promise<Blob> {
  const response = await fetch(url).catch(() => null);
  if (!response) throw new Error('Sem conexão com o servidor.');
  if (!response.ok) throw new Error('O anexo ainda não chegou ao servidor ou foi excluído.');
  return response.blob();
}

/** Mostra o anexo em tela cheia, sem sair do app. */
export default function AttachmentViewer({ data, onClose }: { data: AttachmentData; onClose: () => void }) {
  const { attachmentId, name, size, mime } = data;
  const ref = useRef<HTMLDialogElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState('');
  const kind = previewKind(name, mime);
  const local = url?.startsWith('blob:');
  const Body = kind && BODIES[kind];
  const parsed = kind === 'word' || kind === 'excel' || kind === 'csv' || kind === 'text';
  const problem = error || (parsed && size > MAX_PARSED ? 'Este arquivo é grande demais para ser mostrado aqui.' : '');

  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  // Enquanto o envio não termina, o arquivo vem do próprio aparelho.
  useEffect(() => {
    let created: string | null = null;
    let cancelled = false;
    const server = `/api/attachments/${attachmentId}`;
    localFile(attachmentId).then(
      (blob) => !cancelled && setUrl(blob ? (created = URL.createObjectURL(blob)) : server),
      () => !cancelled && setUrl(server),
    );
    return () => {
      cancelled = true;
      if (created) URL.revokeObjectURL(created);
    };
  }, [attachmentId]);

  return (
    <dialog
      ref={ref}
      className="viewer"
      aria-label={`Visualização de ${name}`}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <header>
        <h2>{name}</h2>
        {url && !local && kind === 'pdf' && (
          <a className="icon-button" href={url} target="_blank" rel="noopener" aria-label="Abrir em nova aba" title="Abrir em nova aba">
            <ExternalLink size={20} />
          </a>
        )}
        {url && (
          <a className="icon-button" href={local ? url : `${url}?download`} download={name} aria-label="Baixar" title="Baixar">
            <Download size={20} />
          </a>
        )}
        <button className="icon-button" onClick={onClose} aria-label="Fechar" title="Fechar (Esc)">
          <X size={20} />
        </button>
      </header>
      <div className="viewer-body">
        {problem ? (
          <div className="viewer-message" role="alert">
            <p>{problem}</p>
            <p>Use o botão Baixar para abrir o arquivo em outro programa.</p>
          </div>
        ) : (
          url && Body && <Body data={data} url={url} onError={setError} />
        )}
      </div>
    </dialog>
  );
}

const Loading = () => <p className="viewer-message">Abrindo…</p>;

/** Carrega e interpreta o arquivo; em caso de erro, mostra `failure` (ou a falha de rede). */
function useParsed<T>({ url, onError }: BodyProps, parse: (blob: Blob) => Promise<T>, failure: string): T | null {
  const [result, setResult] = useState<T | null>(null);
  useEffect(() => {
    let cancelled = false;
    load(url).then(
      (blob) =>
        parse(blob).then(
          (value) => !cancelled && setResult(value),
          (e) => {
            console.error(e);
            if (!cancelled) onError(failure);
          },
        ),
      (e: Error) => !cancelled && onError(e.message),
    );
    return () => {
      cancelled = true;
    };
    // `parse` e `failure` não mudam para um mesmo anexo.
  }, [url]);
  return result;
}

function ImageBody(props: BodyProps) {
  const { data, onError } = props;
  const [src, setSrc] = useState<string | null>(null);
  const [full, setFull] = useState(false);
  // O tipo vem da extensão: dentro de <img>, nem um SVG consegue executar código.
  const blob = useParsed(props, async (b) => new Blob([b], { type: imageType(data.name, data.mime) }), '');
  useEffect(() => {
    if (!blob) return;
    const created = URL.createObjectURL(blob);
    setSrc(created);
    return () => URL.revokeObjectURL(created);
  }, [blob]);
  if (!src) return <Loading />;
  return (
    <button className={full ? 'viewer-image full' : 'viewer-image'} onClick={() => setFull(!full)} title={full ? 'Ajustar à tela' : 'Tamanho real'}>
      <img src={src} alt={data.name} onError={() => onError('Não foi possível mostrar esta imagem.')} />
    </button>
  );
}

const MEDIA_ERROR = 'O navegador não conseguiu reproduzir este arquivo.';

function AudioBody({ url, onError }: BodyProps) {
  return <audio src={url} controls autoFocus onError={() => onError(MEDIA_ERROR)} />;
}

function VideoBody({ url, onError }: BodyProps) {
  return <video src={url} controls playsInline onError={() => onError(MEDIA_ERROR)} />;
}

function PdfBody({ url, onError }: BodyProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pdf, setPdf] = useState<PdfDocument | null>(null);
  const [ratio, setRatio] = useState(1.414);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const task = openPdf(url);
    task.onPassword = (update: (password: string | Error) => void, reason: number) => {
      void ask({
        title: reason === PasswordResponses.INCORRECT_PASSWORD ? 'Senha incorreta' : 'PDF protegido por senha',
        message: 'Digite a senha deste PDF. Ela não é guardada.',
        fields: [{ name: 'password', label: 'Senha do PDF', type: 'password' }],
        confirm: 'Abrir',
      }).then((answer) => {
        if (cancelled) return;
        if (answer) update(answer.password!);
        else onError('Este PDF é protegido por senha.');
      });
    };
    task.promise
      .then(async (loaded) => {
        const { width: w, height: h } = (await loaded.getPage(1)).getViewport({ scale: 1 });
        if (cancelled) return;
        setRatio(h / w);
        setPdf(loaded);
      })
      .catch((e) => {
        if (cancelled) return;
        console.error(e);
        onError('Não foi possível abrir este PDF.');
      });
    return () => {
      cancelled = true;
      void task.destroy();
    };
  }, [url]);

  useEffect(() => {
    const el = ref.current!;
    const observer = new ResizeObserver(() => setWidth(Math.min(1000, el.clientWidth - 24)));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="viewer-pdf" ref={ref}>
      {pdf && width > 0
        ? Array.from({ length: pdf.numPages }, (_, i) => (
            <PageCanvas key={i} pdf={pdf} number={i + 1} ratio={ratio} width={width} scroller=".viewer-body" />
          ))
        : <Loading />}
    </div>
  );
}

/** O documento vai para um quadro isolado, sem scripts nem acesso ao app. */
function WordBody(props: BodyProps) {
  const html = useParsed(
    props,
    async (blob) => {
      const { renderAsync } = await import('docx-preview');
      const body = document.createElement('div');
      const styles = document.createElement('div');
      await renderAsync(await blob.arrayBuffer(), body, styles, { useBase64URL: true, renderAltChunks: false });
      // No celular, reduz a página para caber na largura da tela.
      const pages = [...body.querySelectorAll<HTMLElement>('section')].map((s) => (parseFloat(s.style.width) || 0) * (96 / 72));
      const zoom = Math.min(1, innerWidth / (Math.max(1, ...pages) + 40));
      return (
        '<!doctype html><meta charset="utf-8"><base target="_blank">' +
        styles.innerHTML +
        `<style>body{margin:0;background:gray}.docx-wrapper{zoom:${zoom};padding:20px!important}</style>` +
        body.innerHTML
      );
    },
    'Não foi possível ler este documento do Word.',
  );
  if (html === null) return <Loading />;
  return <iframe title={props.data.name} sandbox="allow-popups allow-popups-to-escape-sandbox" srcDoc={html} />;
}

function ExcelBody(props: BodyProps) {
  const [current, setCurrent] = useState(0);
  const sheets = useParsed(
    props,
    async (blob) => {
      const { default: readSheets } = await import('read-excel-file/browser');
      return (await readSheets(blob)).map(({ sheet, data }) => ({ name: sheet, total: data.length, rows: data.slice(0, MAX_ROWS).map((r) => r.map(cellText)) }));
    },
    'Não foi possível ler esta planilha.',
  );
  if (!sheets) return <Loading />;
  const sheet = sheets[current];
  return (
    <div className="viewer-sheet">
      {sheets.length > 1 && (
        <nav aria-label="Planilhas">
          {sheets.map((s, i) => (
            <button key={i} aria-current={i === current || undefined} onClick={() => setCurrent(i)}>
              {s.name}
            </button>
          ))}
        </nav>
      )}
      <Table key={current} rows={sheet?.rows ?? []} more={!!sheet && sheet.total > MAX_ROWS} />
    </div>
  );
}

function CsvBody(props: BodyProps) {
  const rows = useParsed(
    props,
    async (blob) => parseCsv(decodeText(new Uint8Array(await blob.arrayBuffer())), MAX_ROWS + 1),
    'Não foi possível ler este arquivo.',
  );
  if (!rows) return <Loading />;
  return (
    <div className="viewer-sheet">
      <Table rows={rows.slice(0, MAX_ROWS)} more={rows.length > MAX_ROWS} />
    </div>
  );
}

function Table({ rows, more }: { rows: string[][]; more: boolean }) {
  const widest = rows.reduce((max, r) => Math.max(max, r.length), 0);
  const columns = Math.min(MAX_COLUMNS, widest);
  if (!columns) return <p className="viewer-message">Planilha vazia.</p>;
  return (
    <>
      {(more || widest > MAX_COLUMNS) && (
        <p className="viewer-note">
          Mostrando só o começo (até {MAX_ROWS} linhas e {MAX_COLUMNS} colunas). Baixe o arquivo para ver tudo.
        </p>
      )}
      <div className="viewer-table" tabIndex={0} role="region" aria-label="Tabela">
        <table>
          <tbody>
            {rows.map((row, i) => (
              <tr key={i}>
                <th scope="row">{i + 1}</th>
                {Array.from({ length: columns }, (_, c) => (
                  <td key={c}>{row[c]}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function TextBody(props: BodyProps) {
  const text = useParsed(
    props,
    async (blob) => decodeText(new Uint8Array(await blob.slice(0, MAX_TEXT).arrayBuffer())),
    'Não foi possível ler este arquivo.',
  );
  if (text === null) return <Loading />;
  return (
    <div className="viewer-text">
      {props.data.size > MAX_TEXT && <p className="viewer-note">Mostrando só o começo (1 MB). Baixe o arquivo para ver tudo.</p>}
      <pre tabIndex={0}>{text}</pre>
    </div>
  );
}

const BODIES = {
  image: ImageBody,
  audio: AudioBody,
  video: VideoBody,
  pdf: PdfBody,
  word: WordBody,
  excel: ExcelBody,
  csv: CsvBody,
  text: TextBody,
};
