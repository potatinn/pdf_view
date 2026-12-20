import type { Annotation } from './model.ts';

export interface Change {
  before: Annotation | null;
  after: Annotation | null;
}

const HISTORY_LIMIT = 300;
const EMPTY: Annotation[] = [];

/**
 * Estado das anotações de um documento. Toda alteração passa por uma transação:
 * o gesto inteiro (um traço, uma passada de borracha, um arraste) vira um único
 * passo de desfazer e é salvo uma vez só, no fim.
 */
export class AnnotationStore {
  private items = new Map<string, Annotation>();
  private pages = new Map<number, Annotation[]>();
  private listeners = new Set<() => void>();
  private undoStack: Change[][] = [];
  private redoStack: Change[][] = [];
  private tx: Map<string, Annotation | null> | null = null;

  /** Recebe as mudanças confirmadas, para salvar. */
  onPersist: (changes: Change[]) => void = () => {};

  /** Estado da interface ligado às anotações. */
  selection: string[] = [];
  editing: string | null = null;
  /** Caixa de texto recém-criada, que só passa a existir quando recebe texto. */
  draft: Annotation | null = null;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private notify(): void {
    this.listeners.forEach((l) => l());
  }

  get(id: string): Annotation | undefined {
    return this.items.get(id);
  }

  all(): Annotation[] {
    return [...this.items.values()];
  }

  /** Lista estável: só muda de identidade quando a página muda. */
  byPage = (page: number): Annotation[] => {
    let list = this.pages.get(page);
    if (!list) {
      list = [...this.items.values()].filter((a) => a.page === page);
      this.pages.set(page, list.length ? list : EMPTY);
    }
    return list.length ? list : EMPTY;
  };

  private invalidate(...pages: (number | undefined)[]): void {
    for (const page of pages) if (page !== undefined) this.pages.delete(page);
  }

  /** Troca tudo sem passar pelo histórico (carga inicial e mudanças de outros aparelhos). */
  replaceAll(items: Annotation[]): void {
    const next = new Map(items.map((a) => [a.id, a]));
    for (const [id, old] of this.items) {
      const fresh = next.get(id);
      if (fresh && fresh.page === old.page && JSON.stringify(fresh.data) === JSON.stringify(old.data)) next.set(id, old);
    }
    this.items = next;
    this.pages.clear();
    this.selection = this.selection.filter((id) => next.has(id));
    this.notify();
  }

  /** Aplica uma mudança vinda do servidor, fora do histórico. */
  putRemote(annotation: Annotation): void {
    const old = this.items.get(annotation.id);
    this.items.set(annotation.id, annotation);
    this.invalidate(old?.page, annotation.page);
    this.notify();
  }

  get busy(): boolean {
    return this.tx !== null || this.editing !== null || this.draft !== null;
  }

  begin(): void {
    if (this.tx) this.commit();
    this.tx = new Map();
  }

  private track(id: string): void {
    if (this.tx && !this.tx.has(id)) this.tx.set(id, this.items.get(id) ?? null);
  }

  set(annotation: Annotation): void {
    const auto = !this.tx;
    if (auto) this.begin();
    this.track(annotation.id);
    const old = this.items.get(annotation.id);
    this.items.set(annotation.id, annotation);
    this.invalidate(old?.page, annotation.page);
    if (auto) this.commit();
    else this.notify();
  }

  remove(id: string): void {
    const old = this.items.get(id);
    if (!old) return;
    const auto = !this.tx;
    if (auto) this.begin();
    this.track(id);
    this.items.delete(id);
    this.invalidate(old.page);
    this.selection = this.selection.filter((s) => s !== id);
    if (auto) this.commit();
    else this.notify();
  }

  commit(): void {
    const tx = this.tx;
    this.tx = null;
    if (!tx) return;
    const changes: Change[] = [];
    for (const [id, before] of tx) {
      const after = this.items.get(id) ?? null;
      if (before !== after) changes.push({ before, after });
    }
    if (changes.length) {
      this.undoStack.push(changes);
      if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift();
      this.redoStack = [];
      this.onPersist(changes);
    }
    this.notify();
  }

  rollback(): void {
    const tx = this.tx;
    this.tx = null;
    if (!tx) return;
    for (const [id, before] of tx) {
      this.invalidate(this.items.get(id)?.page, before?.page);
      if (before) this.items.set(id, before);
      else this.items.delete(id);
    }
    this.notify();
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  undo(): void {
    this.travel(this.undoStack, this.redoStack, 'before');
  }

  redo(): void {
    this.travel(this.redoStack, this.undoStack, 'after');
  }

  private travel(from: Change[][], to: Change[][], side: 'before' | 'after'): void {
    if (this.tx) this.commit();
    const changes = from.pop();
    if (!changes) return;
    const applied: Change[] = [];
    for (const change of side === 'before' ? [...changes].reverse() : changes) {
      const target = change[side];
      const id = (change.before ?? change.after)!.id;
      const current = this.items.get(id) ?? null;
      this.invalidate(current?.page, target?.page);
      if (target) this.items.set(id, target);
      else this.items.delete(id);
      applied.push({ before: current, after: target });
    }
    to.push(changes);
    this.selection = this.selection.filter((id) => this.items.has(id));
    this.onPersist(applied);
    this.notify();
  }

  /** Atualiza seleção, edição e rascunho e avisa a interface. */
  setUi(change: Partial<Pick<AnnotationStore, 'selection' | 'editing' | 'draft'>>): void {
    Object.assign(this, change);
    this.notify();
  }
}
