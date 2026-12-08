import type { Api, LibraryTrack } from '../shared/types';
import { drawStill, titleImage, type Theme } from './ascii';
import { hints, makeBox, node, type Panel } from './panel';

interface Host {
  api: Api;
  /** The music folder, or '' when none is set. */
  musicFolder(): string;
  chooseMusicFolder(): Promise<void>;
  theme(): Theme;
  /** Queues the tracks; with `play`, starts the first of them. */
  addTracks(paths: string[], play: boolean): void;
  toast(message: string): void;
}

interface Album {
  artist: string;
  title: string;
  tracks: LibraryTrack[];
  tile: HTMLElement | null;
  drawn: boolean;
}

/** Side of an album tile's cover on screen, in CSS pixels. */
const TILE = 96;

/** Albums in the music folder, grouped by artist, each cover a small ASCII picture. */
export class Library implements Panel {
  private albums: Album[] = [];
  private shown: Album[] = [];
  private selected = 0;
  private scanToken = 0;
  private readonly input: HTMLInputElement;
  private readonly grid: HTMLElement;
  private readonly status: HTMLElement;
  /** Covers are read one at a time, and only for tiles that have scrolled into view. */
  private readonly waiting: Album[] = [];
  private drawing = false;
  private readonly watcher: IntersectionObserver;

