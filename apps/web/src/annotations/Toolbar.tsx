import {
  BookOpen,
  CloudAlert,
  CloudCheck,
  CloudOff,
  CloudUpload,
  Eraser,
  Highlighter,
  MousePointer2,
  Paperclip,
  Pen,
  Redo2,
  Trash2,
  Type,
  Undo2,
} from 'lucide-react';
import { useSyncExternalStore, type ReactNode } from 'react';
import { FONTS, type Annotation, type FontName } from './model.ts';
import { ERASER_SIZES, HIGHLIGHTER_COLORS, PEN_COLORS, updateSettings, useSettings, type Tool } from './settings.ts';
import type { AnnotationStore } from './store.ts';
import type { SaveStatus } from './sync.ts';

const ICON = 20;
const TEXT_SIZES = [8, 10, 12, 14, 16, 18, 20, 24, 28, 32, 40, 48, 64];
const TOOLS: { tool: Tool; label: string; icon: ReactNode; key: string }[] = [
  { tool: 'read', label: 'Ler', icon: <BookOpen size={ICON} />, key: 'L' },
  { tool: 'pen', label: 'Caneta', icon: <Pen size={ICON} />, key: 'P' },
  { tool: 'highlighter', label: 'Marca-texto', icon: <Highlighter size={ICON} />, key: 'M' },
  { tool: 'eraser', label: 'Borracha', icon: <Eraser size={ICON} />, key: 'B' },
  { tool: 'text', label: 'Texto', icon: <Type size={ICON} />, key: 'T' },
  { tool: 'attach', label: 'Anexo', icon: <Paperclip size={ICON} />, key: 'A' },
  { tool: 'select', label: 'Selecionar', icon: <MousePointer2 size={ICON} />, key: 'S' },
];

export const TOOL_KEYS = Object.fromEntries(TOOLS.map((t) => [t.key.toLowerCase(), t.tool]));

interface Props {
  store: AnnotationStore;
  disabled: boolean;
  onTool: (tool: Tool) => void;
  onDelete: () => void;
  onRestyle: (change: { color?: string; font?: FontName; size?: number }) => void;
  onOpenAttachment: (id: string) => void;
}

