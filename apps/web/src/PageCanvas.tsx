import { useEffect, useRef } from 'react';
import type { PdfDocument } from './pdf.ts';

interface Props {
  pdf: PdfDocument;
  number: number;
  /** Altura ÷ largura, usada até a página ser desenhada. */
  ratio: number;
  /** Largura na tela, em pixels. */
  width: number;
  /** Seletor do elemento que rola. */
  scroller: string;
}

/** Desenha só enquanto está perto da área visível e libera a memória ao sair dela. */
export function PageCanvas({ pdf, number, ratio, width, scroller }: Props) {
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
        const viewport = page.getViewport({ scale: (width / base.width) * Math.min(2, devicePixelRatio) });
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
      { root: canvas.closest(scroller), rootMargin: '400px 0px' },
    );
    observer.observe(canvas);
    return () => {
      observer.disconnect();
      cancel();
    };
  }, [pdf, number, width, scroller]);

  return <canvas ref={ref} width={0} height={0} style={{ width, aspectRatio: `1 / ${ratio}` }} />;
}
