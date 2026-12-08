import type { Api, Folders, OnlineTrack, Tools, TrackInfo, UpdateState } from '../shared/types';
import { About, updateText } from './about';
import { AsciiView, FONT_MAX, FONT_MIN, INTENSITIES, THEMES, VISUALS, titleImage, type Intensity, type Theme } from './ascii';
import { Equalizer, stepPreset } from './equalizer';
import { Library } from './library';
import { NO_LYRICS, lineAt, parseLyrics, parseTtml, type Lyrics } from './lyrics';
import { LyricsView } from './lyricsview';
import { Menu } from './menu';
import { keyOf, type Panel } from './panel';
import { Player } from './player';
import { Playlists } from './playlists';
import { Recorder } from './recorder';
import {
  CLIP_LENGTHS,
  CROSSFADES,
  LOOKS,
  RATES,
  REPEATS,
  defaultSettings,
  loadSession,
  loadSettings,
  saveSession,
  saveSettings,
  type QueueItem,
} from './settings';
import { Tour } from './tour';

declare global {
  interface Window {
    api: Api;
  }
}

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const api = window.api;
const settings = loadSettings();
const player = new Player();
const canvas = el<HTMLCanvasElement>('art');
const view = new AsciiView(canvas);

const titleTrack = el('title-track');
const clock = el('clock');
const toastEl = el('toast');
const empty = el('empty');
const hud = el('hud');
const trackEl = el('track');
const artistEl = el('artist');
const lyricPrevEl = el('lyric-prev');
const lyricEl = el('lyric');
const lettersEl = el('letters');
const queueEl = el('queue');
const queueHead = el('queue-head');
const queueSearch = el<HTMLInputElement>('queue-search');
const queueList = el('queue-list');
const helpEl = el('help');
const helpBody = el('help-body');
const playBtn = el('btn-play');
const progressEl = el('progress');
const progressDone = el('progress-done');
const progressRest = el('progress-rest');
const timeNow = el('time-now');
const timeTotal = el('time-total');
const volumeBar = el('volume-bar');
const volumeFilled = volumeBar.querySelector<HTMLElement>('.filled')!;
const volumeRest = volumeBar.querySelector<HTMLElement>('.rest')!;
const volumePct = el('volume-pct');
const backdrop = el('backdrop');
const backdropImg = el<HTMLImageElement>('backdrop-img');
const cineNow = el('cine-now');
const cineTotal = el('cine-total');
const cineBar = el('cine-bar');
const cineDone = el('cine-done');
const cineRest = el('cine-rest');
const cineTitle = el('cine-title');
const cineArtist = el('cine-artist');

const VOLUME_CELLS = 10;
const THEME_NAMES = Object.keys(THEMES) as Theme[];
const INTENSITY_NAMES = Object.keys(INTENSITIES) as Intensity[];
/** Queue thumbnails are tiny on purpose: shown at twice their size, they stay blocky like the art. */
const THUMB_PX = 18;
const QUEUE_DRAG_TYPE = 'application/x-ascii-music-row';

const queue: QueueItem[] = [];
let current = -1;
let currentItem: QueueItem | null = null;
let selected = 0;
let filter = '';
let lyrics: Lyrics = NO_LYRICS;
let loadToken = 0;
let bitmap: ImageBitmap | null = null;
let mini = false;
let ambient = false;
let cinema = false;
let lyricsOpen = false;
/** Cover thumbnails for the queue, as blob URLs keyed by file path. */
const thumbs = new Map<string, string>();
/** Shuffle bookkeeping: what has been played this round, and the path back. */
const played = new Set<QueueItem>();
const history: QueueItem[] = [];

// ---------- helpers ----------

function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

function clockTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

function step<T>(list: readonly T[], value: T, dir: 1 | -1 = 1): T {
  return list[(list.indexOf(value) + dir + list.length) % list.length];
}

let toastTimer = 0;
function toast(message: string): void {
  toastEl.textContent = message;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (toastEl.hidden = true), 1800);
}

/** Width of one character of the UI font, for sizing the text-drawn bars. */
const charWidth = (() => {
  const probe = document.createElement('span');
  probe.textContent = '0'.repeat(20);
  probe.style.cssText = 'position:absolute;visibility:hidden;white-space:pre';
  document.body.append(probe);
  const width = probe.getBoundingClientRect().width / 20;
  probe.remove();
  return width || 7;
})();

// ---------- settings ----------

/** Pushes the current settings into the view, player, window and buttons, then saves them. */
function applySettings(): void {
  view.setVisual(settings.visual);
  view.setTheme(settings.theme);
  view.setFontSize(settings.fontPx);
  view.setIntensity(settings.intensity);
  applyGlow();
  player.rate = settings.rate;
  player.setEq(settings.eqGains);
  document.body.dataset.theme = settings.theme;
  document.body.dataset.look = settings.look;
  // A recording needs the solid background: the glass look's backdrop is not part of the canvas.
  view.setTransparent(settings.look === 'hazy' && !recorder.active);
  document.body.classList.toggle('no-info', !settings.showInfo);
  // The main process answers with the window's real state, so the marker can't drift from it.
  void api.setAlwaysOnTop(settings.alwaysOnTop).then((onTop) => (el('pin').hidden = !onTop));

  el('btn-shuffle').classList.toggle('on', settings.shuffle);
  const repeatBtn = el('btn-repeat');
  repeatBtn.classList.toggle('on', settings.repeat !== 'off');
  setText(el('repeat-label'), settings.repeat === 'off' ? 'rep' : `rep ${settings.repeat === 'one' ? '1' : 'all'}`);

  saveSettings(settings);
  menu.refresh();
  settingsMenu.refresh();
  equalizer.render();
}

const onOff = (on: boolean) => (on ? 'on' : 'off');

function toggleShuffle(): void {
  settings.shuffle = !settings.shuffle;
  played.clear();
  history.length = 0;
  applySettings();
  toast(`shuffle ${onOff(settings.shuffle)}`);
}

function cycleRepeat(dir: 1 | -1 = 1): void {
  settings.repeat = step(REPEATS, settings.repeat, dir);
  applySettings();
  toast(`repeat ${settings.repeat}`);
}

function cycleVisual(dir: 1 | -1 = 1): void {
  settings.visual = step(VISUALS, settings.visual, dir);
  applySettings();
  toast(`visual ${settings.visual}`);
}

function cycleLook(dir: 1 | -1 = 1): void {
  settings.look = step(LOOKS, settings.look, dir);
  applySettings();
  toast(`window style ${settings.look}`);
}

function cycleTheme(dir: 1 | -1 = 1): void {
  settings.theme = step(THEME_NAMES, settings.theme, dir);
  applySettings();
  toast(`theme ${settings.theme}`);
}

function changeFont(delta: number): void {
  settings.fontPx = Math.max(FONT_MIN, Math.min(FONT_MAX, settings.fontPx + delta));
  applySettings();
  toast(`glyph size ${settings.fontPx}px`);
}

function toggleInfo(): void {
  settings.showInfo = !settings.showInfo;
  applySettings();
}

function togglePin(): void {
  settings.alwaysOnTop = !settings.alwaysOnTop;
  applySettings();
  toast(`always on top ${onOff(settings.alwaysOnTop)}`);
}

function toggleMini(): void {
  mini = !mini;
  document.body.classList.toggle('mini', mini);
  if (mini) {
    if (cinema) toggleCinema();
    toggleQueue(false);
    toggleLyrics(false);
    if (ambient) toggleAmbient();
    closePanels();
  }
  // Mini mode is always on top; re-read the window's state once it has switched.
  void api.setMini(mini).then(applySettings);
  if (mini) toast('mini mode, press i to exit');
}

