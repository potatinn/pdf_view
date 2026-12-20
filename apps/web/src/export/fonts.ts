import type { FontName } from '../annotations/model.ts';

/**
 * Fontes Noto (licença OFL) usadas nas caixas de texto exportadas. O pacote
 * @fontsource divide cada fonte em partes por alfabeto; a exportação carrega só
 * as partes de que o texto precisa, na ordem abaixo.
 */
export const FONT_PACKAGES: Record<FontName, string> = {
  sans: 'noto-sans',
  serif: 'noto-serif',
  mono: 'noto-sans-mono',
};

export const FONT_SUBSETS = ['latin', 'latin-ext', 'vietnamese', 'greek', 'greek-ext', 'cyrillic', 'cyrillic-ext'];

export const fontFile = (font: FontName, subset: string) => `${FONT_PACKAGES[font]}-${subset}-400-normal.woff`;

/** Todos os arquivos que o site precisa servir em /fonts/. */
export function allFontFiles(): { pkg: string; file: string }[] {
  return (Object.keys(FONT_PACKAGES) as FontName[]).flatMap((font) =>
    FONT_SUBSETS.map((subset) => ({ pkg: `@fontsource/${FONT_PACKAGES[font]}`, file: fontFile(font, subset) })),
  );
}
