import type { Annotation } from '../annotations/model.ts';
import { localFile } from '../annotations/uploads.ts';
import { fileUrl, type Doc } from '../api.ts';
import { ask, toast } from '../ui.tsx';

/** Liga a exportação ao site: escolhe o formato, busca os arquivos e baixa a cópia. */

let running = false;

async function bytesOf(url: string): Promise<Uint8Array | null> {
  try {
    const response = await fetch(url);
    return response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

function download(bytes: Uint8Array, name: string): void {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/pdf' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export async function exportDocument(doc: Doc, annotations: Annotation[]): Promise<void> {
  if (running) return;
  running = true;
  try {
    // A biblioteca de PDF só é carregada quando alguém exporta.
    const [{ exportPdf, isEncrypted, PasswordRequired }, original] = await Promise.all([
      import('./pdfExport.ts'),
      bytesOf(fileUrl(doc)),
    ]);
    if (!original) return toast('Não foi possível baixar o PDF original. Confira a conexão.', { error: true });
    const encrypted = await isEncrypted(original).catch(() => false);

    const choice = await ask({
      title: 'Exportar PDF',
      message:
        'É criada uma cópia com as anotações; o original na biblioteca não muda.' +
        (encrypted ? ' Atenção: este PDF é protegido, e a cópia sairá sem a senha e sem as restrições.' : ''),
      fields: [
        {
          name: 'mode',
          label: 'Formato',
          type: 'select',
          value: 'annotations',
          options: [
            { value: 'annotations', label: 'Anotações editáveis (padrão PDF)' },
            { value: 'flatten', label: 'Achatado (desenho fixo na página)' },
          ],
        },
      ],
      confirm: 'Exportar',
    });
    if (!choice) return;
    const flatten = choice.mode === 'flatten';

    const sources = {
      font: async (file: string) => {
        const bytes = await bytesOf(`/fonts/${file}`);
        if (!bytes) throw new Error(`Fonte ${file} indisponível.`);
        return bytes;
      },
      attachment: async (id: string) => {
        const local = await localFile(id);
        if (local) return new Uint8Array(await local.arrayBuffer());
        return bytesOf(`/api/attachments/${encodeURIComponent(id)}`);
      },
    };

    let password: string | undefined;
    for (;;) {
      try {
        toast('Preparando o PDF…');
        const result = await exportPdf(original, annotations, sources, { flatten, password });
        const base = doc.name.replace(/\.pdf$/i, '');
        download(result.bytes, `${base} (${flatten ? 'achatado' : 'anotado'}).pdf`);
        if (result.missing.length) {
          toast(`PDF exportado sem ${result.missing.length === 1 ? 'o anexo' : 'os anexos'}: ${result.missing.join(', ')} (não disponível agora).`, {
            error: true,
          });
        } else {
          toast('PDF exportado.');
        }
        return;
      } catch (e) {
        if (!(e instanceof PasswordRequired)) throw e;
        const answer = await ask({
          title: e.wrong ? 'Senha incorreta' : 'PDF protegido por senha',
          message: e.wrong
            ? 'Confira a senha e tente de novo.'
            : 'Digite a senha deste PDF para exportar. A cópia exportada sairá sem a senha.',
          fields: [{ name: 'password', label: 'Senha do PDF', type: 'password' }],
          confirm: 'Exportar',
        });
        if (!answer) return;
        password = answer.password!;
      }
    }
  } catch (e) {
    toast(`Não foi possível exportar: ${e instanceof Error ? e.message : String(e)}`, { error: true });
  } finally {
    running = false;
  }
}
