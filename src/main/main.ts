import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, type Rectangle } from 'electron';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { AudioData, Cover, Folders, ImportedPlaylist, LibraryTrack, LyricsQuery, PlaylistEntry, Tools, TrackInfo } from '../shared/types';
import { downloadOnline, hasTool, installTools, listOnline, playlistDir, searchOnline, tool } from './online';
import { checkForUpdates, installUpdate, onUpdateState, updateState } from './updater';

const AUDIO_MIME: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.wav': 'audio/wav',
};
const AUDIO_EXT = Object.keys(AUDIO_MIME).map((e) => e.slice(1));
const FOLDER_COVERS = ['cover.jpg', 'cover.png', 'folder.jpg', 'front.jpg', 'cover.jpeg'];

const isAudio = (p: string) => path.extname(p).toLowerCase() in AUDIO_MIME;

function assertAudio(p: unknown): asserts p is string {
  if (typeof p !== 'string' || !isAudio(p)) throw new Error('Not an audio file');
}

// ---------- folders the user chose: where music is played from, where fetched tracks go ----------

const foldersFile = () => path.join(app.getPath('userData'), 'folders.json');

async function readFolders(): Promise<Folders> {
  let saved: Partial<Folders> = {};
  try {
    saved = JSON.parse(await fs.readFile(foldersFile(), 'utf8')) as Partial<Folders>;
  } catch {
    // Nothing chosen yet.
  }
  const text = (value: unknown) => (typeof value === 'string' ? value : '');
  return { music: text(saved.music), download: text(saved.download) || path.join(app.getPath('music'), 'ascii-music') };
}

async function chooseFolder(which: unknown): Promise<Folders | null> {
  if (!win || (which !== 'music' && which !== 'download')) return null;
  const folders = await readFolders();
  const result = await dialog.showOpenDialog(win, {
    title: which === 'music' ? 'Choose the folder to play music from' : 'Choose where fetched tracks are saved',
    defaultPath: folders[which] || app.getPath('music'),
    properties: ['openDirectory', 'createDirectory'],
  });
  const chosen = result.filePaths[0];
  if (result.canceled || !chosen) return null;
  folders[which] = chosen;
  await fs.writeFile(foldersFile(), JSON.stringify(folders), 'utf8');
  return folders;
}

const MAX_FOLDER_DEPTH = 5;

/** Collects audio files under `dir`, subfolders included, in natural name order. */
async function walk(dir: string, depth: number, out: string[]): Promise<void> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (depth < MAX_FOLDER_DEPTH) await walk(full, depth + 1, out).catch(() => {});
    } else if (isAudio(entry.name)) {
      out.push(full);
    }
  }
}

