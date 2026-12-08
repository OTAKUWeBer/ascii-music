import type { Api, OnlineTrack } from '../shared/types';
import { hints, keyOf, makeBox, node, type Panel } from './panel';
import { loadPlaylists, savePlaylists, type QueueItem } from './settings';

interface Host {
  api: Api;
  /** The queue as it stands. */
  queue(): readonly QueueItem[];
  /** Replaces the queue and starts its first track. */
  replaceQueue(items: QueueItem[]): void;
  /** Adds to the end of the queue without interrupting. */
  appendQueue(items: QueueItem[]): void;
  toast(message: string): void;
  /** Fetches a track found online and resolves to the saved file. */
  fetch(track: OnlineTrack, folder: string): Promise<string>;
  /** What went wrong, in words fit to show. */
  errorText(error: unknown): string;
}

const copy = (items: readonly QueueItem[]): QueueItem[] => items.map((item) => ({ ...item }));
const tracks = (count: number) => `${count} track${count === 1 ? '' : 's'}`;

/** Saved queues: load one, save the current one under a name, bring in or write out .m3u files. */
export class Playlists implements Panel {
  private readonly playlists = loadPlaylists();
  private selected = 0;
  /** What the text row is asking for. */
  private asking: 'name' | 'link' = 'name';
  /** A Spotify list is being fetched. */
  private busy = false;
  /** The panel was closed while fetching: stop after the track in flight. */
  private cancelled = false;
  private readonly prompt: HTMLElement;
  private readonly list: HTMLElement;
  private readonly nameRow: HTMLElement;
  private readonly input: HTMLInputElement;
  private readonly status: HTMLElement;

