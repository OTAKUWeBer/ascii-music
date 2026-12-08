import { keyOf } from './panel';

export interface MenuItem {
  label: string;
  /** Shortcut shown on the right; pressing it while the menu is open runs the item. */
  key?: string;
  /** Current value, for options. Options step with ←/→; items without one are plain actions. */
  value?: () => string;
  /** `dir` is -1 when stepping an option backwards with ←. */
  run: (dir: 1 | -1) => void;
  /** Close the menu before running (for actions that open something else). */
  close?: boolean;
  /** Show clickable - and + instead of a shortcut; the + and - keys step it too. */
  stepper?: boolean;
}

export interface MenuSection {
  title: string;
  items: MenuItem[];
}

interface Row {
  item: MenuItem;
  row: HTMLElement;
  value: HTMLElement;
}

/** Terminal-style option list: ↑/↓ to move, enter to run, ←/→ to change an option. */
export class Menu {
  private readonly rows: Row[] = [];
  private index = 0;

  constructor(
    private readonly root: HTMLElement,
    sections: MenuSection[],
    title = 'menu',
  ) {
    const box = document.createElement('div');
    box.className = 'box';
    const head = document.createElement('div');
    head.className = 'box-title';
    head.textContent = title;
    const body = document.createElement('div');
    body.className = 'box-body';
    box.append(head, body);

    for (const section of sections) {
      const title = document.createElement('div');
      title.className = 'section';
      title.textContent = section.title;
      body.append(title);
      for (const item of section.items) {
        const row = document.createElement('div');
        row.className = 'menu-row';
        const label = document.createElement('span');
        label.className = 'label';
        label.textContent = item.label;
        const value = document.createElement('span');
        value.className = 'value';
        const key = document.createElement('span');
        key.className = 'key';
        const n = this.rows.length;
        if (item.stepper) {
          for (const dir of [-1, 1] as const) {
            const button = document.createElement('span');
            button.className = 'step';
            button.textContent = dir < 0 ? '-' : '+';
            button.addEventListener('click', (event) => {
              event.stopPropagation();
              this.select(n);
              this.activate(dir);
            });
            key.append(button);
          }
        } else {
          key.textContent = item.key ?? '';
        }
        row.append(label, value, key);

        row.addEventListener('mouseenter', () => this.select(n));
        row.addEventListener('click', () => {
          this.select(n);
          // A stepper row is changed with its own - and + so a click can't only ever go up.
          if (!item.stepper) this.activate(1);
        });
        this.rows.push({ item, row, value });
        body.append(row);
      }
    }

    const foot = document.createElement('div');
    foot.className = 'box-foot dim';
    for (const [keys, action] of [
      ['↑↓', 'move'],
      ['enter', 'select'],
      ['←→', 'change'],
      ['esc', 'close'],
    ]) {
      const hint = document.createElement('span');
      const kbd = document.createElement('kbd');
      kbd.textContent = keys;
      hint.append(kbd, ` ${action}`);
      foot.append(hint);
    }
    box.append(foot);
    root.append(box);
    root.addEventListener('click', (event) => {
      if (event.target === root) this.close();
    });
  }

  get isOpen(): boolean {
    return !this.root.hidden;
  }

  open(): void {
    this.root.hidden = false;
    this.refresh();
  }

  close(): void {
    this.root.hidden = true;
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.open();
  }

  /** Re-reads every option's value. */
  refresh(): void {
    if (!this.isOpen) return;
    this.rows.forEach(({ item, row, value }, n) => {
      value.textContent = item.value?.() ?? '';
      value.classList.toggle('off', value.textContent === 'off');
      row.classList.toggle('selected', n === this.index);
    });
  }

  private select(index: number): void {
    this.index = (index + this.rows.length) % this.rows.length;
    this.refresh();
    this.rows[this.index].row.scrollIntoView({ block: 'nearest' });
  }

  private activate(dir: 1 | -1): void {
    const { item } = this.rows[this.index];
    if (item.close) this.close();
    item.run(dir);
    this.refresh();
  }

  /** Handles a key press while the menu is open. */
  handleKey(event: KeyboardEvent): void {
    const isOption = this.rows[this.index].item.value !== undefined;
    switch (event.key) {
      case 'ArrowUp':
        this.select(this.index - 1);
        break;
      case 'ArrowDown':
        this.select(this.index + 1);
        break;
      case 'Enter':
      case ' ':
        this.activate(1);
        break;
      case 'ArrowRight':
        if (isOption) this.activate(1);
        break;
      case 'ArrowLeft':
        if (isOption) this.activate(-1);
        break;
      case 'Escape':
      case 'Tab':
        this.close();
        break;
      case '+':
      case '=':
      case '-':
      case '_': {
        const stepper = this.rows[this.index].item.stepper ? this.index : this.rows.findIndex(({ item }) => item.stepper);
        if (stepper < 0) return;
        this.select(stepper);
        this.activate(event.key === '-' || event.key === '_' ? -1 : 1);
        break;
      }
      default: {
        const hit = this.rows.findIndex(({ item }) => item.key === keyOf(event));
        if (hit < 0) return;
        this.select(hit);
        this.activate(1);
      }
    }
    event.preventDefault();
  }
}