async function expandPaths(paths: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const p of paths) {
    try {
      const stat = await fs.stat(p);
      if (stat.isDirectory()) {
        await walk(p, 1, out);
      } else if (isAudio(p)) {
        out.push(p);
      }
    } catch {
      // Unreadable or missing path: skip it.
    }
  }
  return out;
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** Turns embedded lyric tags into LRC text, or plain text if none of them carry timing. */
function embeddedLrc(lyrics: unknown): string | null {
  if (!Array.isArray(lyrics)) return null;
  let plain: string | null = null;
  for (const item of lyrics) {
    if (typeof item === 'string') {
      if (/\[\d+:\d+/.test(item)) return item;
      plain ??= item.trim() || null;
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    const tag = item as { text?: unknown; syncText?: unknown };
    if (Array.isArray(tag.syncText)) {
      const lines: string[] = [];
      for (const line of tag.syncText as { text?: unknown; timestamp?: unknown }[]) {
        if (typeof line?.timestamp !== 'number' || typeof line.text !== 'string') continue;
        const s = line.timestamp / 1000;
        lines.push(`[${pad2(Math.floor(s / 60))}:${(s % 60).toFixed(2).padStart(5, '0')}]${line.text}`);
      }
      if (lines.length) return lines.join('\n');
    }
    if (typeof tag.text === 'string') {
      if (/\[\d+:\d+/.test(tag.text)) return tag.text;
      plain ??= tag.text.trim() || null;
    }
  }
  return plain;
}

async function folderCover(file: string): Promise<Cover | null> {
  const dir = path.dirname(file);
  for (const name of FOLDER_COVERS) {
    try {
      const bytes = await fs.readFile(path.join(dir, name));
      return { mime: name.endsWith('.png') ? 'image/png' : 'image/jpeg', bytes: new Uint8Array(bytes) };
    } catch {
      // Try the next name.
    }
  }
  return null;
}

async function readTrack(file: string): Promise<TrackInfo> {
  const info: TrackInfo = {
    path: file,
    title: path.basename(file, path.extname(file)),
    artist: '',
    album: '',
    duration: 0,
    cover: null,
    lrc: null,
    ttml: null,
  };

  try {
    const mm = await import('music-metadata');
    const meta = await mm.parseFile(file);
    const tags = meta.common;
    if (tags.title) info.title = tags.title;
    info.artist = tags.artist ?? '';
    info.album = tags.album ?? '';
    info.duration = meta.format.duration ?? 0;
    const picture = mm.selectCover(tags.picture);
    if (picture) info.cover = { mime: picture.format, bytes: new Uint8Array(picture.data) };
    info.lrc = embeddedLrc(tags.lyrics);
  } catch {
    // Untagged or unparseable file: the filename is still a usable title.
  }

  info.cover ??= await folderCover(file);

  // Lyrics sit next to the track, or in a "lyrics" folder beside it (where fetched tracks keep theirs).
  const stem = path.basename(file).replace(/\.[^.]+$/, '');
  const beside = async (extension: string): Promise<string | null> => {
    for (const folder of [path.dirname(file), path.join(path.dirname(file), 'lyrics')]) {
      try {
        return await fs.readFile(path.join(folder, `${stem}${extension}`), 'utf8');
      } catch {
        // Not in this folder.
      }
    }
    return null;
  };
  info.lrc = (await beside('.lrc')) ?? info.lrc;
  info.ttml = (await beside('.ttml')) ?? info.ttml;
  return info;
}

async function readAudio(file: string): Promise<AudioData> {
  const bytes = await fs.readFile(file);
  return { mime: AUDIO_MIME[path.extname(file).toLowerCase()], bytes: new Uint8Array(bytes) };
}

const lyricsMisses = new Set<string>();

const lyricsCacheDir = () => path.join(app.getPath('userData'), 'lyrics');

/**
 * Lyrics from LRCLIB (synced when it has them, otherwise plain), cached in the app's
 * data folder so each track is looked up once.
 */
async function fetchLyrics(query: LyricsQuery): Promise<string | null> {
  if (!query.title || !query.artist) return null;
  const dir = lyricsCacheDir();
  const cached = path.join(dir, `${createHash('sha1').update(query.path).digest('hex')}.lrc`);
  try {
    return await fs.readFile(cached, 'utf8');
  } catch {
    // Not cached yet.
  }
  if (lyricsMisses.has(query.path)) return null;

  const params = new URLSearchParams({ track_name: query.title, artist_name: query.artist });
  if (query.album) params.set('album_name', query.album);
  if (query.duration) params.set('duration', String(Math.round(query.duration)));
  try {
    const response = await fetch(`https://lrclib.net/api/get?${params}`, {
      headers: { 'User-Agent': `ascii-music/${app.getVersion()}` },
      signal: AbortSignal.timeout(8000),
    });
    const body = response.ok
      ? ((await response.json()) as { syncedLyrics?: unknown; plainLyrics?: unknown })
      : null;
    const found = [body?.syncedLyrics, body?.plainLyrics].find((text) => typeof text === 'string' && text);
    if (typeof found === 'string') {
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(cached, found, 'utf8');
      return found;
    }
    if (response.status === 404 || response.ok) lyricsMisses.add(query.path);
  } catch {
    // Offline or timed out: try again next time the track plays.
  }
  return null;
}

// ---------- library: the tags of everything in the music folder ----------

interface CachedTrack extends LibraryTrack {
  /** The file's modified time when its tags were read. */
  mtime: number;
}

const libraryFile = () => path.join(app.getPath('userData'), 'library.json');

async function scanLibrary(): Promise<LibraryTrack[]> {
  const { music } = await readFolders();
  if (!music) return [];
  const files: string[] = [];
  await walk(music, 1, files).catch(() => {});

  let cache: Record<string, CachedTrack> = {};
  try {
    cache = JSON.parse(await fs.readFile(libraryFile(), 'utf8')) as Record<string, CachedTrack>;
  } catch {
    // First scan.
  }
  const mm = await import('music-metadata');
  const tracks: CachedTrack[] = new Array<CachedTrack>(files.length);
  let next = 0;
  let changed = Object.keys(cache).length !== files.length;
  const worker = async (): Promise<void> => {
    while (next < files.length) {
      const n = next++;
      const file = files[n];
      const mtime = await fs.stat(file).then(
        (stat) => stat.mtimeMs,
        () => 0,
      );
      const known = cache[file];
      if (known && known.mtime === mtime && typeof known.title === 'string') {
        tracks[n] = { ...known, path: file };
        continue;
      }
      changed = true;
      const track: CachedTrack = { path: file, title: path.basename(file, path.extname(file)), artist: '', albumArtist: '', album: '', duration: 0, no: 0, mtime };
      try {
        const meta = await mm.parseFile(file, { skipCovers: true });
        const tags = meta.common;
        if (tags.title) track.title = tags.title;
        track.artist = tags.artist ?? '';
        track.albumArtist = tags.albumArtist ?? track.artist;
        track.album = tags.album ?? '';
        track.duration = meta.format.duration ?? 0;
        track.no = tags.trackNumber ?? 0;
      } catch {
        // Untagged or unreadable: listed by filename.
      }
      tracks[n] = track;
    }
  };
  // A few files at a time keeps a first scan of a large folder from stalling the disk.
  await Promise.all(Array.from({ length: 4 }, worker));
  if (changed) {
    await fs.writeFile(libraryFile(), JSON.stringify(Object.fromEntries(tracks.map((track) => [track.path, track]))), 'utf8').catch(() => {});
  }
  return tracks.map(({ mtime: _mtime, ...track }) => track);
}

// ---------- playlists as .m3u ----------

const M3U_FILTER = [{ name: 'Playlist', extensions: ['m3u', 'm3u8'] }];
const fileSafe = (text: unknown, fallback: string) =>
  String(text).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^[. ]+|[. ]+$/g, '').slice(0, 80) || fallback;

async function importM3u(): Promise<ImportedPlaylist | null> {
  if (!win) return null;
  const result = await dialog.showOpenDialog(win, { title: 'Import a playlist', properties: ['openFile'], filters: M3U_FILTER });
  const file = result.filePaths[0];
  if (result.canceled || !file) return null;
  const text = (await fs.readFile(file, 'utf8')).replace(/^﻿/, '');
  const entries: PlaylistEntry[] = [];
  let info: { duration: number; artist: string; title: string } | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const extinf = /^#EXTINF:(-?\d+(?:\.\d+)?)[^,]*,(.*)$/.exec(line);
    if (extinf) {
      const [artist, ...rest] = extinf[2].split(' - ');
      info = { duration: Math.max(0, Number(extinf[1])), artist: rest.length ? artist : '', title: rest.length ? rest.join(' - ') : extinf[2] };
      continue;
    }
    if (!line || line.startsWith('#')) continue;
    const described = info;
    info = null;
    // Streams and other links are not something this player opens.
    if (/^[a-z][a-z0-9+.-]+:\/\//i.test(line)) continue;
    // Paths in a playlist are relative to the playlist itself.
    const target = path.resolve(path.dirname(file), line);
    if (!isAudio(target) || !(await fs.stat(target).then((stat) => stat.isFile(), () => false))) continue;
    entries.push({
      path: target,
      title: described?.title || path.basename(target, path.extname(target)),
      artist: described?.artist ?? '',
      duration: described?.duration ?? 0,
    });
  }
  return { name: path.basename(file, path.extname(file)), entries };
}

/** The playlist as .m3u text. Files inside `base` are listed relative to it, so the folder can be moved. */
function m3uText(input: unknown[], base = ''): string {
  const lines = ['#EXTM3U'];
  for (const entry of input as Partial<PlaylistEntry>[]) {
    if (typeof entry?.path !== 'string' || !isAudio(entry.path)) continue;
    const label = [entry.artist, entry.title].filter((part) => typeof part === 'string' && part).join(' - ').replace(/[\r\n]+/g, ' ');
    const inside = base && path.dirname(entry.path) === base;
    lines.push(`#EXTINF:${Math.round(Number(entry.duration) || 0)},${label}`, inside ? path.basename(entry.path) : entry.path);
  }
  return `${lines.join('\n')}\n`;
}

/** Writes the playlist's .m3u into its own folder in the download folder. */
async function savePlaylistFile(name: unknown, input: unknown): Promise<string> {
  if (!Array.isArray(input)) throw new Error('Not a playlist');
  const dir = playlistDir((await readFolders()).download, name);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, `${path.basename(dir)}.m3u`), m3uText(input, dir), 'utf8');
  return dir;
}

