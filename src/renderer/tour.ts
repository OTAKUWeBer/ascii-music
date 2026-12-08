import { hints, keyOf, makeBox, node, type Panel } from './panel';

export interface TourAction {
  key: string;
  label: string;
  /** What the action is set to right now, shown after its label. */
  value?: () => string;
  run: () => void | Promise<void>;
}

export interface TourStep {
  title: string;
  /** Paragraphs; read again after every action so they can report what changed. */
  text: () => string[];
  /** Things found out, as name and finding. */
  facts?: () => [string, string][];
  /** Shortcuts, as key and what it does, set in two columns. */
  keys?: [string, string][];
  /** A closing line under everything else. */
  note?: string;
  actions?: TourAction[];
}

/** The setup guide: a few steps in one box, one key each. */
export class Tour implements Panel {
  private step = 0;
  private readonly title: HTMLElement;
  private readonly body: HTMLElement;

  constructor(
    private readonly root: HTMLElement,
    private readonly steps: TourStep[],
    /** Called when the guide is finished or skipped. */
    private readonly onDone: () => void,
  ) {
    const box = makeBox(root, 'setup', 'tour-box');
    this.title = box.querySelector('.box-title')!;
    this.body = node('div', 'box-body tour-body');
    box.append(
      this.body,
      hints([
        ['enter', 'next'],
        ['←', 'back'],
        ['esc', 'skip'],
      ]),
    );
  }

  get isOpen(): boolean {
    return !this.root.hidden;
  }

  open(): void {
    this.step = 0;
    this.root.hidden = false;
    this.refresh();
  }

  close(): void {
    if (!this.isOpen) return;
    this.root.hidden = true;
    this.onDone();
  }

  /** Redraws the current step. */
  refresh(): void {
    if (!this.isOpen) return;
    const step = this.steps[this.step];
    this.title.textContent = `setup ${this.step + 1}/${this.steps.length}`;
    const parts: HTMLElement[] = [node('h2', 'tour-title', step.title)];
    for (const paragraph of step.text()) parts.push(node('p', '', paragraph));
    for (const [name, finding] of step.facts?.() ?? []) {
      const row = node('div', 'tour-fact');
      row.append(node('span', 'label', name), node('span', finding === 'found' ? 'value' : 'dim', finding));
      parts.push(row);
    }
    if (step.keys) {
      const grid = node('dl', 'tour-keys');
      for (const [key, what] of step.keys) grid.append(node('dt', '', key), node('dd', '', what));
      parts.push(grid);
    }
    for (const action of step.actions ?? []) {
      const row = node('div', 'tour-action');
      row.append(node('kbd', '', action.key === ' ' ? 'space' : action.key), node('span', 'label', action.label));
      if (action.value) row.append(node('span', 'value', action.value()));
      row.addEventListener('click', () => this.run(action));
      parts.push(row);
    }
    if (step.note) parts.push(node('p', 'dim', step.note));
    this.body.replaceChildren(...parts);
  }

  private run(action: TourAction): void {
    void Promise.resolve(action.run())
      .catch(() => {})
      .then(() => this.refresh());
  }

  handleKey(event: KeyboardEvent): void {
    const action = this.steps[this.step].actions?.find((candidate) => candidate.key === keyOf(event));
    if (action) {
      this.run(action);
    } else if (event.key === 'Enter' || event.key === 'ArrowRight') {
      if (this.step + 1 < this.steps.length) {
        this.step++;
        this.refresh();
      } else {
        this.close();
      }
    } else if (event.key === 'ArrowLeft' || event.key === 'Backspace') {
      this.step = Math.max(0, this.step - 1);
      this.refresh();
    } else if (event.key === 'Escape') {
      this.close();
    }
    // The guide holds the keyboard until it is done.
    event.preventDefault();
  }
}