  constructor(
    private readonly root: HTMLElement,
    private readonly host: Host,
  ) {
    const box = makeBox(root, 'library', 'full');
    const row = node('label', 'search-row');
    this.input = node('input');
    this.input.type = 'text';
    this.input.spellcheck = false;
    this.input.placeholder = 'type to filter by artist or album';
    this.input.setAttribute('aria-label', 'Filter the library');
    row.append(node('span', 'prompt dim', '/'), this.input);
    this.grid = node('div', 'box-body lib-grid');
    this.status = node('div', 'box-status');
    box.append(
      row,
      this.grid,
      this.status,
      hints([
        ['←→↑↓', 'move'],
        ['enter', 'play album'],
        ['shift enter', 'add to queue'],
        ['esc', 'close'],
      ]),
    );
    this.input.addEventListener('input', () => this.render());
    root.addEventListener('click', (event) => {
      if (event.target === root) this.close();
      else this.input.focus();
    });
    this.watcher = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const album = this.shown.find((candidate) => candidate.tile === entry.target);
          if (album && !album.drawn && !this.waiting.includes(album)) this.waiting.push(album);
        }
        void this.drawCovers();
      },
      { root: this.grid, rootMargin: '120px' },
    );
  }

  get isOpen(): boolean {
    return !this.root.hidden;
  }

  open(): void {
    this.root.hidden = false;
    this.input.value = '';
    this.input.focus();
    void this.scan();
  }

  close(): void {
    this.root.hidden = true;
    this.input.blur();
    this.waiting.length = 0;
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.open();
  }

  private async scan(): Promise<void> {
    const token = ++this.scanToken;
    if (!this.host.musicFolder()) {
      this.albums = [];
      this.render();
      return;
    }
    if (!this.albums.length) this.message('Reading the music folder…');
    let tracks: LibraryTrack[] = [];
    try {
      tracks = await this.host.api.scanLibrary();
    } catch {
      // Shown as an empty library.
    }
    if (token !== this.scanToken) return;

    const byKey = new Map<string, Album>();
    for (const track of tracks) {
      const artist = track.albumArtist || track.artist || 'unknown artist';
      const title = track.album || 'singles';
      const key = `${artist.toLowerCase()}\n${title.toLowerCase()}`;
      let album = byKey.get(key);
      if (!album) byKey.set(key, (album = { artist, title, tracks: [], tile: null, drawn: false }));
      album.tracks.push(track);
    }
    this.albums = [...byKey.values()].sort((a, b) => a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title));
    // Tracks come in file order; tagged track numbers win where an album has them.
    for (const album of this.albums) {
      if (album.tracks.every((track) => track.no > 0)) album.tracks.sort((a, b) => a.no - b.no);
    }
    this.render();
  }

  private message(text: string): void {
    this.grid.replaceChildren(node('p', 'lib-message dim', text));
    this.status.textContent = '';
  }

  private render(): void {
    this.watcher.disconnect();
    this.waiting.length = 0;
    if (!this.host.musicFolder()) {
      this.shown = [];
      this.message('No music folder is set. Press enter to choose the folder your music is in.');
      return;
    }
    if (!this.albums.length) {
      this.shown = [];
      this.message('No audio files were found in the music folder.');
      return;
    }
    const filter = this.input.value.trim().toLowerCase();
    this.shown = filter ? this.albums.filter((album) => `${album.artist} ${album.title}`.toLowerCase().includes(filter)) : this.albums;
    if (!this.shown.length) {
      this.message('No artist or album matches that.');
      return;
    }
    this.selected = Math.max(0, Math.min(this.shown.length - 1, this.selected));

    const parts: HTMLElement[] = [];
    let artist = '';
    let shelf: HTMLElement | null = null;
    this.shown.forEach((album, n) => {
      if (album.artist !== artist || !shelf) {
        artist = album.artist;
        shelf = node('div', 'lib-shelf');
        parts.push(node('h2', 'section', artist), shelf);
      }
      if (!album.tile) {
        const tile = node('div', 'lib-tile');
        tile.append(node('canvas'), node('div', 'name', album.title), node('div', 'dim', `${album.tracks.length} track${album.tracks.length === 1 ? '' : 's'}`));
        album.tile = tile;
        album.drawn = false;
      }
      album.tile.classList.toggle('selected', n === this.selected);
      album.tile.onclick = (event) => {
        this.selected = n;
        this.play(!event.shiftKey);
      };
      shelf.append(album.tile);
      this.watcher.observe(album.tile);
    });
    this.grid.replaceChildren(...parts);
    const count = this.shown.reduce((total, album) => total + album.tracks.length, 0);
    this.status.textContent = `${this.shown.length} album${this.shown.length === 1 ? '' : 's'}, ${count} track${count === 1 ? '' : 's'}`;
  }

  private async drawCovers(): Promise<void> {
    if (this.drawing) return;
    this.drawing = true;
    for (let album = this.waiting.shift(); album; album = this.waiting.shift()) {
      const canvas = album.tile?.querySelector('canvas');
      if (!canvas || album.drawn) continue;
      album.drawn = true;
      let cover: ImageBitmap | null = null;
      try {
        const info = await this.host.api.readTrack(album.tracks[0].path);
        if (info.cover) cover = await createImageBitmap(new Blob([info.cover.bytes as Uint8Array<ArrayBuffer>], { type: info.cover.mime }));
      } catch {
        // Unreadable file or image: the title stands in.
      }
      const image = cover ?? titleImage(album.title);
      drawStill(canvas, image, image.width, image.height, this.host.theme(), TILE);
      cover?.close();
    }
    this.drawing = false;
  }

  private select(index: number): void {
    if (index < 0 || index >= this.shown.length) return;
    this.shown[this.selected]?.tile?.classList.remove('selected');
    this.selected = index;
    const tile = this.shown[index].tile;
    tile?.classList.add('selected');
    tile?.scrollIntoView({ block: 'nearest' });
  }

  /** The tile in the row above or below that sits closest to the selected one. */
  private vertical(dir: 1 | -1): number {
    const from = this.shown[this.selected]?.tile?.getBoundingClientRect();
    if (!from) return -1;
    let best = -1;
    let bestRow = Infinity;
    let bestAcross = Infinity;
    this.shown.forEach((album, n) => {
      const rect = album.tile?.getBoundingClientRect();
      if (!rect) return;
      const down = (rect.top - from.top) * dir;
      if (down < 4) return;
      const across = Math.abs(rect.left - from.left);
      if (down < bestRow - 4 || (Math.abs(down - bestRow) <= 4 && across < bestAcross)) {
        best = n;
        bestRow = down;
        bestAcross = across;
      }
    });
    return best;
  }

  private play(now: boolean): void {
    const album = this.shown[this.selected];
    if (!album) return;
    this.host.addTracks(
      album.tracks.map((track) => track.path),
      now,
    );
    if (now) this.close();
    else this.status.textContent = `Added "${album.title}" to the queue.`;
  }

  handleKey(event: KeyboardEvent): void {
    switch (event.key) {
      case 'Escape':
        this.close();
        break;
      case 'ArrowLeft':
      case 'ArrowRight':
        // With text in the filter the arrows belong to the caret.
        if (this.input.value) return;
        this.select(this.selected + (event.key === 'ArrowRight' ? 1 : -1));
        break;
      case 'ArrowUp':
        this.select(this.vertical(-1));
        break;
      case 'ArrowDown':
        this.select(this.vertical(1));
        break;
      case 'Enter':
        if (!this.host.musicFolder()) void this.host.chooseMusicFolder().then(() => (this.isOpen ? this.scan() : undefined));
        else this.play(!event.shiftKey);
        break;
      default:
        // Everything else is typing in the filter.
        return;
    }
    event.preventDefault();
  }
}