/** The colour wash is on in ambient mode and behind the lyrics, otherwise it follows the setting. */
function applyGlow(): void {
  // The hazy look and cinema view have the blurred cover behind the art already.
  view.setGlow(cinema || settings.look === 'hazy' ? 0 : ambient ? 1 : lyricsOpen ? 0.8 : settings.glow ? 0.55 : 0);
}

function toggleGlow(): void {
  settings.glow = !settings.glow;
  applySettings();
  toast(`background glow ${onOff(settings.glow)}`);
}

function cycleIntensity(dir: 1 | -1 = 1): void {
  settings.intensity = step(INTENSITY_NAMES, settings.intensity, dir);
  applySettings();
  toast(`effects ${settings.intensity}`);
}

/** Ambient mode: nothing but the art, edge to edge, over a wash of its own colours. */
function toggleAmbient(): void {
  ambient = !ambient;
  document.body.classList.toggle('ambient', ambient);
  el('btn-ambient').classList.toggle('on', ambient);
  if (ambient) {
    if (cinema) toggleCinema();
    if (mini) toggleMini();
    toggleQueue(false);
    closePanels();
    toast('ambient mode, press b to exit');
  }
  applyGlow();
}

// In ambient mode and cinema view the bar stays out of the way until the pointer moves.
let peekTimer = 0;
window.addEventListener('pointermove', () => {
  if (!ambient && !cinema) return;
  document.body.classList.add('peek');
  clearTimeout(peekTimer);
  peekTimer = window.setTimeout(() => document.body.classList.remove('peek'), 2200);
});

// ---------- lyrics ----------

const lyricsEl = el('lyrics-view');
const lyricsView = new LyricsView(lyricsEl, (seconds) => player.seek(seconds - settings.lyricOffset));
const KIND_LABELS = { word: 'word-synced', line: 'line-synced', static: 'not synced', none: '' } as const;

function setLyrics(next: Lyrics): void {
  lyrics = next;
  const missing = settings.onlineLyrics
    ? 'No lyrics found for this track.'
    : 'No lyrics for this track. Put a .lrc or .ttml file with the same name next to it, or turn on "find online" in the menu.';
  lyricsView.set(next, currentItem ? missing : 'Nothing is playing.');
  setText(el('lyrics-kind'), KIND_LABELS[next.kind]);
}

/** Cinema view: the cover as a framed square on the left, large lyrics on the right, over the cover's colours. */
function toggleCinema(): void {
  cinema = !cinema;
  if (cinema) {
    if (mini) toggleMini();
    if (ambient) toggleAmbient();
    toggleQueue(false);
    closePanels();
  }
  document.body.classList.toggle('cinema', cinema);
  el('btn-cinema').classList.toggle('on', cinema);
  toggleLyrics(cinema);
  applyGlow();
  if (cinema) toast('cinema view, press k to exit');
}

function toggleLyrics(show = !lyricsOpen): void {
  // Cinema view always shows the lyrics.
  if (show === lyricsOpen || (cinema && !show)) return;
  lyricsOpen = show;
  lyricsEl.hidden = !show;
  document.body.classList.toggle('lyrics-open', show);
  el('btn-lyrics').classList.toggle('on', show);
  if (show) toggleQueue(false);
  applyGlow();
}

function changeOffset(dir: 1 | -1): void {
  settings.lyricOffset = Math.max(-10, Math.min(10, Math.round((settings.lyricOffset + dir * 0.1) * 10) / 10));
  applySettings();
}

function clearLyricsCache(): void {
  void api.clearLyricsCache().then(() => toast('online lyrics cache cleared'));
}

function toggleOnlineLyrics(): void {
  settings.onlineLyrics = !settings.onlineLyrics;
  applySettings();
  toast(`online lyrics ${onOff(settings.onlineLyrics)}`);
  if (settings.onlineLyrics && currentItem && lyrics.kind === 'none') lookUpLyrics(currentItem, loadToken);
}

// ---------- queue ----------

function matches(item: QueueItem): boolean {
  return !filter || `${item.title} ${item.artist} ${baseName(item.path)}`.toLowerCase().includes(filter);
}

function fillRow(row: HTMLLIElement, index: number): void {
  const item = queue[index];
  const mark = document.createElement('span');
  mark.className = 'num';
  mark.textContent = `${index === current ? '>' : ' '} ${String(index + 1).padStart(2, '0')}`;
  const thumb = thumbs.get(item.path);
  let art: HTMLElement;
  if (thumb) {
    const image = document.createElement('img');
    image.src = thumb;
    image.alt = '';
    image.draggable = false;
    art = image;
  } else {
    // No cover (yet): a block of glyphs holds the place.
    art = document.createElement('span');
    art.textContent = '%#\n#%';
  }
  art.className = 'thumb';
  const name = document.createElement('span');
  name.className = 'name';
  const title = document.createElement('span');
  title.textContent = item.title;
  const artist = document.createElement('span');
  artist.className = 'dim';
  artist.textContent = item.artist || ' ';
  name.append(title, artist);
  const length = document.createElement('span');
  length.className = 'dim';
  length.textContent = item.duration ? clockTime(item.duration) : '';
  row.replaceChildren(mark, art, name, length);
  row.classList.toggle('current', index === current);
  row.classList.toggle('selected', index === selected);
  row.hidden = !matches(item);
}

function renderRow(index: number): void {
  const row = queueList.children[index];
  if (row) fillRow(row as HTMLLIElement, index);
}

function renderQueue(): void {
  const shown = filter ? queue.filter(matches).length : queue.length;
  const count = filter ? `${shown} of ${queue.length}` : String(queue.length);
  setText(queueHead, `${count} track${queue.length === 1 ? '' : 's'}`);

  const rows = queue.map((_, index) => {
    const row = document.createElement('li');
    fillRow(row, index);
    row.draggable = true;
    row.addEventListener('click', () => void playIndex(index));
    row.addEventListener('dragstart', (event) => {
      event.dataTransfer?.setData(QUEUE_DRAG_TYPE, String(index));
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    });
    row.addEventListener('dragover', (event) => {
      if (!event.dataTransfer?.types.includes(QUEUE_DRAG_TYPE)) return;
      event.preventDefault();
      row.classList.add('drop-target');
    });
    row.addEventListener('dragleave', () => row.classList.remove('drop-target'));
    row.addEventListener('drop', (event) => {
      const from = Number(event.dataTransfer?.getData(QUEUE_DRAG_TYPE));
      if (!event.dataTransfer?.types.includes(QUEUE_DRAG_TYPE)) return;
      event.preventDefault();
      event.stopPropagation();
      // Dropping on a row puts the track just above it.
      moveItem(from, from < index ? index - 1 : index);
    });
    return row;
  });
  queueList.replaceChildren(...rows);
}

/** Moves the selection to the nearest visible row at or after `index`, searching in `dir`. */
function select(index: number, dir: 1 | -1 = 1): void {
  if (!queue.length) return;
  let target = Math.max(0, Math.min(queue.length - 1, index));
  while (queue[target] && !matches(queue[target])) target += dir;
  if (!queue[target]) return;
  const previous = selected;
  selected = target;
  renderRow(previous);
  renderRow(selected);
  queueList.children[selected]?.scrollIntoView({ block: 'nearest' });
}

function setFilter(text: string): void {
  filter = text.trim().toLowerCase();
  renderQueue();
  if (filter) select(0);
}

function moveItem(from: number, to: number): void {
  if (!Number.isInteger(from) || !queue[from] || to < 0 || to >= queue.length || from === to) return;
  const [item] = queue.splice(from, 1);
  queue.splice(to, 0, item);
  current = currentItem ? queue.indexOf(currentItem) : -1;
  selected = to;
  renderQueue();
  persist();
}

