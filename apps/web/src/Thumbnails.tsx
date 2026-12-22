import { useEffect, useRef, useState } from 'react';
import { PageCanvas } from './PageCanvas.tsx';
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
          <PageCanvas pdf={pdf} number={i + 1} ratio={ratio} width={WIDTH} scroller=".thumbs" />
          <span>{i + 1}</span>
        </button>
      ))}
    </div>
  );
}