export function AnnotationToolbar({ store, disabled, onTool, onDelete, onRestyle, onOpenAttachment }: Props) {
  const settings = useSettings();
  // Assina o estado para atualizar os botões de desfazer e a seleção.
  useSyncExternalStore(store.subscribe, () => store.canUndo);
  useSyncExternalStore(store.subscribe, () => store.canRedo);
  const selection = useSyncExternalStore(store.subscribe, () => store.selection);
  const selected = selection.map((id) => store.get(id)).filter((a): a is Annotation => !!a);
  const { tool } = settings;

  return (
    <div className="tools" role="toolbar" aria-label="Ferramentas de anotação">
      <div className="tools-row">
        {TOOLS.map((t) => (
          <button
            key={t.tool}
            className="tool-button"
            aria-pressed={tool === t.tool}
            title={`${t.label} (${t.key})`}
            disabled={disabled && t.tool !== 'read'}
            onClick={() => onTool(t.tool)}
          >
            {t.icon}
            <span>{t.label}</span>
          </button>
        ))}
        <span className="tools-gap" />
        <button className="icon-button" aria-label="Desfazer" title="Desfazer (Ctrl+Z)" disabled={!store.canUndo} onClick={() => store.undo()}>
          <Undo2 size={ICON} />
        </button>
        <button className="icon-button" aria-label="Refazer" title="Refazer (Ctrl+Y)" disabled={!store.canRedo} onClick={() => store.redo()}>
          <Redo2 size={ICON} />
        </button>
      </div>

      {(tool === 'pen' || tool === 'highlighter') && (
        <div className="tools-row options">
          <Swatches
            colors={tool === 'pen' ? PEN_COLORS : HIGHLIGHTER_COLORS}
            value={settings[tool].color}
            onChange={(color) => updateSettings({ [tool]: { ...settings[tool], color } })}
          />
          <label className="width-control">
            <span>Espessura</span>
            <input
              type="range"
              min={tool === 'pen' ? 0.5 : 4}
              max={tool === 'pen' ? 12 : 32}
              step={0.5}
              value={settings[tool].width}
              onChange={(e) => updateSettings({ [tool]: { ...settings[tool], width: Number(e.target.value) } })}
            />
            <output>{settings[tool].width.toLocaleString('pt-BR')} pt</output>
          </label>
          {settings.penDetected && <FingerToggle on={settings.fingerDraw} />}
        </div>
      )}

      {tool === 'eraser' && (
        <div className="tools-row options">
          <div className="segmented" role="radiogroup" aria-label="Modo da borracha">
            {(
              [
                ['stroke', 'Traço inteiro'],
                ['partial', 'Só a parte tocada'],
              ] as const
            ).map(([mode, label]) => (
              <button
                key={mode}
                role="radio"
                aria-checked={settings.eraser.mode === mode}
                onClick={() => updateSettings({ eraser: { ...settings.eraser, mode } })}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="segmented" role="radiogroup" aria-label="Tamanho da borracha">
            {ERASER_SIZES.map((size, i) => (
              <button
                key={size}
                role="radio"
                aria-checked={settings.eraser.size === size}
                aria-label={['Pequena', 'Média', 'Grande'][i]}
                onClick={() => updateSettings({ eraser: { ...settings.eraser, size } })}
              >
                <span className="dot" style={{ width: 6 + i * 5, height: 6 + i * 5 }} />
              </button>
            ))}
          </div>
          {settings.penDetected && <FingerToggle on={settings.fingerDraw} />}
        </div>
      )}

      {tool === 'text' && (
        <div className="tools-row options">
          <TextStyle
            font={settings.text.font}
            size={settings.text.size}
            onChange={(change) => updateSettings({ text: { ...settings.text, ...change } })}
          />
          <Swatches
            colors={PEN_COLORS}
            value={settings.text.color}
            onChange={(color) => updateSettings({ text: { ...settings.text, color } })}
          />
          <span className="hint">Toque na página para escrever.</span>
        </div>
      )}

      {tool === 'attach' && (
        <div className="tools-row options">
          <span className="hint">Toque no ponto da página onde o anexo deve ficar. No computador, também dá para arrastar arquivos para a página.</span>
        </div>
      )}

      {tool === 'select' && (
        <div className="tools-row options">
          {selected.length ? (
            <>
              <span className="hint">{selected.length === 1 ? '1 selecionada' : `${selected.length} selecionadas`}</span>
              {selected.length === 1 && selected[0]!.type === 'attachment' && (
                <button className="button compact" onClick={() => onOpenAttachment(selected[0]!.id)}>
                  <Paperclip size={18} /> Abrir anexo
                </button>
              )}
              {selected.every((a) => a.type === 'text') && (
                <TextStyle
                  font={selected[0]!.data.font as FontName}
                  size={(selected[0]!.data as { size: number }).size}
                  onChange={onRestyle}
                />
              )}
              {selected.some((a) => a.type !== 'attachment') && (
                <Swatches
                  colors={selected.every((a) => a.type === 'ink' && a.data.highlighter) ? HIGHLIGHTER_COLORS : PEN_COLORS}
                  value={(selected.find((a) => a.type !== 'attachment')!.data as { color: string }).color}
                  onChange={(color) => onRestyle({ color })}
                />
              )}
              <button className="button danger compact" onClick={onDelete}>
                <Trash2 size={18} /> Excluir
              </button>
            </>
          ) : (
            <span className="hint">Toque numa anotação ou arraste para selecionar várias. Toque duas vezes num texto para editar.</span>
          )}
        </div>
      )}
    </div>
  );
}

function Swatches({ colors, value, onChange }: { colors: string[]; value: string; onChange: (color: string) => void }) {
  const custom = !colors.includes(value);
  return (
    <div className="swatches" role="radiogroup" aria-label="Cor">
      {colors.map((color) => (
        <button
          key={color}
          role="radio"
          aria-checked={value === color}
          aria-label={`Cor ${color}`}
          className="swatch"
          style={{ background: color }}
          onClick={() => onChange(color)}
        />
      ))}
      <label className="swatch custom" aria-checked={custom} title="Outra cor" style={custom ? { background: value } : undefined}>
        <input type="color" aria-label="Outra cor" value={value} onChange={(e) => onChange(e.target.value)} />
      </label>
    </div>
  );
}

function TextStyle({
  font,
  size,
  onChange,
}: {
  font: FontName;
  size: number;
  onChange: (change: { font?: FontName; size?: number }) => void;
}) {
  const sizes = TEXT_SIZES.includes(size) ? TEXT_SIZES : [...TEXT_SIZES, size].sort((a, b) => a - b);
  return (
    <>
      <select aria-label="Fonte" value={font} onChange={(e) => onChange({ font: e.target.value as FontName })}>
        {Object.entries(FONTS).map(([value, f]) => (
          <option key={value} value={value}>
            {f.label}
          </option>
        ))}
      </select>
      <select aria-label="Tamanho do texto" value={size} onChange={(e) => onChange({ size: Number(e.target.value) })}>
        {sizes.map((s) => (
          <option key={s} value={s}>
            {s} pt
          </option>
        ))}
      </select>
    </>
  );
}

function FingerToggle({ on }: { on: boolean }) {
  return (
    <label className="toggle" title="Com a caneta detectada, o dedo só rola a página. Ligue para desenhar também com o dedo.">
      <input type="checkbox" checked={on} onChange={(e) => updateSettings({ fingerDraw: e.target.checked })} />
      Dedo desenha
    </label>
  );
}

export function SaveIndicator({ status }: { status: SaveStatus }) {
  const view = {
    saved: { icon: <CloudCheck size={18} />, text: 'Salvo' },
    saving: { icon: <CloudUpload size={18} />, text: 'Salvando…' },
    offline: {
      icon: <CloudOff size={18} />,
      text: status.pending ? `Offline · ${status.pending} ${status.pending === 1 ? 'pendente' : 'pendentes'}` : 'Offline',
    },
    error: { icon: <CloudAlert size={18} />, text: 'Erro ao salvar' },
  }[status.state];
  return (
    <span className={`save-status ${status.state}`} role="status" title={status.message ?? view.text}>
      {view.icon}
      <span>{view.text}</span>
    </span>
  );
}
