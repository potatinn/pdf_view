import { X } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';

/* ---------- Diálogos: const resposta = await ask({...}) ---------- */

interface Field {
  name: string;
  label: string;
  type?: 'text' | 'password' | 'select';
  value?: string;
  options?: { value: string; label: string }[];
  minLength?: number;
  autoComplete?: string;
}

interface Question {
  title: string;
  message?: string;
  fields?: Field[];
  confirm: string;
  danger?: boolean;
}

interface OpenQuestion extends Question {
  resolve: (answer: Record<string, string> | null) => void;
}

interface Toast {
  id: number;
  text: string;
  error?: boolean;
  action?: { label: string; run: () => void };
}

let state: { questions: OpenQuestion[]; toasts: Toast[] } = { questions: [], toasts: [] };
const listeners = new Set<() => void>();
let nextId = 1;

function set(change: Partial<typeof state>) {
  state = { ...state, ...change };
  listeners.forEach((l) => l());
}

export function ask(question: Question): Promise<Record<string, string> | null> {
  return new Promise((resolve) => {
    set({ questions: [...state.questions, { ...question, resolve }] });
  });
}

export function toast(text: string, options: Omit<Toast, 'id' | 'text'> = {}): void {
  const id = nextId++;
  set({ toasts: [...state.toasts.slice(-2), { id, text, ...options }] });
  setTimeout(() => dismiss(id), options.action || options.error ? 8000 : 4000);
}

function dismiss(id: number) {
  set({ toasts: state.toasts.filter((t) => t.id !== id) });
}

export const toastError = (err: unknown) => toast(err instanceof Error ? err.message : String(err), { error: true });

export function Overlays() {
  const { questions, toasts } = useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => state,
  );
  const question = questions[0];
  return (
    <>
      {question && (
        <QuestionDialog
          key={question.title}
          question={question}
          onAnswer={(answer) => {
            set({ questions: state.questions.slice(1) });
            question.resolve(answer);
          }}
        />
      )}
      <div className="toasts" role="status">
        {toasts.map((t) => (
          <div key={t.id} className={t.error ? 'toast error' : 'toast'}>
            <span>{t.text}</span>
            {t.action && (
              <button
                onClick={() => {
                  t.action!.run();
                  dismiss(t.id);
                }}
              >
                {t.action.label}
              </button>
            )}
            <button aria-label="Fechar aviso" onClick={() => dismiss(t.id)}>
              <X size={16} />
            </button>
          </div>
        ))}
      </div>
    </>
  );
}

function QuestionDialog({
  question,
  onAnswer,
}: {
  question: Question;
  onAnswer: (answer: Record<string, string> | null) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    const input = dialog.querySelector('input');
    input?.focus();
    input?.select();
    return () => dialog.close();
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby="dialogo-titulo"
      onCancel={(e) => {
        e.preventDefault();
        onAnswer(null);
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onAnswer(Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>);
        }}
      >
        <h2 id="dialogo-titulo">{question.title}</h2>
        {question.message && <p>{question.message}</p>}
        {question.fields?.map((f) => (
          <label key={f.name} className="field">
            {f.label}
            {f.type === 'select' ? (
              <select name={f.name} defaultValue={f.value}>
                {f.options!.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            ) : (
              <input
                name={f.name}
                type={f.type ?? 'text'}
                defaultValue={f.value}
                minLength={f.minLength}
                maxLength={200}
                autoComplete={f.autoComplete ?? 'off'}
                required
              />
            )}
          </label>
        ))}
        <div className="actions">
          <button type="button" className="button" onClick={() => onAnswer(null)}>
            Cancelar
          </button>
          <button type="submit" className={question.danger ? 'button danger' : 'button primary'}>
            {question.confirm}
          </button>
        </div>
      </form>
    </dialog>
  );
}

/* ---------- Menu suspenso ---------- */

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  danger?: boolean;
  run: () => void;
}

export function Menu({ label, icon, items }: { label: string; icon: ReactNode; items: MenuItem[] }) {
  const [place, setPlace] = useState<{ top?: number; bottom?: number; right: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const open = place !== null;

  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector('button')?.focus();
    const close = () => setPlace(null);
    const onPointer = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!menu.current?.contains(target) && !button.current?.contains(target)) close();
    };
    document.addEventListener('pointerdown', onPointer);
    window.addEventListener('resize', close);
    document.addEventListener('scroll', close, true);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      window.removeEventListener('resize', close);
      document.removeEventListener('scroll', close, true);
    };
  }, [open]);

  const toggle = () => {
    if (open) return setPlace(null);
    const rect = button.current!.getBoundingClientRect();
    const right = document.documentElement.clientWidth - rect.right;
    const above = innerHeight - rect.bottom < items.length * 44 + 24;
    setPlace(above ? { bottom: innerHeight - rect.top + 4, right } : { top: rect.bottom + 4, right });
  };

  return (
    <>
      <button ref={button} className="icon-button" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
        {icon}
      </button>
      {open && (
        <div
          ref={menu}
          role="menu"
          className="menu"
          style={place}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setPlace(null);
              button.current?.focus();
            }
            const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
            if (step) {
              e.preventDefault();
              const all = [...menu.current!.querySelectorAll('button')];
              all[(all.indexOf(document.activeElement as HTMLButtonElement) + step + all.length) % all.length]!.focus();
            }
          }}
        >
          {items.map((item) => (
            <button
              key={item.label}
              role="menuitem"
              className={item.danger ? 'danger' : ''}
              onClick={() => {
                setPlace(null);
                button.current?.focus();
                item.run();
              }}
            >
              {item.icon}
              {item.label}
            </button>
          ))}
        </div>
      )}
    </>
  );
}