function removeAt(index: number): void {
  const item = queue[index];
  if (!item) return;
  const wasCurrent = item === currentItem;
  const wasPlaying = player.playing;
  queue.splice(index, 1);
  played.delete(item);
  selected = Math.min(index, queue.length - 1);
  if (!wasCurrent) {
    current = currentItem ? queue.indexOf(currentItem) : -1;
  } else if (queue.length) {
    current = -1;
    currentItem = null;
    void playIndex(selected, { autoplay: wasPlaying });
  } else {
    stop();
  }
  renderQueue();
  persist();
}

function clearQueue(): void {
  queue.length = 0;
  for (const url of thumbs.values()) URL.revokeObjectURL(url);
  thumbs.clear();
  stop();
  renderQueue();
  persist();
  toast('queue cleared');
}

/** Unloads the current track and returns to the empty screen. */
function stop(): void {
  loadToken++;
  player.unload();
  current = -1;
  currentItem = null;
  setLyrics(NO_LYRICS);
  played.clear();
  history.length = 0;
  showWordmark();
  hud.hidden = true;
  empty.hidden = false;
  setText(titleTrack, '');
}

/** The empty screen's art: the app's name, drawn by the same renderer as the covers. */
function showWordmark(): void {
  const wordmark = titleImage('ascii music');
  view.setImage(wordmark, wordmark.width, wordmark.height, true);
}

function applyTags(item: QueueItem, info: TrackInfo): void {
  item.title = info.title;
  item.artist = info.artist;
  item.duration = info.duration;
}

/** Reads tags for newly added tracks so the queue shows real titles and lengths. */
async function fillTags(items: QueueItem[]): Promise<void> {
  for (const item of items) {
    try {
      const info = await api.readTrack(item.path);
      applyTags(item, info);
      await makeThumb(info);
      renderRow(queue.indexOf(item));
    } catch {
      // Keep the filename.
    }
  }
}

/** @param play start the first new track when nothing is playing */
async function addPaths(paths: string[], play = true): Promise<void> {
  const known = new Set(queue.map((item) => item.path));
  const added: QueueItem[] = [];
  for (const path of paths) {
    if (known.has(path)) continue;
    known.add(path);
    added.push({ path, title: baseName(path).replace(/\.[^.]+$/, ''), artist: '', duration: 0 });
  }
  if (!added.length) return;
  const first = queue.length;
  queue.push(...added);
  renderQueue();
  persist();
  void fillTags(added).then(persist);
  if (paths.length > 1 || queue.length > added.length) toast(`added ${added.length} track${added.length === 1 ? '' : 's'}`);
  if (play && (current < 0 || player.audio.ended)) await playIndex(first);
}

// ---------- folders: where music is played from, where fetched tracks are saved ----------

let folders: Folders = { music: '', download: '' };
const folderName = (folder: string) => (folder ? baseName(folder) || folder : 'not set');

/** Sets the folder the player loads at startup, and loads it now. */
async function chooseMusicFolder(): Promise<void> {
  const next = await api.chooseFolder('music');
  if (!next) return;
  folders = next;
  menu.refresh();
  const found = await api.expandPaths([folders.music]);
  if (!found.length) toast(`no audio files in ${folderName(folders.music)}`);
  else await addPaths(found);
}

async function chooseDownloadFolder(): Promise<void> {
  const next = await api.chooseFolder('download');
  if (!next) return;
  folders = next;
  menu.refresh();
  toast(`fetched tracks go to ${folderName(folders.download)}`);
}

/** Swaps the whole queue for another list and starts its first track. */
function replaceQueue(items: QueueItem[]): void {
  queue.length = 0;
  stop();
  queue.push(...items);
  selected = 0;
  renderQueue();
  persist();
  void fillTags(items).then(persist);
  void playIndex(0);
}

/** Adds saved items to the end of the queue, skipping tracks that are already in it. */
function appendQueue(items: QueueItem[]): void {
  const known = new Set(queue.map((item) => item.path));
  const added = items.filter((item) => !known.has(item.path));
  if (!added.length) return;
  queue.push(...added);
  renderQueue();
  persist();
  void fillTags(added).then(persist);
}

/** Queues tracks from the library; with `play`, starts the first of them. */
async function addTracks(paths: string[], play: boolean): Promise<void> {
  await addPaths(paths, false);
  const index = queue.findIndex((item) => item.path === paths[0]);
  if (play && index >= 0) await playIndex(index);
}

function persist(): void {
  saveSession({ queue, current, position: player.time });
}
setInterval(() => {
  if (player.playing) persist();
}, 5000);
player.on('pause', persist);
window.addEventListener('beforeunload', persist);

// ---------- playback ----------

async function showArt(info: TrackInfo): Promise<void> {
  let next: ImageBitmap | null = null;
  if (info.cover) {
    try {
      const blob = new Blob([info.cover.bytes as Uint8Array<ArrayBuffer>], { type: info.cover.mime });
      next = await createImageBitmap(blob);
    } catch {
      // Corrupt or unsupported image: fall back to the title art.
    }
  }
  if (next) {
    view.setImage(next, next.width, next.height);
  } else {
    const fallback = titleImage(info.title);
    view.setImage(fallback, fallback.width, fallback.height, true);
  }
  bitmap?.close();
  bitmap = next;
}

/** Shrinks a track's cover to a queue thumbnail (centre-cropped square). */
async function makeThumb(info: TrackInfo): Promise<void> {
  if (!info.cover || thumbs.has(info.path)) return;
  try {
    const cover = await createImageBitmap(new Blob([info.cover.bytes as Uint8Array<ArrayBuffer>], { type: info.cover.mime }));
    const side = Math.min(cover.width, cover.height);
    const small = new OffscreenCanvas(THUMB_PX, THUMB_PX);
    const ctx = small.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(cover, (cover.width - side) / 2, (cover.height - side) / 2, side, side, 0, 0, THUMB_PX, THUMB_PX);
    cover.close();
    thumbs.set(info.path, URL.createObjectURL(await small.convertToBlob()));
  } catch {
    // Unreadable cover: the row keeps its placeholder.
  }
}

function lookUpLyrics(item: QueueItem, token: number): void {
  const { path, title, artist, duration } = item;
  api
    .fetchLyrics({ path, title, artist, album: '', duration })
    .then((lrc) => {
      if (token === loadToken && lrc) setLyrics(parseLyrics(lrc));
    })
    .catch(() => {});
}

interface PlayOptions {
  autoplay?: boolean;
  /** Start position in seconds. */
  position?: number;
  /** Stepping back through shuffle history: don't record this jump in it. */
  back?: boolean;
  /** Seconds to cross from the playing track into this one. Skips get a short one by default. */
  fade?: number;
}

const SKIP_FADE = 0.3;

async function playIndex(index: number, { autoplay = true, position = 0, back = false, fade }: PlayOptions = {}): Promise<void> {
  const item = queue[index];
  if (!item) return;
  const token = ++loadToken;
  if (currentItem && currentItem !== item && !back) history.push(currentItem);
  played.add(item);
  current = selected = index;
  currentItem = item;
  renderQueue();

  try {
    const [info, audio] = await Promise.all([api.readTrack(item.path), api.readAudio(item.path)]);
    if (token !== loadToken) return; // another track was chosen meanwhile
    applyTags(item, info);
    renderRow(queue.indexOf(item));
    void makeThumb(info).then(() => renderRow(queue.indexOf(item)));
    // A word-timed .ttml file wins over .lrc or embedded lyrics.
    const timed = parseTtml(info.ttml);
    setLyrics(timed.kind === 'none' ? parseLyrics(info.lrc) : timed);
    player.load(audio.bytes, audio.mime, autoplay ? (fade ?? SKIP_FADE) : 0);
    player.rate = settings.rate;
    if (position) player.audio.currentTime = position;
    await showArt(info);
    if (token !== loadToken) return;

    setText(trackEl, info.title);
    setText(artistEl, [info.artist, info.album].filter(Boolean).join(' — '));
    setText(titleTrack, info.title);
    empty.hidden = true;
    hud.hidden = false;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: info.title,
      artist: info.artist,
      album: info.album,
    });
    if (lyrics.kind === 'none' && settings.onlineLyrics) lookUpLyrics(item, token);
    persist();
    if (autoplay) await player.play();
  } catch (error) {
    if (token !== loadToken) return;
    console.error(error);
    setLyrics(NO_LYRICS);
    empty.hidden = true;
    hud.hidden = false;
    setText(trackEl, `! cannot play ${item.title}`);
    setText(artistEl, error instanceof Error ? error.message : String(error));
  }
}

