import { useEffect, useRef, useState } from 'react';
import type { PdfDocument } from './pdf.ts';

const WIDTH = 128;

interface Props {
  pdf: PdfDocument;
  page: number;
  onSelect: (page: number) => void;
}

export function Thumbnails({ pdf, page, onSelect }: Props) {
  const list = useRef<HTMLDivElement>(null);
  const [ratio, setRatio] = useState(1.414);

  useEffect(() => {
    void pdf.getPage(1).then((p) => {
      const { width, height } = p.getViewport({ scale: 1 });
      setRatio(height / width);
    });
  }, [pdf]);

  useEffect(() => {
    list.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
  }, [page]);

  return (
    <div className="thumbs" ref={list} role="navigation" aria-label="Miniaturas das páginas">
      {Array.from({ length: pdf.numPages }, (_, i) => (
        <button key={i} aria-label={`Página ${i + 1}`} aria-current={page === i + 1 || undefined} onClick={() => onSelect(i + 1)}>
          <Thumbnail pdf={pdf} number={i + 1} ratio={ratio} />
          <span>{i + 1}</span>
        </button>
      ))}
    </div>
  );
}

/** Desenha só enquanto está perto da área visível e libera a memória ao sair dela. */
function Thumbnail({ pdf, number, ratio }: { pdf: PdfDocument; number: number; ratio: number }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current!;
    let cancel = () => {};

    const draw = () => {
      let stopped = false;
      let task: { cancel: () => void; promise: Promise<unknown> } | undefined;
      cancel = () => {
        stopped = true;
        task?.cancel();
        canvas.width = canvas.height = 0;
      };
      void (async () => {
        const page = await pdf.getPage(number);
        if (stopped) return;
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: (WIDTH / base.width) * Math.min(2, devicePixelRatio) });
        canvas.width = Math.round(viewport.width);
        canvas.height = Math.round(viewport.height);
        canvas.style.aspectRatio = `${base.width} / ${base.height}`;
        task = page.render({ canvas, viewport });
        await task.promise;
      })().catch(() => {
        // Cancelada ao sair da tela, ou página com defeito: fica em branco.
      });
    };

    const observer = new IntersectionObserver(
      ([entry]) => {
        cancel();
        if (entry!.isIntersecting) draw();
      },
      { root: canvas.closest('.thumbs'), rootMargin: '400px 0px' },
    );
    observer.observe(canvas);
    return () => {
      observer.disconnect();
      cancel();
    };
  }, [pdf, number]);

  return <canvas ref={ref} width={0} height={0} style={{ width: WIDTH, aspectRatio: `1 / ${ratio}` }} />;
}