async function exportM3u(name: unknown, input: unknown): Promise<string | null> {
  if (!win || !Array.isArray(input)) return null;
  const result = await dialog.showSaveDialog(win, {
    title: 'Export the playlist',
    defaultPath: path.join(app.getPath('music'), `${fileSafe(name, 'playlist')}.m3u`),
    filters: M3U_FILTER,
  });
  if (result.canceled || !result.filePath) return null;
  await fs.writeFile(result.filePath, m3uText(input), 'utf8');
  return result.filePath;
}

// ---------- saving what the renderer made: a picture of the art, or a recorded clip ----------

// Small and few-coloured on purpose: moving glyphs compress badly, and a GIF is for sharing.
const GIF_FILTERS = 'fps=12,scale=420:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5';

async function saveFile(bytes: unknown, suggestedName: unknown, kind: unknown): Promise<string | null> {
  if (!win || !(bytes instanceof Uint8Array) || (kind !== 'png' && kind !== 'clip')) return null;
  const name = fileSafe(suggestedName, 'ascii-art');
  if (kind === 'png') {
    const result = await dialog.showSaveDialog(win, {
      defaultPath: path.join(app.getPath('pictures'), `${name}.png`),
      filters: [{ name: 'PNG image', extensions: ['png'] }],
    });
    if (result.canceled || !result.filePath) return null;
    await fs.writeFile(result.filePath, bytes);
    return result.filePath;
  }

  // A clip: WebM as recorded, or a GIF when ffmpeg is there to make one.
  const ffmpeg = await hasTool('ffmpeg');
  const result = await dialog.showSaveDialog(win, {
    defaultPath: path.join(app.getPath('videos'), `${name}.webm`),
    filters: [
      { name: 'WebM video (with sound)', extensions: ['webm'] },
      ...(ffmpeg ? [{ name: 'GIF animation (no sound)', extensions: ['gif'] }] : []),
    ],
  });
  if (result.canceled || !result.filePath) return null;
  const target = result.filePath;
  if (!ffmpeg) {
    await fs.writeFile(target, bytes);
    return target;
  }
  const temp = await fs.mkdtemp(path.join(app.getPath('temp'), 'ascii-music-clip-'));
  try {
    const recorded = path.join(temp, 'clip.webm');
    await fs.writeFile(recorded, bytes);
    const gif = path.extname(target).toLowerCase() === '.gif';
    const made = path.join(temp, gif ? 'out.gif' : 'out.webm');
    try {
      // The recorder leaves out the clip's length; copying the streams into a new file writes it.
      await tool('ffmpeg', ['-y', '-loglevel', 'error', '-i', recorded, ...(gif ? ['-an', '-filter_complex', GIF_FILTERS] : ['-c', 'copy']), made], 180_000);
      await fs.copyFile(made, target);
    } catch (error) {
      if (gif) throw error;
      await fs.writeFile(target, bytes);
    }
    return target;
  } finally {
    await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
  }
}