/** Index of the track that follows the current one, or -1 at the end of the queue. */
function pickNext(): number {
  if (!queue.length) return -1;
  const wrap = settings.repeat === 'all';
  if (settings.shuffle) {
    let pool = queue.filter((item) => !played.has(item));
    if (!pool.length) {
      if (!wrap) return -1;
      played.clear();
      pool = queue.length > 1 ? queue.filter((item) => item !== currentItem) : queue;
    }
    return queue.indexOf(pool[Math.floor(Math.random() * pool.length)]);
  }
  if (current + 1 < queue.length) return current + 1;
  return wrap ? 0 : -1;
}

function next(): void {
  const index = pickNext();
  if (index >= 0) void playIndex(index);
}

function previous(): void {
  if (player.audio.currentTime > 3) {
    player.seek(0);
  } else if (settings.shuffle && history.length) {
    void playIndex(queue.indexOf(history.pop()!), { back: true });
  } else if (!settings.shuffle && current > 0) {
    void playIndex(current - 1);
  } else {
    player.seek(0);
  }
}

player.on('ended', () => {
  // A crossfade already has the next track on its way.
  if (crossfading) return;
  if (sleepMode === 'track') {
    setSleep('off');
    toast('sleep timer: stopped after the track');
  } else if (settings.repeat === 'one') {
    player.seek(0);
    void player.play();
  } else {
    next();
  }
});

// ---------- crossfade and sleep timer ----------

let crossfading = false;

/** Starts the next track early, under the end of this one, when crossfade is on. */
function crossfade(): void {
  const seconds = settings.crossfade;
  if (!seconds || crossfading || player.audio.paused || settings.repeat === 'one' || sleepMode === 'track') return;
  const left = player.duration - player.time;
  // Too short a track would be all fade.
  if (player.duration < seconds * 3 || left > seconds || left < 0.2) return;
  const index = pickNext();
  if (index < 0 || queue[index] === currentItem) return;
  crossfading = true;
  void playIndex(index, { fade: seconds }).finally(() => (crossfading = false));
}

const SLEEPS = ['off', 15, 30, 45, 60, 'track'] as const;
type Sleep = (typeof SLEEPS)[number];
const SLEEP_FADE_SECONDS = 10;
let sleepMode: Sleep = 'off';
/** When a timed sleep runs out, as a clock time in milliseconds. */
let sleepAt = 0;
const sleepEl = el('sleep');
const sleepLabel = () => (sleepMode === 'off' ? 'off' : sleepMode === 'track' ? 'end of track' : `${sleepMode} min`);

function setSleep(mode: Sleep): void {
  sleepMode = mode;
  sleepAt = typeof mode === 'number' ? Date.now() + mode * 60_000 : 0;
  menu.refresh();
  settingsMenu.refresh();
}

function cycleSleep(dir: 1 | -1 = 1): void {
  setSleep(step(SLEEPS, sleepMode, dir));
  toast(`sleep timer ${sleepLabel()}`);
}

function updateSleep(): void {
  let text = '';
  if (sleepMode === 'track') {
    text = 'sleep after track';
  } else if (sleepMode !== 'off') {
    const left = (sleepAt - Date.now()) / 1000;
    if (left <= 0) {
      setSleep('off');
      toast('sleep timer: fading out');
      void player.fadeOutAndPause(SLEEP_FADE_SECONDS);
    } else {
      text = `sleep ${clockTime(left)}`;
    }
  }
  setText(sleepEl, text);
  sleepEl.hidden = !text;
}

// On a timer, not the frame loop: frames stop while the window is covered or minimised, the music does not.
setInterval(() => {
  updateSleep();
  crossfade();
}, 250);

// Hardware media keys and the system media overlay go through the media session,
// which works while the window is unfocused.
const media = navigator.mediaSession;
media.setActionHandler('play', () => void player.play());
media.setActionHandler('pause', () => player.pause());
media.setActionHandler('stop', () => player.pause());
media.setActionHandler('nexttrack', next);
media.setActionHandler('previoustrack', previous);
media.setActionHandler('seekto', (details) => {
  if (details.seekTime !== undefined) player.seek(details.seekTime);
});

// ---------- export ----------

function exportPng(): void {
  if (!currentItem) return;
  const name = currentItem.title;
  canvas.toBlob((blob) => {
    if (!blob) return;
    void blob
      .arrayBuffer()
      .then((buffer) => api.saveFile(new Uint8Array(buffer), name, 'png'))
      .then((saved) => saved && toast(`saved ${baseName(saved)}`))
      .catch(() => toast('! could not save the image'));
  }, 'image/png');
}

const recorder = new Recorder(canvas, () => player.recordStream());

/** Records the moving art, with the music, for a few seconds, then asks where to save the clip. */
function toggleRecord(): void {
  if (recorder.active) {
    recorder.stop();
    return;
  }
  if (!currentItem) {
    toast('play a track to record its art');
    return;
  }
  const name = currentItem.title;
  let clip: Promise<Uint8Array>;
  try {
    clip = recorder.start(settings.clipSeconds);
  } catch {
    toast('! recording is not available here');
    return;
  }
  applySettings();
  toast(`recording ${settings.clipSeconds}s, press . to stop early`);
  void clip
    .then((bytes) => {
      applySettings();
      toast('choose where to save the clip');
      return api.saveFile(bytes, name, 'clip');
    })
    .then((saved) => saved && toast(`saved ${baseName(saved)}`))
    .catch((error) => toast(`! ${errorText(error) || 'could not save the clip'}`))
    .finally(applySettings);
}

function copyText(): void {
  if (!currentItem) return;
  const text = view.toText();
  void api.copyText(text).then(() => toast(`copied ${text.split('\n').length} lines of ascii`));
}

// ---------- panels: whatever is open over the player takes the keyboard ----------

const helpPanel: Panel = {
  get isOpen() {
    return !helpEl.hidden;
  },
  close: () => (helpEl.hidden = true),
  handleKey(event) {
    // The list can be taller than a small window: arrows scroll it, anything else closes it.
    const lines = { ArrowUp: -3, ArrowDown: 3, PageUp: -12, PageDown: 12 }[event.key];
    if (lines) helpBody.scrollBy(0, lines * 18);
    else helpEl.hidden = true;
    event.preventDefault();
  },
};

const onlinePanel: Panel = {
  get isOpen() {
    return !el('online').hidden;
  },
  close: () => toggleOnline(false),
  handleKey: (event) => onlineKey(event),
};

const equalizer = new Equalizer(el('eq'), settings, applySettings);

const playlists = new Playlists(el('playlists'), {
  api,
  queue: () => queue,
  replaceQueue,
  appendQueue,
  toast,
  fetch: (track, folder) => fetchTrack(track, folder),
  errorText: (error) => errorText(error),
});

