import {
  ArrowLeft,
  CircleUser,
  Download,
  EllipsisVertical,
  FileText,
  Folder as FolderIcon,
  FolderInput,
  FolderPlus,
  KeyRound,
  Smartphone,
  LogOut,
  Pencil,
  RotateCcw,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { api, fileUrl, uploadPdf, type Doc, type Folder, type LibraryData, type User } from './api.ts';
import { DevicesDialog } from './Devices.tsx';
import { navigate } from './router.ts';
import { ask, Menu, toast, toastError, type MenuItem } from './ui.tsx';

const collator = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' });
const plain = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();
const dateFormat = new Intl.DateTimeFormat('pt-BR', { day: 'numeric', month: 'short', year: 'numeric' });

function formatSize(bytes: number): string {
  const mb = bytes / 1048576;
  if (mb < 0.1) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${mb.toLocaleString('pt-BR', { maximumFractionDigits: mb < 10 ? 1 : 0 })} MB`;
}

const ICON = 18;

interface UploadItem {
  id: number;
  name: string;
  progress: number;
}
let uploadId = 0;

type Sort = 'recent' | 'name';

interface Props {
  user: User;
  folderId: string | null;
  trash: boolean;
  onLogout: () => void;
}

export function LibraryView({ user, folderId, trash, onLogout }: Props) {
  const [data, setData] = useState<LibraryData | null>(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<Sort>(() => (localStorage.getItem('ordem') === 'name' ? 'name' : 'recent'));
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const [dragging, setDragging] = useState(false);
  const [devicesOpen, setDevicesOpen] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const reload = useCallback(async () => {
    try {
      setData(await api<LibraryData>('GET', '/api/library'));
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    document.title = 'Leitor PDF';
    void reload();
    // Outro aparelho pode ter mudado a biblioteca.
    const onVisible = () => document.visibilityState === 'visible' && void reload();
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [reload]);

  useEffect(() => setQuery(''), [folderId, trash]);

  const change = useCallback(
    async (method: string, url: string, body?: unknown) => {
      try {
        await api(method, url, body);
        return true;
      } catch (e) {
        toastError(e);
        return false;
      } finally {
        await reload();
      }
    },
    [reload],
  );

  const sendFiles = useCallback(
    async (files: File[]) => {
      const pdfs = files.filter((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
      if (pdfs.length < files.length) toast('Só arquivos PDF podem entrar na biblioteca.', { error: true });
      const items = pdfs.map((file) => ({ file, id: ++uploadId }));
      setUploads((u) => [...u, ...items.map(({ file, id }) => ({ id, name: file.name, progress: 0 }))]);
      for (const { file, id } of items) {
        try {
          const result = await uploadPdf(file, trash ? null : folderId, (progress) =>
            setUploads((u) => u.map((x) => (x.id === id ? { ...x, progress } : x))),
          );
          if (result.restored) toast(`“${result.document.name}” voltou da lixeira.`);
          else if (result.duplicate) {
            toast(`Este PDF já está na biblioteca como “${result.document.name}”.`, {
              action: { label: 'Abrir', run: () => navigate(`/doc/${result.document.id}`) },
            });
          }
        } catch (e) {
          toast(`${file.name}: ${(e as Error).message}`, { error: true });
        }
        setUploads((u) => u.filter((x) => x.id !== id));
        await reload();
      }
    },
    [folderId, trash, reload],
  );

  // Arrastar arquivos para qualquer ponto da janela.
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files');
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      setDragging(true);
    };
    const leave = (e: DragEvent) => {
      if (hasFiles(e) && --depth <= 0) setDragging(false);
    };
    const over = (e: DragEvent) => hasFiles(e) && e.preventDefault();
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      void sendFiles([...e.dataTransfer!.files]);
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragleave', leave);
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
    };
  }, [sendFiles]);

  const byId = useMemo(() => new Map(data?.folders.map((f) => [f.id, f])), [data]);
  const pathOf = useCallback(
    (id: string | null): Folder[] => {
      const path: Folder[] = [];
      for (let f = id ? byId.get(id) : undefined; f; f = f.parentId ? byId.get(f.parentId) : undefined) path.unshift(f);
      return path;
    },
    [byId],
  );

  const needle = plain(query.trim());
  const { folders, docs, trashCount } = useMemo(() => {
    if (!data) return { folders: [], docs: [], trashCount: 0 };
    const matches = (name: string) => plain(name).includes(needle);
    const visible = data.documents.filter((d) => {
      if (trash !== (d.deletedAt !== null)) return false;
      return needle ? matches(d.name) : trash || d.folderId === folderId;
    });
    visible.sort((a, b) => {
      if (trash) return b.deletedAt! - a.deletedAt!;
      if (sort === 'recent') return Math.max(b.readAt ?? 0, b.createdAt) - Math.max(a.readAt ?? 0, a.createdAt);
      return collator.compare(a.name, b.name);
    });
    return {
      folders: trash
        ? []
        : data.folders
            .filter((f) => (needle ? matches(f.name) : f.parentId === folderId))
            .sort((a, b) => collator.compare(a.name, b.name)),
      docs: visible,
      trashCount: data.documents.filter((d) => d.deletedAt !== null).length,
    };
  }, [data, needle, trash, folderId, sort]);

  async function pickFolder(title: string, current: string | null, exclude?: string) {
    const options = data!.folders
      .map((f) => ({ path: pathOf(f.id), id: f.id }))
      .filter(({ path }) => !path.some((f) => f.id === exclude))
      .map(({ path, id }) => ({ value: id, label: path.map((f) => f.name).join(' / ') }))
      .sort((a, b) => collator.compare(a.label, b.label));
    const answer = await ask({
      title,
      fields: [
        {
          name: 'folder',
          label: 'Pasta de destino',
          type: 'select',
          value: current ?? '',
          options: [{ value: '', label: 'Biblioteca (sem pasta)' }, ...options],
        },
      ],
      confirm: 'Mover',
    });
    return answer ? answer.folder || null : undefined;
  }

  async function newFolder() {
    const answer = await ask({ title: 'Nova pasta', fields: [{ name: 'name', label: 'Nome' }], confirm: 'Criar pasta' });
    if (answer) await change('POST', '/api/folders', { name: answer.name, parentId: folderId });
  }

  const folderMenu = (f: Folder): MenuItem[] => [
    {
      label: 'Renomear',
      icon: <Pencil size={ICON} />,
      run: async () => {
        const answer = await ask({
          title: 'Renomear pasta',
          fields: [{ name: 'name', label: 'Nome', value: f.name }],
          confirm: 'Renomear',
        });
        if (answer) await change('PATCH', `/api/folders/${f.id}`, { name: answer.name });
      },
    },
    {
      label: 'Mover',
      icon: <FolderInput size={ICON} />,
      run: async () => {
        const target = await pickFolder(`Mover “${f.name}”`, f.parentId, f.id);
        if (target !== undefined) await change('PATCH', `/api/folders/${f.id}`, { parentId: target });
      },
    },
    {
      label: 'Excluir pasta',
      icon: <Trash2 size={ICON} />,
      danger: true,
      run: async () => {
        const answer = await ask({
          title: `Excluir a pasta “${f.name}”?`,
          message: 'Ela e as subpastas serão excluídas. Os PDFs de dentro vão para a lixeira.',
          confirm: 'Excluir pasta',
          danger: true,
        });
        if (answer) await change('DELETE', `/api/folders/${f.id}`);
      },
    },
  ];

  const docMenu = (d: Doc): MenuItem[] => {
    const url = `/api/documents/${d.id}`;
    if (trash) {
      return [
        {
          label: 'Restaurar',
          icon: <RotateCcw size={ICON} />,
          run: async () => {
            if (await change('PATCH', url, { trashed: false })) toast(`“${d.name}” restaurado.`);
          },
        },
        {
          label: 'Excluir de vez',
          icon: <Trash2 size={ICON} />,
          danger: true,
          run: async () => {
            const answer = await ask({
              title: `Excluir “${d.name}” de vez?`,
              message: 'O arquivo será apagado do servidor. Não dá para desfazer.',
              confirm: 'Excluir de vez',
              danger: true,
            });
            if (answer) await change('DELETE', url);
          },
        },
      ];
    }
    return [
      {
        label: 'Renomear',
        icon: <Pencil size={ICON} />,
        run: async () => {
          const answer = await ask({
            title: 'Renomear PDF',
            fields: [{ name: 'name', label: 'Nome', value: d.name }],
            confirm: 'Renomear',
          });
          if (answer) await change('PATCH', url, { name: answer.name });
        },
      },
      {
        label: 'Mover',
        icon: <FolderInput size={ICON} />,
        run: async () => {
          const target = await pickFolder(`Mover “${d.name}”`, d.folderId);
          if (target !== undefined) await change('PATCH', url, { folderId: target });
        },
      },
      { label: 'Baixar original', icon: <Download size={ICON} />, run: () => location.assign(`${fileUrl(d)}?download`) },
      {
        label: 'Mover para a lixeira',
        icon: <Trash2 size={ICON} />,
        danger: true,
        run: async () => {
          if (await change('PATCH', url, { trashed: true })) {
            toast(`“${d.name}” foi para a lixeira.`, {
              action: { label: 'Desfazer', run: () => void change('PATCH', url, { trashed: false }) },
            });
          }
        },
      },
    ];
  };

  const accountMenu: MenuItem[] = [
    { label: 'App Android', icon: <Smartphone size={ICON} />, run: () => setDevicesOpen(true) },
    {
      label: 'Trocar senha',
      icon: <KeyRound size={ICON} />,
      run: async () => {
        const answer = await ask({
          title: 'Trocar senha',
          message: 'Os outros aparelhos precisarão entrar de novo.',
          fields: [
            { name: 'current', label: 'Senha atual', type: 'password', autoComplete: 'current-password' },
            { name: 'next', label: 'Nova senha', type: 'password', minLength: 8, autoComplete: 'new-password' },
          ],
          confirm: 'Trocar senha',
        });
        if (!answer) return;
        try {
          await api('POST', '/api/auth/password', answer);
          toast('Senha trocada.');
        } catch (e) {
          toastError(e);
        }
      },
    },
    {
      label: 'Sair',
      icon: <LogOut size={ICON} />,
      run: () => void api('POST', '/api/auth/logout').then(onLogout, toastError),
    },
  ];

  async function emptyTrash() {
    const answer = await ask({
      title: 'Esvaziar a lixeira?',
      message: `${trashCount} ${trashCount === 1 ? 'PDF será apagado' : 'PDFs serão apagados'} do servidor. Não dá para desfazer.`,
      confirm: 'Esvaziar lixeira',
      danger: true,
    });
    if (answer) await change('DELETE', '/api/trash');
  }

  const crumbs = pathOf(folderId);
  const empty = data && !folders.length && !docs.length;

  return (
    <div className="library">
      <header className="library-header">
        <Link to="/" className="brand">
          <img src="/icon.svg" alt="" width={32} height={32} />
          <span>Leitor PDF</span>
        </Link>
        <label className="search">
          <Search size={ICON} aria-hidden />
          <input
            type="search"
            placeholder={trash ? 'Buscar na lixeira' : 'Buscar pelo nome'}
            aria-label={trash ? 'Buscar na lixeira' : 'Buscar pelo nome'}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <Menu label={`Conta de ${user.username}`} icon={<CircleUser size={22} />} items={accountMenu} />
      </header>
      {devicesOpen && <DevicesDialog onClose={() => setDevicesOpen(false)} />}

      <main>
        <div className="library-bar">
          {trash || needle ? (
            <h1>{needle ? 'Resultados da busca' : 'Lixeira'}</h1>
          ) : (
            <nav aria-label="Pastas" className="crumbs">
              {crumbs.length ? <Link to="/">Biblioteca</Link> : <h1>Biblioteca</h1>}
              {crumbs.map((f, i) => (
                <span key={f.id}>
                  <span aria-hidden>/</span>
                  {i === crumbs.length - 1 ? <h1>{f.name}</h1> : <Link to={`/pasta/${f.id}`}>{f.name}</Link>}
                </span>
              ))}
            </nav>
          )}
          {trash ? (
            <div className="library-actions">
              <button className="button" onClick={() => navigate('/')}>
                <ArrowLeft size={ICON} /> Biblioteca
              </button>
              {trashCount > 0 && (
                <button className="button danger" onClick={emptyTrash}>
                  Esvaziar lixeira
                </button>
              )}
            </div>
          ) : (
            <div className="library-actions">
              <select
                aria-label="Ordenar por"
                value={sort}
                onChange={(e) => {
                  setSort(e.target.value as Sort);
                  localStorage.setItem('ordem', e.target.value);
                }}
              >
                <option value="recent">Recentes</option>
                <option value="name">Nome</option>
              </select>
              <button className="icon-button" onClick={newFolder} aria-label="Nova pasta" title="Nova pasta">
                <FolderPlus size={20} />
              </button>
              <button className="icon-button" onClick={() => navigate('/lixeira')} aria-label="Lixeira" title="Lixeira">
                <Trash2 size={20} />
              </button>
              <button className="button primary" onClick={() => fileInput.current!.click()}>
                <Upload size={ICON} /> Enviar PDF
              </button>
            </div>
          )}
        </div>

        {error && (
          <p className="notice" role="alert">
            {error}{' '}
            <button className="text-button" onClick={() => void reload()}>
              Tentar de novo
            </button>
          </p>
        )}
        {!data && !error && <p className="empty">Carregando…</p>}
        {data && folderId && !byId.has(folderId) && <p className="empty">Esta pasta não existe mais.</p>}

        {(folders.length > 0 || docs.length > 0) && (
          <ul className="items">
            {folders.map((f) => (
              <li key={f.id}>
                <Link to={`/pasta/${f.id}`} className="item">
                  <FolderIcon size={24} className="folder-icon" aria-hidden />
                  <span className="item-text">
                    <strong>{f.name}</strong>
                  </span>
                </Link>
                <Menu label={`Opções de ${f.name}`} icon={<EllipsisVertical size={20} />} items={folderMenu(f)} />
              </li>
            ))}
            {docs.map((d) => (
              <li key={d.id}>
                {trash ? (
                  <div className="item">
                    <DocText doc={d} detail={`Excluído em ${dateFormat.format(d.deletedAt!)}`} />
                  </div>
                ) : (
                  <Link to={`/doc/${d.id}`} className="item">
                    <DocText doc={d} detail={needle && d.folderId ? pathOf(d.folderId).map((f) => f.name).join(' / ') : ''} />
                  </Link>
                )}
                <Menu label={`Opções de ${d.name}`} icon={<EllipsisVertical size={20} />} items={docMenu(d)} />
              </li>
            ))}
          </ul>
        )}

        {empty && !(folderId && !byId.has(folderId)) && (
          <div className="empty">
            {needle ? (
              <p>Nada encontrado para “{query.trim()}”.</p>
            ) : trash ? (
              <p>A lixeira está vazia.</p>
            ) : (
              <p>Nenhum PDF aqui ainda. Arraste um arquivo para esta tela ou toque em Enviar PDF.</p>
            )}
          </div>
        )}
      </main>

      <input
        ref={fileInput}
        type="file"
        accept="application/pdf,.pdf"
        multiple
        hidden
        onChange={(e) => {
          void sendFiles([...e.target.files!]);
          e.target.value = '';
        }}
      />
      {dragging && <div className="drop">Solte para enviar</div>}
      {uploads.length > 0 && (
        <section className="uploads" aria-label="Envios em andamento">
          {uploads.map((u) => (
            <label key={u.id}>
              <span>{u.name}</span>
              <progress value={u.progress} max={1} />
            </label>
          ))}
        </section>
      )}
    </div>
  );
}

function DocText({ doc, detail }: { doc: Doc; detail: string }) {
  const progress = doc.page && doc.pageCount ? `Página ${doc.page} de ${doc.pageCount}` : 'Não lido';
  return (
    <>
      <FileText size={24} className="doc-icon" aria-hidden />
      <span className="item-text">
        <strong>{doc.name}</strong>
        <small>{[detail, progress, formatSize(doc.size)].filter(Boolean).join(' · ')}</small>
      </span>
    </>
  );
}

function Link({ to, className, children }: { to: string; className?: string; children: React.ReactNode }) {
  const onClick = (e: MouseEvent) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    navigate(to);
  };
  return (
    <a href={to} className={className} onClick={onClick}>
      {children}
    </a>
  );
}