const MIN_SIZE = { width: 420, height: 420 };
const MINI_SIZE = { width: 300, height: 330 };
let win: BrowserWindow | null = null;
let normalBounds: Rectangle | null = null;
/** The user's "always on top" choice, and whether mini mode (which is always on top) is active. */
let pinned = false;
let miniOn = false;

function applyAlwaysOnTop(): void {
  win?.setAlwaysOnTop(pinned || miniOn, 'floating');
}

function setMini(on: boolean): void {
  if (!win || on === miniOn) return;
  miniOn = on;
  if (on) {
    normalBounds = win.getBounds();
    win.setMinimumSize(220, 220);
    win.setBounds({
      x: normalBounds.x + normalBounds.width - MINI_SIZE.width,
      y: normalBounds.y,
      ...MINI_SIZE,
    });
  } else {
    win.setMinimumSize(MIN_SIZE.width, MIN_SIZE.height);
    if (normalBounds) win.setBounds(normalBounds);
  }
  applyAlwaysOnTop();
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 640,
    height: 780,
    minWidth: MIN_SIZE.width,
    minHeight: MIN_SIZE.height,
    backgroundColor: '#07070c',
    title: 'ascii-music',
    icon: path.join(__dirname, 'icon.png'),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#07070c', symbolColor: '#7d7d92', height: 30 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const contents = win.webContents;
  contents.on('before-input-event', (_event, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') contents.toggleDevTools();
  });
  win.on('closed', () => (win = null));
  // The app is a single local page: never navigate away or open new windows.
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));

  void win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