const library = new Library(el('library'), {
  api,
  musicFolder: () => folders.music,
  chooseMusicFolder,
  theme: () => settings.theme,
  addTracks: (paths, play) => void addTracks(paths, play),
  toast,
});

function closePanels(): void {
  for (const panel of panels) if (panel.isOpen) panel.close();
}

/** Opens one panel in place of whatever else is open. */
function show(open: () => void): void {
  closePanels();
  open();
}

// ---------- setup guide ----------

let tools: Tools | null = null;
/** How an install of yt-dlp and ffmpeg is going, or why it failed; '' when there is nothing to say. */
let installNote = '';
const found = (ok: boolean) => (ok ? 'found' : installNote ? 'installing…' : 'not found');
const toolsReady = () => Boolean(tools?.ytDlp && tools.ffmpeg);

api.onToolsProgress((text) => {
  installNote = text;
  if (text) toast(text);
  if (text && onlinePanel.isOpen) setText(el('online-status'), text);
  playlists.note(text);
  tour.refresh();
});

/** Gets yt-dlp and ffmpeg for the app when this computer has none. Resolves to whether both are there. */
async function installTools(update = false): Promise<boolean> {
  try {
    tools = await api.installTools(update);
    installNote = '';
    toast(toolsReady() ? 'yt-dlp and ffmpeg are ready' : '! yt-dlp or ffmpeg is still missing');
  } catch (error) {
    installNote = errorText(error);
    toast(`! ${installNote}`);
  }
  tour.refresh();
  settingsMenu.refresh();
  return toolsReady();
}

/** Runs something that needs yt-dlp or ffmpeg; if one is missing, installs them and tries once more. */
async function withTools<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!/ was not found\./.test(errorText(error)) || !(await installTools())) throw error;
    return work();
  }
}

const fetchTrack = (track: OnlineTrack, folder = '') => withTools(() => api.downloadOnline(track, settings.fetchLyrics, folder));

// ---------- updates and the about box ----------

let update: UpdateState = { phase: 'idle', version: '', percent: 0, note: '' };

const about = new About(el('about'), { api, update: () => update, checkForUpdates: () => void checkForUpdates(true) });

api.onUpdateState((state) => {
  const before = update.phase;
  update = state;
  if (state.phase !== before) {
    if (state.phase === 'ready') toast(`update ${state.version} is ready: it installs when you close the app`);
    else if (state.phase === 'available') toast(`version ${state.version} is out`);
  }
  about.render();
  settingsMenu.refresh();
});

/** Asks whether a newer version is out. When the listener asked, says what came of it. */
async function checkForUpdates(asked: boolean): Promise<void> {
  if (asked) toast('checking for updates…');
  try {
    update = await api.checkForUpdates();
  } catch (error) {
    update = { phase: 'error', version: '', percent: 0, note: errorText(error) };
  }
  about.render();
  settingsMenu.refresh();
  if (!asked) return;
  if (update.phase === 'none') toast('this is the newest version');
  else if (update.phase === 'error' || update.phase === 'unavailable') toast(`! ${update.note}`);
}

function toggleAutoUpdate(): void {
  settings.autoUpdate = !settings.autoUpdate;
  applySettings();
  toast(`check for updates on launch ${onOff(settings.autoUpdate)}`);
}

const tour = new Tour(
  el('tour'),
  [
    {
      title: 'Welcome to ascii-music',
      text: () => [
        'It plays your music files and draws each cover as letters that move with the sound.',
        'Five short steps set it up. Everything here can be changed later under settings (press , at any time).',
      ],
    },
    {
      title: 'Where is your music?',
      text: () => [
        'Pick the folder you keep music in. It is loaded into the queue every time the app starts, and it is what the library (j) shows.',
        'You can skip this and open files or folders as you go.',
      ],
      actions: [{ key: 'c', label: 'choose the music folder', value: () => folderName(folders.music), run: chooseMusicFolder }],
    },
    {
      title: 'Where should fetched tracks go?',
      text: () => [
        'Online search (d) saves what it fetches as MP3 files in this folder, with a lyrics folder inside it.',
        'It needs two programs. If this computer has neither, the app downloads the official builds into its own folder (about 150 MB, once).',
        installNote,
      ].filter(Boolean),
      facts: () => [
        ['yt-dlp', tools ? found(tools.ytDlp) : 'looking…'],
        ['ffmpeg', tools ? found(tools.ffmpeg) : 'looking…'],
      ],
      actions: [
        { key: 'c', label: 'choose the download folder', value: () => folderName(folders.download), run: chooseDownloadFolder },
        { key: 'i', label: 'install what is missing now', value: () => (toolsReady() ? 'nothing missing' : ''), run: () => void (toolsReady() || installTools()) },
      ],
    },
    {
      title: 'How should it look?',
      text: () => ['Try the choices: the window behind this box changes as you press.'],
      actions: [
        { key: 'w', label: 'window style', value: () => settings.look, run: () => cycleLook() },
        { key: 't', label: 'colour theme', value: () => settings.theme, run: () => cycleTheme() },
        { key: 'v', label: 'visual mode', value: () => settings.visual, run: () => cycleVisual() },
      ],
    },
    {
      title: 'Look up missing lyrics online?',
      text: () => [
        'Lyrics are read from the track itself, or from a .lrc or .ttml file with the same name.',
        'When a track has none, the app can ask lrclib.net. That sends the track\'s title, artist, album and length to that service, and nothing else. It is off unless you turn it on.',
      ],
      actions: [{ key: ' ', label: 'find lyrics online', value: () => onOff(settings.onlineLyrics), run: toggleOnlineLyrics }],
    },
    {
      title: 'Ten keys worth knowing',
      text: () => [],
      keys: [
        ['space', 'play or pause'],
        ['n  p', 'next, previous'],
        ['o', 'open files'],
        ['d', 'search online'],
        ['l', 'queue'],
        ['j', 'library'],
        ['y', 'lyrics'],
        ['k', 'cinema view'],
        ['q', 'equalizer'],
        ['tab', 'menu'],
      ],
      note: 'Press ? for the full list. Enter closes this guide.',
    },
  ],
  () => {
    if (settings.setupDone) return;
    settings.setupDone = true;
    applySettings();
  },
);

function openTour(): void {
  show(() => tour.open());
  void api.checkTools().then((result) => {
    tools = result;
    tour.refresh();
    // First launch: get the programs online search needs, so it works without any setting up.
    if (!settings.setupDone && !toolsReady()) void installTools();
  });
}

// ---------- menus ----------

const openFiles = () => void api.openFiles().then(addPaths);
const openFolder = () => void api.openFolder().then(addPaths);

let resetArmed = 0;

/** Back to how the app first started. Asks twice, since it cannot be undone. */
function resetSettings(): void {
  clearTimeout(resetArmed);
  if (!resetArmed) {
    resetArmed = window.setTimeout(() => {
      resetArmed = 0;
      settingsMenu.refresh();
    }, 4000);
    return;
  }
  resetArmed = 0;
  Object.assign(settings, defaultSettings(), { setupDone: true });
  setSleep('off');
  applySettings();
  toast('settings reset');
}

