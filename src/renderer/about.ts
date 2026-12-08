import type { Api, AppInfo, UpdateState } from '../shared/types';
import { hints, keyOf, makeBox, node, type Panel } from './panel';

/** The app's mark, a beamed pair of notes, in the characters the player draws covers with. */
const MARK = [
  '......................::..',
  '............::::+++#####..',
  '........:###############..',
  '........:########++++###..',
  '........:###::......:###..',
  '........:###:.......:###..',
  '........:###:.......:###..',
  '........:###:..:+++:+###..',
  '...::::::###:.##########..',
  '..##########:.########+...',
  '..########+....:+####+:...',
  '...+######:...............',
  '......::..................',
];
/** Amber to pink to ice, left to right: the same run of colour as the icon. */
const STOPS = [
  [255, 176, 60],
  [255, 92, 138],
  [110, 205, 255],
] as const;

function colourAt(t: number): string {
  const at = Math.max(0, Math.min(1, t)) * (STOPS.length - 1);
  const n = Math.min(STOPS.length - 2, Math.floor(at));
  const from = STOPS[n]!;
  const to = STOPS[n + 1]!;
  return `rgb(${from.map((v, i) => Math.round(v + (to[i]! - v) * (at - n))).join(',')})`;
}

/** What the update check has to say, in a few words. */
export function updateText(state: UpdateState): string {
  switch (state.phase) {
    case 'idle':
      return 'not checked yet';
    case 'checking':
      return 'checking…';
    case 'none':
      return 'up to date';
    case 'available':
      return `${state.version} is out`;
    case 'downloading':
      return `getting ${state.version} ${state.percent}%`;
    case 'ready':
      return `${state.version} is ready`;
    case 'unavailable':
      return 'not in this copy';
    case 'error':
      return 'could not check';
  }
}

interface Host {
  api: Api;
  update(): UpdateState;
  checkForUpdates(): void;
}

/** Who made the app, which version this is, and whether a newer one is out. */
export class About implements Panel {
  private readonly version: HTMLElement;
  private readonly built: HTMLElement;
  private readonly update: HTMLElement;
  private readonly note: HTMLElement;
  private info: AppInfo | null = null;

  constructor(
    private readonly root: HTMLElement,
    private readonly host: Host,
  ) {
    const box = makeBox(root, 'about', 'about-box');
    const body = node('div', 'about-body');

    const mark = node('pre', 'about-mark');
    mark.setAttribute('aria-hidden', 'true');
    for (const row of MARK) {
      for (const [n, char] of [...row].entries()) {
        const cell = node('span', '', char);
        if (char !== '.') cell.style.color = colourAt(n / (row.length - 1));
        mark.append(cell);
      }
      mark.append('\n');
    }

    const text = node('div', 'about-text');
    this.version = node('span', 'dim');
    const name = node('h2', 'about-name', 'ascii-music ');
    name.append(this.version);
    const made = node('p', 'about-made', 'made by vertixx with ');
    made.append(node('span', 'heart', '❤️'));
    this.built = node('p', 'dim');
    this.update = node('span', 'value');
    const updates = node('p', '', 'updates: ');
    updates.append(this.update);
    this.note = node('p', 'dim');
    text.append(
      name,
      node('p', '', 'A music player for people who like terminals. It draws the cover of what is playing in coloured characters that move with the sound.'),
      made,
      updates,
      this.note,
      node('p', 'dim', 'Reads tags with music-metadata. Online search and fetch use yt-dlp and ffmpeg; lyrics lookups use lrclib.net.'),
      this.built,
    );
    body.append(mark, text);
    box.append(
      body,
      hints([
        ['u', 'check for updates'],
        ['r', 'restart and install'],
        ['esc', 'close'],
      ]),
    );
    root.addEventListener('click', (event) => {
      if (event.target === root) this.close();
    });
  }

  get isOpen(): boolean {
    return !this.root.hidden;
  }

  open(): void {
    this.root.hidden = false;
    this.render();
    if (!this.info) {
      void this.host.api.appInfo().then((info) => {
        this.info = info;
        this.render();
      });
    }
  }

  close(): void {
    this.root.hidden = true;
  }

  render(): void {
    if (!this.isOpen) return;
    const state = this.host.update();
    this.version.textContent = this.info ? this.info.version : '';
    this.built.textContent = this.info ? `Electron ${this.info.electron}, Chromium ${this.info.chrome}, ${this.info.platform}` : '';
    this.update.textContent = updateText(state);
    this.note.textContent =
      state.note ||
      (state.phase === 'ready'
        ? 'It installs when you close the app, or press r to restart now.'
        : state.phase === 'available'
          ? 'Download it from the releases page; this system cannot install it for you.'
          : '');
    this.note.hidden = !this.note.textContent;
  }

  handleKey(event: KeyboardEvent): void {
    switch (keyOf(event)) {
      case 'u':
        this.host.checkForUpdates();
        break;
      case 'r':
        if (this.host.update().phase === 'ready') void this.host.api.installUpdate();
        break;
      default:
        this.close();
    }
    event.preventDefault();
  }
}