void app.whenReady().then(() => {
  Menu.setApplicationMenu(null);

  ipcMain.handle('open-files', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Audio', extensions: AUDIO_EXT }],
    });
    return result.canceled ? [] : expandPaths(result.filePaths);
  });
  ipcMain.handle('open-folder', async () => {
    const result = await dialog.showOpenDialog({ properties: ['openDirectory'] });
    return result.canceled ? [] : expandPaths(result.filePaths);
  });
  ipcMain.handle('initial-paths', () => expandPaths(process.argv.slice(app.isPackaged ? 1 : 2)));
  ipcMain.handle('expand-paths', (_event, paths: unknown) =>
    expandPaths(Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string') : []),
  );
  ipcMain.handle('read-track', (_event, file: unknown) => {
    assertAudio(file);
    return readTrack(file);
  });
  ipcMain.handle('read-audio', (_event, file: unknown) => {
    assertAudio(file);
    return readAudio(file);
  });

  ipcMain.handle('fetch-lyrics', (_event, query: LyricsQuery) => {
    assertAudio(query?.path);
    return fetchLyrics({
      path: query.path,
      title: String(query.title ?? ''),
      artist: String(query.artist ?? ''),
      album: String(query.album ?? ''),
      duration: Number(query.duration) || 0,
    });
  });
  ipcMain.handle('save-file', (_event, bytes: unknown, suggestedName: unknown, kind: unknown) => saveFile(bytes, suggestedName, kind));
  ipcMain.handle('copy-text', (_event, text: unknown) => clipboard.writeText(String(text)));
  ipcMain.handle('set-mini', (_event, on: unknown) => setMini(on === true));
  ipcMain.handle('set-always-on-top', (_event, on: unknown) => {
    pinned = on === true;
    applyAlwaysOnTop();
    return win?.isAlwaysOnTop() ?? false;
  });
  ipcMain.handle('search-online', (_event, query: unknown) => searchOnline(query));
  ipcMain.handle('download-online', async (_event, track: unknown, withLyrics: unknown, folder: unknown) =>
    downloadOnline(track, (await readFolders()).download, withLyrics !== false, typeof folder === 'string' ? folder : ''),
  );
  ipcMain.handle('save-playlist-file', (_event, name: unknown, entries: unknown) => savePlaylistFile(name, entries));
  ipcMain.handle('app-info', () => ({
    version: app.getVersion(),
    electron: process.versions.electron ?? '',
    chrome: process.versions.chrome ?? '',
    platform: `${process.platform} ${process.arch}`,
  }));
  onUpdateState((state) => win && !win.isDestroyed() && win.webContents.send('update-state', state));
  ipcMain.handle('check-updates', () => checkForUpdates());
  ipcMain.handle('update-state', () => updateState());
  ipcMain.handle('install-update', () => installUpdate());
  ipcMain.handle('import-m3u', () => importM3u());
  ipcMain.handle('export-m3u', (_event, name: unknown, entries: unknown) => exportM3u(name, entries));
  ipcMain.handle('scan-library', () => scanLibrary());
  const checkTools = async (): Promise<Tools> => {
    const [ytDlp, ffmpeg] = await Promise.all([hasTool('yt-dlp'), hasTool('ffmpeg')]);
    return { ytDlp, ffmpeg };
  };
  ipcMain.handle('check-tools', checkTools);
  ipcMain.handle('install-tools', async (event, update: unknown) => {
    await installTools((text) => !event.sender.isDestroyed() && event.sender.send('tools-progress', text), update === true);
    return checkTools();
  });
  ipcMain.handle('list-online', (_event, link: unknown) => listOnline(link));
  ipcMain.handle('folders', () => readFolders());
  ipcMain.handle('choose-folder', (_event, which: unknown) => chooseFolder(which));
  ipcMain.handle('clear-lyrics-cache', async () => {
    lyricsMisses.clear();
    await fs.rm(lyricsCacheDir(), { recursive: true, force: true });
  });

  createWindow();
});

app.on('window-all-closed', () => app.quit());