const menu = new Menu(el('menu'), [
  {
    title: 'music',
    items: [
      { label: 'open files…', key: 'o', run: openFiles, close: true },
      { label: 'open folder…', key: 'f', run: openFolder, close: true },
      { label: 'search online…', key: 'd', run: () => toggleOnline(true), close: true },
      { label: 'library…', key: 'j', run: () => show(() => library.open()), close: true },
      { label: 'playlists…', key: 'u', value: () => (playlists.count ? String(playlists.count) : ''), run: () => show(() => playlists.open()), close: true },
      { label: 'show queue', key: 'l', run: () => toggleQueue(true), close: true },
      { label: 'clear queue', run: clearQueue },
    ],
  },
  {
    title: 'playback',
    items: [
      { label: 'shuffle', key: 's', value: () => onOff(settings.shuffle), run: toggleShuffle },
      { label: 'repeat', key: 'r', value: () => settings.repeat, run: cycleRepeat },
      { label: 'equalizer…', key: 'q', value: () => settings.eqPreset, run: () => show(() => equalizer.open()), close: true },
      { label: 'sleep timer', key: 'z', value: sleepLabel, run: cycleSleep },
    ],
  },
  {
    title: 'view',
    items: [
      { label: 'visual mode', key: 'v', value: () => settings.visual, run: cycleVisual },
      { label: 'colour theme', key: 't', value: () => settings.theme, run: cycleTheme },
      { label: 'lyrics view', key: 'y', run: () => toggleLyrics(), close: true },
      { label: 'cinema view', key: 'k', run: toggleCinema, close: true },
      { label: 'ambient mode', key: 'b', run: toggleAmbient, close: true },
      { label: 'mini mode', key: 'i', run: toggleMini, close: true },
    ],
  },
  {
    title: 'export',
    items: [
      { label: 'save art as png…', key: 'e', run: exportPng, close: true },
      { label: 'copy art as text', key: 'c', run: copyText, close: true },
      { label: 'record a clip', key: '.', value: () => `${settings.clipSeconds}s`, run: toggleRecord, close: true },
    ],
  },
  {
    title: 'app',
    items: [
      { label: 'settings…', key: ',', run: () => show(() => settingsMenu.open()), close: true },
      { label: 'setup guide…', run: openTour, close: true },
      { label: 'keyboard shortcuts', key: '?', run: () => show(() => (helpEl.hidden = false)), close: true },
      { label: 'about…', run: () => show(() => about.open()), close: true },
    ],
  },
]);

const settingsMenu = new Menu(
  el('settings'),
  [
    {
      title: 'appearance',
      items: [
        { label: 'window style', key: 'w', value: () => settings.look, run: cycleLook },
        { label: 'colour theme', key: 't', value: () => settings.theme, run: cycleTheme },
        { label: 'visual mode', key: 'v', value: () => settings.visual, run: cycleVisual },
        { label: 'effect strength', key: 'x', value: () => settings.intensity, run: cycleIntensity },
        { label: 'background glow', key: 'g', value: () => onOff(settings.glow), run: toggleGlow },
        { label: 'glyph size', value: () => `${settings.fontPx}px`, run: (dir) => changeFont(dir), stepper: true },
        { label: 'track info over the art', key: 'h', value: () => onOff(settings.showInfo), run: toggleInfo },
        { label: 'always on top', key: 'a', value: () => onOff(settings.alwaysOnTop), run: togglePin },
      ],
    },
    {
      title: 'playback',
      items: [
        {
          label: 'speed',
          value: () => `${settings.rate}x`,
          run: (dir) => {
            settings.rate = step(RATES, settings.rate as (typeof RATES)[number], dir);
            applySettings();
          },
        },
        { label: 'shuffle', key: 's', value: () => onOff(settings.shuffle), run: toggleShuffle },
        { label: 'repeat', key: 'r', value: () => settings.repeat, run: cycleRepeat },
        {
          label: 'crossfade',
          value: () => (settings.crossfade ? `${settings.crossfade}s` : 'off'),
          run: (dir) => {
            settings.crossfade = step(CROSSFADES, settings.crossfade as (typeof CROSSFADES)[number], dir);
            applySettings();
          },
        },
        { label: 'sleep timer', key: 'z', value: sleepLabel, run: cycleSleep },
        {
          label: 'equalizer preset',
          value: () => settings.eqPreset,
          run: (dir) => {
            stepPreset(settings, dir);
            applySettings();
          },
        },
        {
          label: 'resume last track on launch',
          value: () => onOff(settings.resumeOnLaunch),
          run: () => {
            settings.resumeOnLaunch = !settings.resumeOnLaunch;
            applySettings();
          },
        },
      ],
    },
    {
      title: 'lyrics',
      items: [
        {
          label: 'timing offset',
          value: () => `${settings.lyricOffset > 0 ? '+' : ''}${settings.lyricOffset.toFixed(1)}s`,
          run: changeOffset,
          stepper: true,
        },
        { label: 'find online (lrclib.net)', value: () => onOff(settings.onlineLyrics), run: toggleOnlineLyrics },
        {
          label: 'save lyrics with fetched tracks',
          value: () => onOff(settings.fetchLyrics),
          run: () => {
            settings.fetchLyrics = !settings.fetchLyrics;
            applySettings();
          },
        },
        { label: 'clear online lyrics cache', run: clearLyricsCache },
      ],
    },
    {
      title: 'folders',
      items: [
        { label: 'music folder…', value: () => folderName(folders.music), run: () => void chooseMusicFolder().then(() => settingsMenu.refresh()) },
        { label: 'download folder…', value: () => folderName(folders.download), run: () => void chooseDownloadFolder().then(() => settingsMenu.refresh()) },
      ],
    },
    {
      title: 'online search',
      items: [
        {
          label: 'yt-dlp and ffmpeg',
          value: () => (installNote ? 'working…' : !tools ? '' : toolsReady() ? 'ready, enter updates' : 'missing, enter installs'),
          run: () => void installTools(true),
        },
      ],
    },
    {
      title: 'updates',
      items: [
        { label: 'check on launch (github.com)', value: () => onOff(settings.autoUpdate), run: toggleAutoUpdate },
        {
          label: 'check now',
          value: () => updateText(update),
          run: () => (update.phase === 'ready' ? void api.installUpdate() : void checkForUpdates(true)),
        },
        { label: 'about…', run: () => show(() => about.open()), close: true },
      ],
    },
    {
      title: 'recording',
      items: [
        {
          label: 'clip length',
          value: () => `${settings.clipSeconds}s`,
          run: (dir) => {
            settings.clipSeconds = step(CLIP_LENGTHS, settings.clipSeconds as (typeof CLIP_LENGTHS)[number], dir);
            applySettings();
          },
        },
      ],
    },
    {
      title: 'reset',
      items: [
        { label: 'setup guide…', run: openTour, close: true },
        { label: 'reset all settings', value: () => (resetArmed ? 'enter again to confirm' : ''), run: resetSettings },
      ],
    },
  ],
  'settings',
);

const panels: Panel[] = [helpPanel, tour, about, onlinePanel, equalizer, playlists, library, settingsMenu, menu];


// ---------- per-frame UI ----------

