/** Anything that opens over the player and takes the keyboard while it is open. */
export interface Panel {
  readonly isOpen: boolean;
  handleKey(event: KeyboardEvent): void;
  close(): void;
}

/**
 * The key a shortcut is matched against. Letters are matched in lower case, so caps lock or a held
 * shift does not switch every shortcut off, and on a keyboard layout without Latin letters the
 * physical key stands in for the letter printed on a QWERTY board.
 */
export function keyOf(event: KeyboardEvent): string {
  const { key, code } = event;
  if (key.length !== 1) return key;
  const lower = key.toLowerCase();
  if (lower >= 'a' && lower <= 'z') return lower;
  if (key.charCodeAt(0) > 127 && code.startsWith('Key') && code.length === 4) return code.slice(3).toLowerCase();
  return key;
}

export function node<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  return el;
}

/** The row of key hints along the bottom of a box. */
export function hints(pairs: readonly (readonly [string, string])[]): HTMLElement {
  const foot = node('div', 'box-foot dim');
  for (const [keys, action] of pairs) {
    const hint = node('span');
    hint.append(node('kbd', '', keys), ` ${action}`);
    foot.append(hint);
  }
  return foot;
}

/** Fills an overlay with a bordered box whose title is set into the border, and returns the box. */
export function makeBox(root: HTMLElement, title: string, className = ''): HTMLElement {
  const box = node('div', `box ${className}`.trim());
  box.append(node('div', 'box-title', title));
  root.replaceChildren(box);
  return box;
}