  constructor(
    private readonly root: HTMLElement,
    private readonly host: Host,
  ) {
    const box = makeBox(root, 'playlists');
    this.nameRow = node('label', 'search-row');
    this.input = node('input');
    this.input.type = 'text';
    this.input.spellcheck = false;
    this.input.setAttribute('aria-label', 'Playlist name');
    this.prompt = node('span', 'prompt dim', 'save as');
    this.nameRow.append(this.prompt, this.input);
    this.nameRow.hidden = true;
    this.list = node('ol', 'box-body pick-list');
    this.status = node('div', 'box-status');
    box.append(
      this.nameRow,
      this.list,
      this.status,
      hints([
        ['enter', 'load'],
        ['shift enter', 'add to queue'],
        ['s', 'save queue'],
        ['i', 'import .m3u'],
        ['a', 'add Spotify link'],
        ['x', 'export'],
        ['del', 'delete'],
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

  /** Number of saved playlists. */
  get count(): number {
    return this.playlists.size;
  }

  open(): void {
    this.root.hidden = false;
    if (!this.busy) this.status.textContent = '';
    this.render();
  }

  close(): void {
    this.naming(false);
    if (this.busy) this.cancelled = true;
    this.root.hidden = true;
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.open();
  }

  private get names(): string[] {
    return [...this.playlists.keys()];
  }

  private render(): void {
    const names = this.names;
    this.selected = Math.max(0, Math.min(names.length - 1, this.selected));
    this.list.replaceChildren(
      ...names.map((name, n) => {
        const row = node('li', n === this.selected ? 'selected' : '');
        row.append(node('span', 'num', String(n + 1).padStart(2, '0')), node('span', 'name', name), node('span', 'time', tracks(this.playlists.get(name)!.length)));
        row.addEventListener('click', () => {
          this.selected = n;
          this.load(false);
        });
        return row;
      }),
    );
    if (!names.length) this.list.append(node('li', 'none', 'No playlists yet. Press s to save the current queue, or i to import an .m3u file.'));
    this.list.children[this.selected]?.scrollIntoView({ block: 'nearest' });
  }

  /** Shows a line about work going on elsewhere (an install, say) while this panel waits on it. */
  note(text: string): void {
    if (this.isOpen && this.busy && text) this.status.textContent = text;
  }

  private naming(on: boolean, asking: 'name' | 'link' = 'name'): void {
    this.nameRow.hidden = !on;
    if (on) {
      this.asking = asking;
      this.prompt.textContent = asking === 'name' ? 'save as' : 'link';
      this.input.maxLength = asking === 'name' ? 60 : 300;
      this.input.placeholder = asking === 'name' ? 'name for the current queue, then enter' : 'paste a public Spotify playlist or album link, then enter';
      this.input.value = '';
      this.input.focus();
    } else {
      this.input.blur();
    }
  }

  private store(name: string, items: readonly QueueItem[]): void {
    this.playlists.set(name, copy(items));
    savePlaylists(this.playlists);
    this.selected = this.names.indexOf(name);
    this.render();
  }

  private load(append: boolean): void {
    const name = this.names[this.selected];
    const items = name === undefined ? [] : this.playlists.get(name)!;
    if (!items.length) return;
    if (append) {
      this.host.appendQueue(copy(items));
      this.status.textContent = `Added ${tracks(items.length)} from "${name}" to the queue.`;
      return;
    }
    this.host.replaceQueue(copy(items));
    this.close();
    this.host.toast(`playlist ${name}`);
  }

  private saveQueue(): void {
    const name = this.input.value.trim();
    const queue = this.host.queue();
    if (!name) return;
    this.naming(false);
    this.store(name, queue);
    this.status.textContent = `Saved ${tracks(queue.length)} as "${name}".`;
  }

  /**
   * Fetches every track of a Spotify playlist or album into a folder of the list's name inside
   * the download folder, and saves them as a playlist of that name.
   */
  private async addLink(): Promise<void> {
    const link = this.input.value.trim();
    if (!link || this.busy) return;
    this.naming(false);
    this.busy = true;
    this.cancelled = false;
    this.status.textContent = 'Reading the list from Spotify…';
    try {
      const list = await this.host.api.listOnline(link);
      if (!list.tracks.length) {
        this.status.textContent = 'Spotify showed no tracks at that link. Private playlists cannot be read.';
        return;
      }
      // Adding the same list again reuses its folder, so nothing is fetched twice.
      const folder = list.name || 'spotify playlist';
      let name = folder;
      for (let n = 2; this.playlists.has(name); n++) name = `${folder} (${n})`;
      const items: QueueItem[] = [];
      let failed = 0;
      let last = '';
      for (const [n, track] of list.tracks.entries()) {
        // Closing the panel stops the run after the track in flight; what was fetched is kept.
        if (this.cancelled) break;
        this.status.textContent = `Getting ${n + 1} of ${list.tracks.length} for "${name}": ${track.title}`;
        try {
          const path = await this.host.fetch(track, folder);
          items.push({ path, title: track.title, artist: track.artist, duration: track.duration });
          this.store(name, items);
        } catch (error) {
          failed++;
          last = this.host.errorText(error);
        }
      }
      // The folder gets the list as an .m3u too, so other players can open it.
      const saved = items.length ? await this.host.api.savePlaylistFile(folder, items).catch(() => '') : '';
      const where = saved ? ` in the folder "${saved.split(/[\\/]/).pop()}"` : '';
      this.status.textContent = !items.length
        ? `None of the tracks could be fetched. ${last}`
        : `${this.cancelled ? 'Stopped. ' : ''}Saved "${name}" with ${tracks(items.length)}${where}.${failed ? ` ${failed} could not be fetched.` : ''}`;
    } catch (error) {
      this.status.textContent = this.host.errorText(error);
    } finally {
      this.busy = false;
    }
  }

  private async import(): Promise<void> {
    try {
      const found = await this.host.api.importM3u();
      if (!found) return;
      if (!found.entries.length) {
        this.status.textContent = 'None of the files in that playlist could be found.';
        return;
      }
      this.store(found.name, found.entries);
      this.status.textContent = `Imported "${found.name}" with ${tracks(found.entries.length)}.`;
    } catch {
      this.status.textContent = 'That playlist could not be read.';
    }
  }

  private async export(): Promise<void> {
    const name = this.names[this.selected];
    if (name === undefined) return;
    try {
      const saved = await this.host.api.exportM3u(name, this.playlists.get(name)!);
      if (saved) this.status.textContent = `Exported to ${saved.split(/[\\/]/).pop()}.`;
    } catch {
      this.status.textContent = 'The playlist could not be written there.';
    }
  }

  handleKey(event: KeyboardEvent): void {
    if (!this.nameRow.hidden) {
      // Typing a name or a link: only enter and escape mean something else.
      if (event.key === 'Enter') void (this.asking === 'name' ? this.saveQueue() : this.addLink());
      else if (event.key === 'Escape') this.naming(false);
      else return;
      event.preventDefault();
      return;
    }
    // While a list is being fetched, the only thing to do is stop it.
    if (this.busy && event.key !== 'Escape') {
      event.preventDefault();
      return;
    }
    const count = this.playlists.size;
    switch (keyOf(event)) {
      case 'ArrowUp':
      case 'ArrowDown':
        if (!count) break;
        this.selected = (this.selected + (event.key === 'ArrowDown' ? 1 : -1) + count) % count;
        this.render();
        break;
      case 'Enter':
        this.load(event.shiftKey);
        break;
      case 's':
        if (!this.host.queue().length) this.status.textContent = 'The queue is empty: there is nothing to save.';
        else this.naming(true);
        break;
      case 'a':
        this.naming(true, 'link');
        break;
      case 'i':
        void this.import();
        break;
      case 'x':
        void this.export();
        break;
      case 'Delete':
      case 'Backspace': {
        const name = this.names[this.selected];
        if (name === undefined) break;
        this.playlists.delete(name);
        savePlaylists(this.playlists);
        this.status.textContent = `Deleted "${name}".`;
        this.render();
        break;
      }
      case 'Escape':
      case 'u':
        this.close();
        break;
      default:
        return;
    }
    event.preventDefault();
  }
}