function updateUi(): void {
  const time = player.time;
  const duration = player.duration;
  const loaded = current >= 0;

  setText(clock, recorder.active ? `rec ${clockTime(recorder.elapsed)}` : loaded ? `t ${time.toFixed(2).padStart(5, '0')}s` : '');
  clock.classList.toggle('rec', recorder.active);
  setText(playBtn, player.playing ? '> ' : '||');
  playBtn.classList.toggle('on', player.playing);
  setText(timeNow, clockTime(time));
  setText(timeTotal, ` / ${clockTime(duration)}`);

  const cells = Math.max(0, Math.floor(progressEl.clientWidth / charWidth));
  const done = duration ? Math.round(Math.min(1, time / duration) * cells) : 0;
  setText(progressDone, '━'.repeat(done));
  setText(progressRest, '─'.repeat(cells - done));

  if (cinema) {
    setText(cineNow, clockTime(time));
    setText(cineTotal, clockTime(duration));
    const cineCells = Math.max(0, Math.floor(cineBar.clientWidth / charWidth));
    const cineFilled = duration ? Math.round(Math.min(1, time / duration) * cineCells) : 0;
    setText(cineDone, '━'.repeat(cineFilled));
    setText(cineRest, '─'.repeat(cineCells - cineFilled));
    setText(cineTitle, trackEl.textContent ?? '');
    setText(cineArtist, artistEl.textContent ?? '');
  }
  if (cinema || settings.look === 'hazy') {
    // The backdrop is the queue thumbnail, blown up and blurred.
    const thumb = (currentItem && thumbs.get(currentItem.path)) || '';
    if (backdropImg.dataset.src !== thumb) {
      backdropImg.dataset.src = thumb;
      if (thumb) backdropImg.src = thumb;
      backdropImg.hidden = !thumb;
    }
    backdrop.style.setProperty('--kick', view.kick.toFixed(2));
  }

  const level = Math.round(player.volume * VOLUME_CELLS);
  setText(volumeFilled, '█'.repeat(player.muted ? 0 : level));
  setText(volumeRest, '░'.repeat(player.muted ? VOLUME_CELLS : VOLUME_CELLS - level));
  setText(volumePct, player.muted ? 'mute' : `${Math.round(player.volume * 100)}%`.padStart(4));

  if (!loaded) return;
  const lyricTime = time + settings.lyricOffset;
  const synced = lyrics.kind === 'word' || lyrics.kind === 'line';
  const line = synced ? lineAt(lyrics.lines, lyricTime) : -1;
  setText(lyricPrevEl, line > 0 ? lyrics.lines[line - 1].text : '');
  setText(lyricEl, line >= 0 ? lyrics.lines[line].text : '');
  if (lyricsOpen) lyricsView.update(lyricTime, view.kick);
  setText(lettersEl, `letters ${view.letters.toLocaleString('en-US')}`);
}

let lastFrame = performance.now();
function frame(now: number): void {
  const dt = Math.min(0.1, (now - lastFrame) / 1000);
  lastFrame = now;
  // Scheduled first so one bad frame cannot stop the loop.
  requestAnimationFrame(frame);
  if (recorder.active) view.redraw();
  view.render(player.levels(), dt);
  updateUi();
}

new ResizeObserver(() => view.resize()).observe(canvas);

// ---------- mouse ----------

/** Calls `onMove` with the pointer's x offset inside `target` on press and while dragging. */
function dragX(target: HTMLElement, onMove: (x: number) => void): void {
  const report = (event: PointerEvent) => onMove(event.clientX - target.getBoundingClientRect().left);
  target.addEventListener('pointerdown', (event) => {
    target.setPointerCapture(event.pointerId);
    report(event);
  });
  target.addEventListener('pointermove', (event) => {
    if (target.hasPointerCapture(event.pointerId)) report(event);
  });
}

dragX(progressEl, (x) => player.seek((x / progressEl.clientWidth) * player.duration));
dragX(cineBar, (x) => player.seek((x / cineBar.clientWidth) * player.duration));
dragX(volumeBar, (x) => {
  player.volume = x / volumeBar.clientWidth;
});

function toggleQueue(show = Boolean(queueEl.hidden)): void {
  queueEl.hidden = !show;
  el('btn-queue').classList.toggle('on', show);
  if (show) {
    toggleLyrics(false);
    select(current >= 0 ? current : 0);
  } else {
    queueSearch.blur();
    if (filter) {
      queueSearch.value = '';
      setFilter('');
    }
  }
}

const buttons: Record<string, () => void> = {
  'btn-prev': previous,
  'btn-play': () => player.toggle(),
  'btn-next': next,
  'btn-shuffle': toggleShuffle,
  'btn-repeat': () => cycleRepeat(),
  'btn-visual': () => cycleVisual(),
  'btn-theme': () => cycleTheme(),
  'btn-lyrics': () => toggleLyrics(),
  'btn-ambient': toggleAmbient,
  'btn-cinema': toggleCinema,
  'btn-queue': () => toggleQueue(),
  'btn-menu': () => (menu.isOpen ? menu.close() : show(() => menu.open())),
};
for (const [id, action] of Object.entries(buttons)) el(id).addEventListener('click', action);

canvas.addEventListener('dblclick', toggleMini);
helpEl.addEventListener('click', () => (helpEl.hidden = true));

// ---------- online search and fetch ----------

const onlineEl = el('online');
const onlineInput = el<HTMLInputElement>('online-input');
const onlineList = el('online-list');
const onlineStatus = el('online-status');
let onlineResults: OnlineTrack[] = [];
let onlineSelected = 0;
/** The query the list on screen answers; Enter searches again once the input differs from it. */
let onlineQuery = '';
let onlineBusy = false;
/** Tracks already fetched this session: track link to local file. */
const fetched = new Map<string, string>();

/** Electron prefixes errors that cross from the main process; show only what went wrong. */
const errorText = (error: unknown) =>
  String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

function renderOnline(): void {
  onlineList.replaceChildren(
    ...onlineResults.map((track, n) => {
      const row = document.createElement('li');
      row.classList.toggle('selected', n === onlineSelected);
      row.classList.toggle('saved', fetched.has(track.url));
      const num = document.createElement('span');
      num.className = 'num';
      num.textContent = String(n + 1).padStart(2, '0');
      const name = document.createElement('span');
      name.className = 'name';
      const artist = document.createElement('span');
      artist.textContent = [track.artist, track.album].filter(Boolean).map((text) => `  ${text}`).join('');
      name.append(track.title, artist);
      const time = document.createElement('span');
      time.className = 'time';
      time.textContent = fetched.has(track.url) ? 'saved' : clockTime(track.duration);
      row.append(num, name, time);
      row.addEventListener('click', () => {
        onlineSelected = n;
        renderOnline();
        void getOnline();
      });
      return row;
    }),
  );
  onlineList.children[onlineSelected]?.scrollIntoView({ block: 'nearest' });
}

function toggleOnline(show = Boolean(onlineEl.hidden)): void {
  if (show) closePanels();
  onlineEl.hidden = !show;
  if (show) {
    onlineInput.focus();
    onlineInput.select();
  } else {
    onlineInput.blur();
  }
}

async function searchOnline(): Promise<void> {
  const query = onlineInput.value.trim();
  if (!query || onlineBusy) return;
  onlineBusy = true;
  setText(onlineStatus, 'Searching…');
  try {
    onlineResults = await withTools(() => api.searchOnline(query));
    setText(
      onlineStatus,
      !onlineResults.length ? 'Nothing found. Try the title and the artist together.' : onlineResults.length > 1 && /^https:/.test(query) ? `${onlineResults.length} tracks. Shift+Enter gets them all.` : '',
    );
  } catch (error) {
    onlineResults = [];
    setText(onlineStatus, errorText(error));
  }
  onlineQuery = query;
  onlineSelected = 0;
  onlineBusy = false;
  renderOnline();
}

/** Fetches the selected match if it isn't on disk yet, then queues and plays it. */
async function getOnline(): Promise<void> {
  const track = onlineResults[onlineSelected];
  if (!track || onlineBusy) return;
  let file = fetched.get(track.url);
  if (!file) {
    onlineBusy = true;
    setText(onlineStatus, `Getting "${track.title}". This can take a minute…`);
    try {
      file = await fetchTrack(track);
    } catch (error) {
      setText(onlineStatus, errorText(error));
      onlineBusy = false;
      return;
    }
    fetched.set(track.url, file);
    onlineBusy = false;
    setText(onlineStatus, '');
    renderOnline();
  }
  await addPaths([file]);
  const index = queue.findIndex((item) => item.path === file);
  if (index >= 0 && index !== current) await playIndex(index);
  toggleOnline(false);
}

