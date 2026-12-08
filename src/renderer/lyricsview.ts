import { lineAt, type LyricLine, type Lyrics } from './lyrics';

/** Gaps longer than this between lines get a drawn interlude. */
const INTERLUDE_SECONDS = 5;
const INTERLUDE_CELLS = 16;
/** After the listener scrolls by hand, leave the view alone for this long. */
const HANDS_OFF_MS = 3500;

type WordState = '' | 'now' | 'sung';

interface Item {
  el: HTMLElement;
  time: number;
  end: number;
  /** Null for an interlude. */
  line: LyricLine | null;
  words: HTMLElement[];
  states: WordState[];
}

/**
 * The full lyrics view: every line in a scrolling column, the current one lit
 * and filled in word by word as it is sung.
 */
export class LyricsView {
  private items: Item[] = [];
  private synced = false;
  private active = -2;
  private lastUserScroll = 0;

  constructor(
    private readonly root: HTMLElement,
    private readonly onSeek: (seconds: number) => void,
  ) {
    const touched = () => (this.lastUserScroll = performance.now());
    root.addEventListener('wheel', touched, { passive: true });
    root.addEventListener('pointerdown', touched);
  }

  /** @param emptyMessage shown when there are no lyrics at all */
  set(lyrics: Lyrics, emptyMessage: string): void {
    this.items = [];
    this.active = -2;
    this.synced = lyrics.kind === 'word' || lyrics.kind === 'line';
    this.root.dataset.kind = lyrics.kind;
    this.root.scrollTop = 0;

    const nodes: HTMLElement[] = [];
    if (lyrics.kind === 'none') {
      const message = document.createElement('p');
      message.className = 'ly-message';
      message.textContent = emptyMessage;
      nodes.push(message);
    }

    let previousEnd = 0;
    for (const line of lyrics.lines) {
      if (this.synced && !line.background && line.time - previousEnd > INTERLUDE_SECONDS) {
        const el = document.createElement('div');
        el.className = 'ly-interlude';
        this.items.push({ el, time: previousEnd, end: line.time, line: null, words: [], states: [] });
        nodes.push(el);
      }

      const el = document.createElement('div');
      el.className = 'ly-line';
      el.classList.toggle('right', line.right === true);
      el.classList.toggle('bg', line.background === true);
      const words: HTMLElement[] = [];
      if (this.synced) {
        for (const word of line.words) {
          const span = document.createElement('span');
          span.className = 'w';
          span.textContent = word.text;
          words.push(span);
        }
        el.append(...words);
        el.addEventListener('click', () => this.onSeek(line.time));
      } else {
        // Keep blank lines as stanza breaks.
        el.textContent = line.text || ' ';
      }
      this.items.push({ el, time: line.time, end: line.end, line, words, states: words.map(() => '') });
      nodes.push(el);
      if (!line.background) previousEnd = Math.max(previousEnd, line.end);
    }
    this.root.replaceChildren(...nodes);
  }

  /**
   * @param time playback position in seconds, with the lyric offset applied
   * @param kick 0..1 beat envelope, for the glow on the current line
   */
  update(time: number, kick: number): void {
    if (!this.synced) return;
    this.root.style.setProperty('--kick', kick.toFixed(2));

    const index = lineAt(this.items, time);
    if (index !== this.active) {
      this.items.forEach((item, n) => {
        item.el.classList.toggle('active', n === index);
        item.el.classList.toggle('past', n < index);
        // Lines fade with distance from the one being sung.
        const distance = Math.abs(n - index);
        item.el.style.opacity = n === index ? '' : String(Math.max(0.22, 0.62 - 0.1 * distance));
        // Lines that are no longer near the current one drop their word-by-word state.
        if (distance > 2) {
          item.states.forEach((state, k) => {
            if (!state) return;
            item.states[k] = '';
            item.words[k].className = 'w';
          });
        }
      });
      this.active = index;
      const el = this.items[Math.max(0, index)]?.el;
      if (el && performance.now() - this.lastUserScroll > HANDS_OFF_MS) {
        this.root.scrollTo({ top: el.offsetTop - this.root.clientHeight * 0.36, behavior: 'smooth' });
      }
    }

    // A second voice or background line can overlap the current one: keep its neighbours filled too.
    for (let n = Math.max(0, index - 2); n <= Math.min(this.items.length - 1, index + 1); n++) {
      const item = this.items[n];
      if (!item.line) {
        if (n === index) {
          const filled = Math.round(Math.min(1, (time - item.time) / (item.end - item.time)) * INTERLUDE_CELLS);
          const text = `[${'='.repeat(filled)}${filled < INTERLUDE_CELLS ? '>' : ''}${' '.repeat(Math.max(0, INTERLUDE_CELLS - filled - 1))}]`;
          if (item.el.textContent !== text) item.el.textContent = text;
        }
        continue;
      }
      item.line.words.forEach((word, k) => {
        const state: WordState = time >= word.end ? 'sung' : time >= word.time ? 'now' : '';
        const el = item.words[k];
        if (state !== item.states[k]) {
          item.states[k] = state;
          el.className = state ? `w ${state}` : 'w';
        }
        if (state === 'now') {
          // Fill one character at a time, like a terminal printing the word.
          const steps = Math.max(1, word.text.trimEnd().length);
          const sung = Math.ceil(((time - word.time) / Math.max(0.01, word.end - word.time)) * steps);
          el.style.setProperty('--sung', `${sung}ch`);
        }
      });
    }
  }
}
