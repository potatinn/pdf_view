import { Copy, Download, Smartphone, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from './api.ts';
import { ask, toast, toastError } from './ui.tsx';

/** Pareamento do app Android: cria e revoga os códigos dos aparelhos. */

interface Device {
  id: string;
  name: string;
  createdAt: number;
  lastUsedAt: number | null;
}

const date = (ms: number) => new Date(ms).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copiado.');
  } catch {
    toast('Não foi possível copiar. Selecione o texto e copie à mão.', { error: true });
  }
}

export function DevicesDialog({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [paired, setPaired] = useState<{ name: string; token: string } | null>(null);
  const [apk, setApk] = useState(false);

  const load = () => api<Device[]>('GET', '/api/devices').then(setDevices, toastError);

  useEffect(() => {
    ref.current!.showModal();
    void load();
    api<{ apk: boolean }>('GET', '/api/android').then((r) => setApk(r.apk), () => {});
  }, []);

  const pair = async () => {
    const answer = await ask({
      title: 'Parear aparelho',
      fields: [{ name: 'name', label: 'Nome do aparelho', value: 'Celular' }],
      confirm: 'Gerar código',
    });
    if (!answer) return;
    try {
      const created = await api<Device & { token: string }>('POST', '/api/devices', { name: answer.name });
      setPaired({ name: created.name, token: created.token });
      void load();
    } catch (e) {
      toastError(e);
    }
  };

  const revoke = async (device: Device) => {
    const answer = await ask({
      title: `Revogar “${device.name}”?`,
      message: 'O app nesse aparelho deixa de conseguir enviar PDFs até ser pareado de novo.',
      confirm: 'Revogar',
      danger: true,
    });
    if (!answer) return;
    try {
      await api('DELETE', `/api/devices/${device.id}`);
      toast(`“${device.name}” revogado.`);
      void load();
    } catch (e) {
      toastError(e);
    }
  };

  const server = location.origin;
  const link = paired && `leitorpdf://parear?servidor=${encodeURIComponent(server)}&token=${encodeURIComponent(paired.token)}`;

  return (
    <dialog
      ref={ref}
      className="devices"
      aria-labelledby="aparelhos-titulo"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="devices-body">
        <h2 id="aparelhos-titulo">App Android</h2>
        <p className="muted">
          O app Android abre os PDFs do celular aqui, guardando-os na pasta “Recebidos”. Cada aparelho recebe um código
          próprio, que só permite enviar PDFs e pode ser revogado.
        </p>
        {apk ? (
          <a className="button download-apk" href="/api/android/leitor-pdf.apk" download>
            <Download size={18} /> Baixar o app (APK)
          </a>
        ) : (
          <p className="muted">O APK ainda não foi gerado neste servidor. Veja “App Android” no README.</p>
        )}

        {paired && link && (
          <section className="pairing" aria-label="Código de pareamento">
            <p>
              <strong>Código de “{paired.name}”.</strong> Ele aparece só agora.
            </p>
            <p>No celular com o app instalado, abra este site e toque em:</p>
            <a className="button primary" href={link}>
              <Smartphone size={18} /> Parear este celular
            </a>
            <p>Ou digite no app:</p>
            <label className="field">
              Endereço do servidor
              <span className="copy-row">
                <input readOnly value={server} onFocus={(e) => e.target.select()} />
                <button type="button" className="icon-button" aria-label="Copiar endereço" onClick={() => copy(server)}>
                  <Copy size={18} />
                </button>
              </span>
            </label>
            <label className="field">
              Código do aparelho
              <span className="copy-row">
                <input readOnly value={paired.token} onFocus={(e) => e.target.select()} />
                <button type="button" className="icon-button" aria-label="Copiar código" onClick={() => copy(paired.token)}>
                  <Copy size={18} />
                </button>
              </span>
            </label>
            {location.protocol !== 'https:' && (
              <p className="muted">
                Dica: use o endereço HTTPS do Tailscale. Pelo endereço http o app funciona só dentro da rede local ou do
                Tailscale.
              </p>
            )}
          </section>
        )}

        {devices === null ? (
          <p>Carregando…</p>
        ) : devices.length === 0 ? (
          <p className="muted">Nenhum aparelho pareado.</p>
        ) : (
          <ul className="device-list">
            {devices.map((d) => (
              <li key={d.id}>
                <Smartphone size={20} aria-hidden />
                <span>
                  <strong>{d.name}</strong>
                  <small>
                    Pareado em {date(d.createdAt)} · {d.lastUsedAt ? `último envio em ${date(d.lastUsedAt)}` : 'nenhum envio'}
                  </small>
                </span>
                <button type="button" className="icon-button" aria-label={`Revogar ${d.name}`} title="Revogar" onClick={() => revoke(d)}>
                  <Trash2 size={18} />
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="actions">
          <button type="button" className="button" onClick={onClose}>
            Fechar
          </button>
          <button type="button" className="button primary" onClick={pair}>
            Parear novo aparelho
          </button>
        </div>
      </div>
    </dialog>
  );
}