/** Fetches every track in the list, one after another, queueing each as it arrives. */
async function getAllOnline(): Promise<void> {
  if (!onlineResults.length || onlineBusy) return;
  onlineBusy = true;
  const tracks = onlineResults;
  let failed = 0;
  for (const [n, track] of tracks.entries()) {
    // Closing the panel stops the run after the track in flight.
    if (onlineEl.hidden) break;
    setText(onlineStatus, `Getting ${n + 1} of ${tracks.length}: ${track.title}`);
    try {
      const file = fetched.get(track.url) ?? (await fetchTrack(track));
      fetched.set(track.url, file);
      await addPaths([file]);
    } catch {
      failed++;
    }
    renderOnline();
  }
  onlineBusy = false;
  setText(onlineStatus, failed ? `Done. ${failed} of ${tracks.length} could not be fetched.` : `Done. ${tracks.length} tracks added to the queue.`);
}

function onlineKey(event: KeyboardEvent): void {
  switch (event.key) {
    case 'Escape':
      toggleOnline(false);
      break;
    case 'ArrowDown':
    case 'ArrowUp':
      if (!onlineResults.length) break;
      onlineSelected = (onlineSelected + (event.key === 'ArrowDown' ? 1 : -1) + onlineResults.length) % onlineResults.length;
      renderOnline();
      break;
    case 'Enter':
      if (onlineInput.value.trim() !== onlineQuery) void searchOnline();
      else if (event.shiftKey) void getAllOnline();
      else void getOnline();
      break;
    default:
      // Everything else is typing.
      return;
  }
  event.preventDefault();
}

onlineEl.addEventListener('click', (event) => {
  if (event.target === onlineEl) toggleOnline(false);
  else onlineInput.focus();
});
window.addEventListener(
  'wheel',
  (event) => {
    // Lists scroll; everywhere else the wheel is the volume.
    if ((event.target as Element).closest('.overlay, #queue, #lyrics-view')) return;
    player.volume = player.volume - Math.sign(event.deltaY) * 0.05;
  },
  { passive: true },
);

// ---------- drag and drop (files from the system) ----------

const isFileDrag = (event: DragEvent) => event.dataTransfer?.types.includes('Files') ?? false;

window.addEventListener('dragover', (event) => {
  if (!isFileDrag(event)) return;
  event.preventDefault();
  document.body.classList.add('dragover');
});
window.addEventListener('dragleave', () => document.body.classList.remove('dragover'));
window.addEventListener('drop', (event) => {
  if (!isFileDrag(event)) return;
  event.preventDefault();
  document.body.classList.remove('dragover');
  const paths = Array.from(event.dataTransfer?.files ?? [], (file) => api.pathForFile(file)).filter(Boolean);
  void api.expandPaths(paths).then(addPaths);
});

// ---------- keyboard ----------

queueSearch.addEventListener('input', () => setFilter(queueSearch.value));

/** Keys while typing in the queue search box. Returns true if the key was used. */
function searchKey(event: KeyboardEvent): boolean {
  switch (event.key) {
    case 'Escape':
      if (queueSearch.value) {
        queueSearch.value = '';
        setFilter('');
      }
      queueSearch.blur();
      return true;
    case 'Enter':
      if (queue[selected] && matches(queue[selected])) void playIndex(selected);
      queueSearch.blur();
      return true;
    case 'ArrowUp':
      select(selected - 1, -1);
      return true;
    case 'ArrowDown':
      select(selected + 1);
      return true;
    default:
      return false;
  }
}

window.addEventListener('keydown', (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey) return;

  // The settings panel closes with the key that opened it.
  if (event.key === ',' && settingsMenu.isOpen) {
    settingsMenu.close();
    event.preventDefault();
    return;
  }
  const open = panels.find((panel) => panel.isOpen);
  if (open) {
    open.handleKey(event);
    return;
  }
  if (document.activeElement === queueSearch) {
    if (searchKey(event)) event.preventDefault();
    return;
  }

  const queueOpen = !queueEl.hidden;
  switch (keyOf(event)) {
    case ' ':
      player.toggle();
      break;
    case 'ArrowLeft':
      player.seek(player.time - 5);
      break;
    case 'ArrowRight':
      player.seek(player.time + 5);
      break;
    case 'ArrowUp':
      if (queueOpen && event.shiftKey) moveItem(selected, selected - 1);
      else if (queueOpen) select(selected - 1, -1);
      else player.volume = player.volume + 0.05;
      break;
    case 'ArrowDown':
      if (queueOpen && event.shiftKey) moveItem(selected, selected + 1);
      else if (queueOpen) select(selected + 1);
      else player.volume = player.volume - 0.05;
      break;
    case 'Enter':
      if (queueOpen) void playIndex(selected);
      break;
    case 'Delete':
      if (queueOpen) removeAt(selected);
      break;
    case 'Escape':
      if (queueOpen) toggleQueue(false);
      else if (cinema) toggleCinema();
      else if (lyricsOpen) toggleLyrics(false);
      else if (ambient) toggleAmbient();
      else if (mini) toggleMini();
      break;
    case 'Tab':
      if (!mini) show(() => menu.open());
      break;
    case ',':
      if (!mini) show(() => settingsMenu.open());
      break;
    case 'q':
      if (!mini) show(() => equalizer.open());
      break;
    case 'u':
      if (!mini) show(() => playlists.open());
      break;
    case 'j':
      if (!mini) show(() => library.open());
      break;
    case 'z':
      cycleSleep();
      break;
    case '.':
      toggleRecord();
      break;
    case 'y':
      if (!mini) toggleLyrics();
      break;
    case 'k':
      toggleCinema();
      break;
    case 'd':
      if (!mini) toggleOnline(true);
      break;
    case 'b':
      toggleAmbient();
      break;
    case 'g':
      toggleGlow();
      break;
    case 'x':
      cycleIntensity();
      break;
    case '?':
      show(() => (helpEl.hidden = false));
      break;
    case '/':
      toggleQueue(true);
      queueSearch.focus();
      queueSearch.select();
      break;
    case 'n':
      next();
      break;
    case 'p':
      previous();
      break;
    case 'l':
      if (!mini) toggleQueue();
      break;
    case 'm':
      player.toggleMute();
      break;
    case 'o':
      openFiles();
      break;
    case 'f':
      openFolder();
      break;
    case 's':
      toggleShuffle();
      break;
    case 'r':
      cycleRepeat();
      break;
    case 'v':
      cycleVisual();
      break;
    case 't':
      cycleTheme();
      break;
    case 'w':
      cycleLook();
      break;
    case '+':
    case '=':
      changeFont(1);
      break;
    case '-':
    case '_':
      changeFont(-1);
      break;
    case 'h':
      toggleInfo();
      break;
    case 'a':
      togglePin();
      break;
    case 'i':
      toggleMini();
      break;
    case 'e':
      exportPng();
      break;
    case 'c':
      copyText();
      break;
    default:
      return;
  }
  event.preventDefault();
});

// ---------- startup ----------

async function start(): Promise<void> {
  applySettings();
  requestAnimationFrame(frame);

  // Bring back the last session, paused where it left off…
  const session = loadSession();
  queue.push(...session.queue);
  void fillTags(session.queue); // refresh tags and build thumbnails
  renderQueue();
  // …unless files were passed in ("Open with"): those play straight away.
  await addPaths(await api.initialPaths());
  // Pick up whatever is new in the music folder, without starting playback.
  folders = await api.folders();
  if (folders.music) await addPaths(await api.expandPaths([folders.music]).catch(() => []), false);
  if (current < 0 && session.current >= 0 && settings.resumeOnLaunch) {
    await playIndex(session.current, { autoplay: false, position: session.position });
  }
  if (current < 0) showWordmark();
  if (!settings.setupDone) openTour();
  else void api.checkTools().then((result) => (tools = result));
  if (settings.autoUpdate) void checkForUpdates(false);
}

void start();
