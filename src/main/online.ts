/*
 * Online search and fetch, built into the player.
 *
 *   typed text      -> YouTube Music song search (title, artists, album, length, square cover)
 *   Spotify link    -> the public page's embedded data (no account or key), then the closest
 *                      YouTube Music song by title, length, artists and album
 *   fetch           -> yt-dlp for the audio, ffmpeg to write tags and cover, timed lyrics as .lrc
 *
 * The approach follows how the Echolite downloader works; the code here is our own.
 * Needs yt-dlp and ffmpeg: on the PATH, or the copies the app installs for itself (see installTools).
 */
import { app } from 'electron';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { OnlineList, OnlineTrack } from '../shared/types';

/** Service responses are untyped JSON; every read of one goes through optional chaining. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const MOBILE_UA = 'Mozilla/5.0 (Linux; Android 14) Mobile';
const ANDROID_MUSIC = { clientName: 'ANDROID_MUSIC', clientVersion: '7.21.50', hl: 'en' };
const ANDROID_MUSIC_UA = 'com.google.android.apps.youtube.music/7.21.50 (Linux; U; Android 14) gzip';
/** Search filter: songs only. */
const SONGS_FILTER = 'EgWKAQIIAWoMEAMQBBAJEA4QChAF';
const MAX_LIST = 200;

const errorCode = (error: unknown) => (error as NodeJS.ErrnoException | null)?.code;

// ---------- running yt-dlp and ffmpeg ----------

/** Runs a program without a shell, so nothing in the arguments is interpreted. Rejects with its last line. */
function run(program: string, args: string[], timeout: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let timedOut = false;
    const child = execFile(program, args, { windowsHide: true, maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
      clearTimeout(timer);
      if (timedOut) return reject(Object.assign(new Error('Timed out'), { code: 'TIMEOUT' }));
      if (error) {
        const lines = `${stdout}\n${stderr}`.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
        return reject(Object.assign(new Error((lines.at(-1) ?? error.message).slice(0, 200)), { code: error.code }));
      }
      resolve(stdout);
    });
    const timer = setTimeout(() => {
      timedOut = true;
      // The program may have started others underneath it: on Windows the whole tree has to be ended.
      if (process.platform === 'win32' && child.pid) execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], () => {});
      else child.kill();
    }, timeout);
  });
}

// ---------- yt-dlp and ffmpeg: found on the PATH, or installed by the app into its own folder ----------

const toolsDir = () => path.join(app.getPath('userData'), 'tools');
const exeName = (name: string) => (process.platform === 'win32' ? `${name}.exe` : name);
/** Where the app keeps its own copy of a tool. */
const ownCopy = (name: ToolName) => path.join(toolsDir(), exeName(name));

type ToolName = 'yt-dlp' | 'ffmpeg';

/** Runs yt-dlp or ffmpeg: from the PATH, else the app's own copy, else an Echolite install, which ships both. */
export async function tool(name: ToolName, args: string[], timeout: number): Promise<string> {
  // yt-dlp looks for ffmpeg on the PATH; the app's copy is not there, so point at it.
  const ownFfmpeg = name === 'yt-dlp' && (await exists(ownCopy('ffmpeg')));
  const withFfmpeg = ownFfmpeg ? ['--ffmpeg-location', toolsDir(), ...args] : args;
  try {
    return await run(name, withFfmpeg, timeout);
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
    if (await exists(ownCopy(name))) return run(ownCopy(name), withFfmpeg, timeout);
    const folders = [process.env.ProgramFiles, process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')];
    for (const folder of folders) {
      if (!folder) continue;
      const bundled = path.join(folder, 'Echolite', `${name}.exe`);
      if (await exists(bundled)) return run(bundled, name === 'yt-dlp' && !ownFfmpeg ? ['--ffmpeg-location', path.dirname(bundled), ...args] : withFfmpeg, timeout);
    }
    throw Object.assign(new Error(`${name} was not found.`), { code: 'MISSING' });
  }
}

/** Whether yt-dlp or ffmpeg can be run here. */
export const hasTool = (name: ToolName) =>
  tool(name, [name === 'ffmpeg' ? '-version' : '--version'], 15_000).then(
    () => true,
    () => false,
  );

const exists = (file: string) =>
  fs.access(file).then(
    () => true,
    () => false,
  );

const YT_DLP_RELEASE = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download';
const FFMPEG_RELEASE = 'https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest';
/** The official builds for this system: yt-dlp's own, and the ffmpeg builds the yt-dlp project publishes. */
const BUILDS: Record<string, { ytDlp: string; ffmpeg: string | null }> = {
  'win32-x64': { ytDlp: 'yt-dlp.exe', ffmpeg: 'ffmpeg-master-latest-win64-gpl.zip' },
  'linux-x64': { ytDlp: 'yt-dlp_linux', ffmpeg: 'ffmpeg-master-latest-linux64-gpl.tar.xz' },
  'linux-arm64': { ytDlp: 'yt-dlp_linux_aarch64', ffmpeg: 'ffmpeg-master-latest-linuxarm64-gpl.tar.xz' },
  // No ffmpeg build is published for macOS there: it has to come from the system (for example Homebrew).
  'darwin-x64': { ytDlp: 'yt-dlp_macos', ffmpeg: null },
  'darwin-arm64': { ytDlp: 'yt-dlp_macos', ffmpeg: null },
};

/** Downloads a release file, checks it against the release's published SHA-256 list, and resolves to its path. */
async function download(release: string, file: string, sums: string, folder: string, report: (text: string) => void): Promise<string> {
  const listed = await fetch(`${release}/${sums}`, { signal: AbortSignal.timeout(30_000) });
  if (!listed.ok) throw new Error(`Could not read the checksums for ${file}.`);
  const wanted = (await listed.text())
    .split(/\r?\n/)
    .map((line) => line.trim().split(/\s+/))
    .find(([, name]) => name?.replace(/^\*/, '') === file)?.[0]
    ?.toLowerCase();
  if (!wanted) throw new Error(`${file} is not in its release's checksum list.`);

  const response = await fetch(`${release}/${file}`, { signal: AbortSignal.timeout(900_000) });
  if (!response.ok || !response.body) throw new Error(`Could not download ${file} (${response.status}).`);
  const total = Number(response.headers.get('content-length')) || 0;
  const megabytes = (bytes: number) => Math.round(bytes / 1_048_576);
  const target = path.join(folder, file);
  const out = await fs.open(target, 'w');
  const hash = createHash('sha256');
  let done = 0;
  let shown = -1;
  try {
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      hash.update(chunk);
      await out.write(chunk);
      done += chunk.length;
      if (megabytes(done) !== shown) report(`Downloading ${file}: ${(shown = megabytes(done))}${total ? ` of ${megabytes(total)}` : ''} MB`);
    }
  } finally {
    await out.close();
  }
  if (hash.digest('hex') !== wanted) {
    await fs.rm(target, { force: true });
    throw new Error(`${file} did not match its published checksum, so it was not installed.`);
  }
  return target;
}

async function findFile(folder: string, name: string): Promise<string | null> {
  for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) {
      const inside = await findFile(full, name);
      if (inside) return inside;
    } else if (entry.name === name) {
      return full;
    }
  }
  return null;
}

let installing: Promise<void> | null = null;

/**
 * Puts yt-dlp and ffmpeg into the app's own folder when they are not already on this computer.
 * @param update also replace the app's own yt-dlp with the newest release
 */
export function installTools(report: (text: string) => void, update = false): Promise<void> {
  installing ??= (async () => {
    const builds = BUILDS[`${process.platform}-${process.arch}`];
    if (!builds) throw new Error('There are no ready-made yt-dlp and ffmpeg builds for this system. Install them yourself and put them on the PATH.');
    await fs.mkdir(toolsDir(), { recursive: true });
    const temp = await fs.mkdtemp(path.join(app.getPath('temp'), 'ascii-music-tools-'));
    try {
      if (!(await hasTool('yt-dlp')) || (update && (await exists(ownCopy('yt-dlp'))))) {
        const file = await download(YT_DLP_RELEASE, builds.ytDlp, 'SHA2-256SUMS', temp, report);
        await fs.copyFile(file, ownCopy('yt-dlp'));
        await fs.chmod(ownCopy('yt-dlp'), 0o755);
      }
      if (!(await hasTool('ffmpeg'))) {
        if (!builds.ffmpeg) throw new Error('yt-dlp is installed. ffmpeg has no ready-made build for macOS here: install it with "brew install ffmpeg".');
        const archive = await download(FFMPEG_RELEASE, builds.ffmpeg, 'checksums.sha256', temp, report);
        report('Unpacking ffmpeg…');
        // Windows ships a tar that reads zip files; a tar found on the PATH might not.
        const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
        const unpacked = path.join(temp, 'ffmpeg');
        await fs.mkdir(unpacked);
        await run(tar, ['-xf', archive, '-C', unpacked], 300_000);
        const found = await findFile(unpacked, exeName('ffmpeg'));
        if (!found) throw new Error('The ffmpeg download did not contain ffmpeg.');
        await fs.copyFile(found, ownCopy('ffmpeg'));
        await fs.chmod(ownCopy('ffmpeg'), 0o755);
      }
      report('');
    } finally {
      await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
    }
  })().finally(() => (installing = null));
  return installing;
}

// ---------- YouTube Music ----------

async function ytMusic(endpoint: 'search' | 'next' | 'browse', body: object, android = false): Promise<Json> {
  const now = new Date();
  const stamp = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}${String(now.getUTCDate()).padStart(2, '0')}`;
  const client = android ? ANDROID_MUSIC : { clientName: 'WEB_REMIX', clientVersion: `1.${stamp}.01.00`, hl: 'en' };
  const response = await fetch(`https://music.youtube.com/youtubei/v1/${endpoint}?prettyPrint=false`, {
    method: 'POST',
    headers: {
      'User-Agent': android ? ANDROID_MUSIC_UA : DESKTOP_UA,
      'Content-Type': 'application/json',
      Origin: 'https://music.youtube.com',
      // Skips the consent interstitial some regions get instead of an answer.
      Cookie: 'SOCS=CAI',
    },
    body: JSON.stringify({ context: { client }, ...body }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`YouTube Music answered ${response.status}.`);
  return response.json();
}

const clockSeconds = (text: string) => text.split(':').reduce((total, part) => total * 60 + Number(part), 0);

/** One row of a song search: "title" and "artists • album • length". */
function parseSong(row: Json): OnlineTrack | null {
  const item = row?.musicResponsiveListItemRenderer;
  const videoId: unknown = item?.playlistItemData?.videoId;
  if (typeof videoId !== 'string' || !/^[\w-]{11}$/.test(videoId)) return null;
  const column = (n: number): Json[] => item?.flexColumns?.[n]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs ?? [];
  const pageType = (run: Json): string =>
    run?.navigationEndpoint?.browseEndpoint?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType ?? '';

  // The details are groups separated by bullets; the first group is the artists.
  const groups: Json[][] = [[]];
  for (const detail of column(1)) {
    if (String(detail?.text).trim() === '•') groups.push([]);
    else groups.at(-1)!.push(detail);
  }
  const linked = groups[0].filter((detail) => pageType(detail).endsWith('ARTIST'));
  const artists = (linked.length ? linked : groups[0].filter((detail) => !/^\s*(,|&)\s*$/.test(String(detail?.text)))).map((detail) => String(detail.text));
  const details = groups.slice(1).flat();
  const album = details.find((detail) => pageType(detail).endsWith('ALBUM'))?.text ?? '';
  const length = details.map((detail) => String(detail?.text)).find((text) => /^(\d+:)?\d+:\d\d$/.test(text)) ?? '';
  const thumb: string = item?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails?.at(-1)?.url ?? '';

  return {
    url: `https://music.youtube.com/watch?v=${videoId}`,
    title: String(column(0)[0]?.text ?? 'Untitled'),
    artist: artists.join(', '),
    album: String(album),
    duration: length ? clockSeconds(length) : 0,
    // Ask for a cover large enough to turn into art.
    cover: thumb.replace(/=w\d+-h\d+[^/]*$/, '=w544-h544-l90-rj'),
    videoId,
  };
}

async function searchSongs(query: string): Promise<OnlineTrack[]> {
  const answer = await ytMusic('search', { query, params: SONGS_FILTER });
  const sections: Json[] = answer?.contents?.tabbedSearchResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents ?? [];
  const rows: Json[] = sections.flatMap((section) => section?.musicShelfRenderer?.contents ?? []);
  return rows.map(parseSong).filter((song): song is OnlineTrack => song !== null);
}

/** Timed lyrics as LRC text, plain text when the service has no timing, or null. Saved for the player to read. */
async function lyricsFor(videoId: string): Promise<string | null> {
  const watch = await ytMusic('next', { videoId, enablePersistentPlaylistPanel: true, isAudioOnly: true });
  const tabs: Json[] = watch?.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer?.watchNextTabbedResultsRenderer?.tabs ?? [];
  const browseId: unknown = tabs.map((tab) => tab?.tabRenderer?.endpoint?.browseEndpoint?.browseId).find((id) => typeof id === 'string' && id.startsWith('MPLY'));
  if (typeof browseId !== 'string') return null;

  // The mobile client is the one that gets timing.
  const timed = await ytMusic('browse', { browseId }, true).catch(() => null);
  const lines: Json[] = timed?.contents?.elementRenderer?.newElement?.type?.componentType?.model?.timedLyricsModel?.lyricsData?.timedLyricsData ?? [];
  if (lines.length) {
    const cues = lines.map((line) => ({ at: Number(line?.cueRange?.startTimeMilliseconds), text: String(line?.lyricLine ?? '') }));
    // Some tracks come back as "timed" lines that all start at zero: treat those as plain text.
    const usable = cues.every((cue) => Number.isFinite(cue.at)) && new Set(cues.map((cue) => cue.at)).size > cues.length / 2;
    if (!usable) return cues.map((cue) => cue.text).join('\n');
    return cues
      .map(({ at, text }) => {
        const minutes = Math.floor(at / 60_000);
        const seconds = (at % 60_000) / 1000;
        return `[${String(minutes).padStart(2, '0')}:${seconds.toFixed(2).padStart(5, '0')}]${text}`;
      })
      .join('\n');
  }

  const plain = await ytMusic('browse', { browseId }).catch(() => null);
  const text: unknown = plain?.contents?.sectionListRenderer?.contents?.[0]?.musicDescriptionShelfRenderer?.description?.runs?.[0]?.text;
  return typeof text === 'string' && text.trim() ? text : null;
}

// ---------- Spotify: the public page carries the data ----------

const SPOTIFY_LINK = /\/(track|album|playlist)\/([A-Za-z0-9]{10,40})/;

async function spotifyPage(kind: string, id: string): Promise<Json> {
  const response = await fetch(`https://open.spotify.com/${kind}/${id}`, {
    headers: { 'User-Agent': MOBILE_UA, Accept: '*/*', Referer: 'https://open.spotify.com' },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(response.status === 404 ? 'Spotify has nothing at that link.' : `Spotify answered ${response.status}.`);
  const state = /<script[^>]*id="initialState"[^>]*>([^<]+)</.exec(await response.text())?.[1];
  if (!state) throw new Error('Spotify did not include the track data in its page. It may be private.');
  const items = JSON.parse(Buffer.from(state, 'base64').toString('utf8'))?.entities?.items;
  return items ? Object.values(items)[0] : null;
}

const largest = (sources: Json): string =>
  Array.isArray(sources) ? String([...sources].sort((a, b) => (Number(b?.width) || 0) - (Number(a?.width) || 0))[0]?.url ?? '') : '';

/** A track as it appears on a track page, in an album's list, or in a playlist's. */
function spotifyTrack(track: Json, albumName = '', albumCover = ''): OnlineTrack | null {
  const id = String(track?.uri ?? '').match(/^spotify:track:([A-Za-z0-9]+)$/)?.[1];
  if (!id || !track?.name) return null;
  const people: Json[] = [...(track.firstArtist?.items ?? []), ...(track.otherArtists?.items ?? []), ...(track.artists?.items ?? [])];
  const artists = [...new Set(people.map((person) => String(person?.profile?.name ?? person?.name ?? '')).filter(Boolean))];
  const milliseconds = Number((track.duration ?? track.trackDuration)?.totalMilliseconds) || 0;
  return {
    url: `https://open.spotify.com/track/${id}`,
    title: String(track.name),
    artist: artists.join(', '),
    album: String(track.albumOfTrack?.name ?? albumName),
    duration: Math.round(milliseconds / 1000),
    cover: largest(track.albumOfTrack?.coverArt?.sources) || albumCover,
    videoId: '',
  };
}

/**
 * The playlist's page carries only its first 30 tracks; the embeddable player's page lists them
 * all (by title, artists and length, without album or cover).
 */
async function spotifyEmbedTracks(id: string): Promise<OnlineTrack[]> {
  const response = await fetch(`https://open.spotify.com/embed/playlist/${id}`, { headers: { 'User-Agent': DESKTOP_UA }, signal: AbortSignal.timeout(20_000) });
  const data = /<script id="__NEXT_DATA__"[^>]*>([^<]+)</.exec(await response.text())?.[1];
  const rows: Json[] = (data ? JSON.parse(data) : null)?.props?.pageProps?.state?.data?.entity?.trackList ?? [];
  const tracks: OnlineTrack[] = [];
  for (const row of rows) {
    const id = String(row?.uri ?? '').match(/^spotify:track:([A-Za-z0-9]+)$/)?.[1];
    if (!id || !row?.title) continue;
    const artist = String(row.subtitle ?? '').replace(/\u00a0/g, ' ').split(/,\s*/).filter(Boolean).join(', ');
    tracks.push({ url: `https://open.spotify.com/track/${id}`, title: String(row.title), artist, album: '', duration: Math.round((Number(row.duration) || 0) / 1000), cover: '', videoId: '' });
  }
  return tracks;
}

async function spotifyList(link: string): Promise<OnlineList> {
  const [, kind, id] = SPOTIFY_LINK.exec(new URL(link).pathname) ?? [];
  if (!kind) throw new Error('Paste a Spotify track, album or playlist link.');
  const page = await spotifyPage(kind, id);
  if (!page) return { name: '', tracks: [] };
  const name = String(page.name ?? '').slice(0, 60);
  if (kind === 'track') return { name, tracks: [spotifyTrack(page)].filter((track): track is OnlineTrack => track !== null) };
  const rows: Json[] = kind === 'album' ? (page.tracksV2?.items ?? []).map((row: Json) => row?.track) : (page.content?.items ?? []).map((row: Json) => row?.itemV2?.data);
  const cover = kind === 'album' ? largest(page.coverArt?.sources) : '';
  const tracks = rows
    .map((row) => spotifyTrack(row, kind === 'album' ? String(page.name ?? '') : '', cover))
    .filter((track): track is OnlineTrack => track !== null);
  if (kind === 'playlist' && Number(page.content?.totalCount) > tracks.length) {
    const known = new Set(tracks.map((track) => track.url));
    for (const track of await spotifyEmbedTracks(id).catch(() => [])) if (!known.has(track.url)) tracks.push(track);
  }
  return { name, tracks: tracks.slice(0, MAX_LIST) };
}

/** A Spotify album or playlist link as a named list of tracks, to be saved as a playlist. */
export async function listOnline(query: unknown): Promise<OnlineList> {
  try {
    const link = parseLink(String(query ?? '').trim().slice(0, 300));
    if (link?.hostname !== 'open.spotify.com' || !/\/(album|playlist)\//.test(link.pathname)) throw new Error('Paste a public Spotify playlist or album link.');
    return await spotifyList(link.href);
  } catch (error) {
    throw friendly(error);
  }
}

// ---------- matching a Spotify track to a YouTube Music song ----------

/** Seconds a candidate's length may differ before it is a different recording. */
const LENGTH_TOLERANCE = 15;
/** Words that mark a different version: both titles must agree on each. */
const VERSION_WORDS = ['live', 'remix', 'instrumental', 'acoustic', 'karaoke', 'cover', 'sped up', 'slowed', 'reverb', 'demo', 'nightcore', '8d'];

/** Lower case, featured-artist credits and punctuation removed, so the same song titled two ways compares equal. */
const plain = (text: string) =>
  text
    .toLowerCase()
    // "(feat. X)", "[with X]", "- feat. X" and a trailing "feat. X"; a bare "with" stays, it is usually part of the title.
    .replace(/[([{-]\s*(feat|ft|featuring|with)\b\.?[^)\]}]*[)\]}]?/g, ' ')
    .replace(/\b(feat|ft|featuring)\b\..*$/, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** 1 for identical strings down to 0 for nothing in common (edit distance over length). */
function similarity(a: string, b: string): number {
  if (a === b) return 1;
  if (!a.length || !b.length) return 0;
  let previous = Array.from({ length: b.length + 1 }, (_, n) => n);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = row;
  }
  return 1 - previous[b.length] / Math.max(a.length, b.length);
}

/** How well `candidate` matches `wanted`; 0 or less means it is not the same recording. */
function score(wanted: OnlineTrack, candidate: OnlineTrack): number {
  const gap = Math.abs(wanted.duration - candidate.duration);
  if (wanted.duration && candidate.duration && gap > LENGTH_TOLERANCE) return -1;
  const [wantedTitle, candidateTitle] = [wanted.title.toLowerCase(), candidate.title.toLowerCase()];
  const hasWord = (title: string, word: string) => new RegExp(`\\b${word}\\b`).test(title);
  if (VERSION_WORDS.some((word) => hasWord(wantedTitle, word) !== hasWord(candidateTitle, word))) return 0;

  const title = similarity(plain(wanted.title), plain(candidate.title));
  const time = wanted.duration && candidate.duration ? 1 - gap / LENGTH_TOLERANCE : 0.5;
  if (title < 0.5 && time < 0.75) return 0;

  // Each wanted artist takes its closest remaining counterpart; extra or missing names cost.
  const wantedArtists = wanted.artist.split(', ').map(plain).filter(Boolean);
  const left = candidate.artist.split(', ').map(plain).filter(Boolean);
  const pairs = Math.max(wantedArtists.length, left.length) || 1;
  let artists = 0;
  for (const name of wantedArtists) {
    if (!left.length) break;
    const scores = left.map((other) => similarity(name, other));
    const best = scores.indexOf(Math.max(...scores));
    artists += scores[best];
    left.splice(best, 1);
  }
  const album = candidate.album ? similarity(plain(wanted.album), plain(candidate.album)) * 0.6 : 0;
  return title + time + (artists / pairs) * 1.5 + album;
}

async function matchOnYouTube(wanted: OnlineTrack): Promise<OnlineTrack> {
  const lead = wanted.artist.split(', ')[0];
  const found = new Map<string, OnlineTrack>();
  let best: OnlineTrack | null = null;
  let bestScore = 0;
  for (const query of [`${lead} ${wanted.title}`, `${wanted.title} ${lead} ${wanted.album}`]) {
    for (const song of await searchSongs(query.trim())) {
      if (found.has(song.videoId)) continue;
      found.set(song.videoId, song);
      const points = score(wanted, song);
      if (points > bestScore) [best, bestScore] = [song, points];
    }
    // A strong match on the first query needs no second opinion.
    if (bestScore >= 3) break;
  }
  if (!best || bestScore < 1.8) throw new Error(`No confident match for "${wanted.title}" on YouTube Music.`);
  return best;
}

// ---------- search ----------

const YOUTUBE_HOSTS = ['www.youtube.com', 'music.youtube.com', 'youtube.com', 'm.youtube.com', 'youtu.be'];

function parseLink(text: string): URL | null {
  try {
    const url = new URL(text);
    return url.protocol === 'https:' && (url.hostname === 'open.spotify.com' || YOUTUBE_HOSTS.includes(url.hostname)) ? url : null;
  } catch {
    return null;
  }
}

function youtubeId(url: URL): string | null {
  const id = url.hostname === 'youtu.be' ? url.pathname.slice(1) : (url.searchParams.get('v') ?? '');
  return /^[\w-]{11}$/.test(id) ? id : null;
}

/** A pasted YouTube link: yt-dlp describes the video. */
async function youtubeVideo(videoId: string): Promise<OnlineTrack[]> {
  const url = `https://www.youtube.com/watch?v=${videoId}`;
  const info: Json = JSON.parse(await tool('yt-dlp', ['--dump-single-json', '--no-playlist', '--no-warnings', url], 40_000));
  return [
    {
      url,
      title: String(info.track || info.title || 'Untitled'),
      artist: String(info.artist ?? info.channel ?? info.uploader ?? '').replace(/ - Topic$/, ''),
      album: String(info.album ?? ''),
      duration: Number(info.duration) || 0,
      // No square cover for a plain video: its thumbnail is embedded at fetch time instead.
      cover: '',
      videoId,
    },
  ];
}

export async function searchOnline(query: unknown): Promise<OnlineTrack[]> {
  const text = String(query ?? '').trim();
  if (!text || text.length > 300) throw new Error('Type a song and artist, or paste a Spotify or YouTube link.');
  try {
    const link = parseLink(text);
    if (!link) return (await searchSongs(text)).slice(0, 20);
    if (link.hostname === 'open.spotify.com') return (await spotifyList(text)).tracks;
    const videoId = youtubeId(link);
    if (!videoId) throw new Error('That YouTube link is not a single track. Paste a watch link.');
    return await youtubeVideo(videoId);
  } catch (error) {
    throw friendly(error);
  }
}

// ---------- fetch ----------

const COVER_HOSTS = /(^|\.)(scdn\.co|spotifycdn\.com|googleusercontent\.com|ytimg\.com)$/;
const fileSafe = (text: string) => text.replace(/[\\/:*?"<>|\x00-\x1f]/g, '').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '');

/** Only what the fetch needs, with the types checked: the object comes back from the page. */
function checked(input: unknown): OnlineTrack {
  const raw = (input ?? {}) as Partial<Record<keyof OnlineTrack, unknown>>;
  const text = (value: unknown) => String(value ?? '').slice(0, 300);
  const link = parseLink(text(raw.url));
  if (!link) throw new Error('Not a Spotify or YouTube link.');
  const videoId = /^[\w-]{11}$/.test(text(raw.videoId)) ? text(raw.videoId) : (link.hostname === 'open.spotify.com' ? '' : (youtubeId(link) ?? ''));
  let cover = '';
  try {
    const url = new URL(text(raw.cover));
    if (url.protocol === 'https:' && COVER_HOSTS.test(url.hostname)) cover = url.href;
  } catch {
    // No cover, or not from a host we expect: go without.
  }
  return { url: link.href, title: text(raw.title) || 'Untitled', artist: text(raw.artist), album: text(raw.album), duration: Number(raw.duration) || 0, cover, videoId };
}

async function saveCover(url: string, folder: string): Promise<string | null> {
  if (!url) return null;
  try {
    const response = await fetch(url, { headers: { 'User-Agent': DESKTOP_UA }, signal: AbortSignal.timeout(20_000) });
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!response.ok || !bytes.length || bytes.length > 12 * 1024 * 1024) return null;
    const file = path.join(folder, 'cover.jpg');
    await fs.writeFile(file, bytes);
    return file;
  } catch {
    return null;
  }
}

/** Fetches the track into `dir` as a tagged MP3 with cover, plus `lyrics/<name>.lrc` when lyrics exist and are wanted. */
/** The folder a playlist's tracks go in, inside the download folder. */
export const playlistDir = (dir: string, name: unknown) => path.join(dir, fileSafe(String(name ?? '')).slice(0, 80) || 'playlist');

export async function downloadOnline(input: unknown, root: string, withLyrics = true, folder = ''): Promise<string> {
  let temp = '';
  try {
    const track = checked(input);
    const dir = folder ? playlistDir(root, folder) : root;
    await fs.mkdir(dir, { recursive: true });
    const name = fileSafe(`${track.artist ? `${track.artist.split(', ')[0]} - ` : ''}${track.title}`).slice(0, 150) || track.videoId || 'track';
    const final = path.join(dir, `${name}.mp3`);
    // Already fetched on an earlier run: play that.
    if (await exists(final)) return final;
    // Fetched before outside this playlist: copy it in, with its lyrics, instead of fetching again.
    const earlier = path.join(root, `${name}.mp3`);
    if (dir !== root && (await exists(earlier))) {
      await fs.copyFile(earlier, final);
      const words = path.join(root, 'lyrics', `${name}.lrc`);
      if (await exists(words)) {
        await fs.mkdir(path.join(dir, 'lyrics'), { recursive: true });
        await fs.copyFile(words, path.join(dir, 'lyrics', `${name}.lrc`));
      }
      return final;
    }

    let { videoId, cover } = track;
    if (!videoId) {
      const match = await matchOnYouTube(track);
      videoId = match.videoId;
      cover ||= match.cover;
    }

    temp = await fs.mkdtemp(path.join(app.getPath('temp'), 'ascii-music-'));
    await tool(
      'yt-dlp',
      [
        '--no-playlist', '--no-warnings', '-f', 'bestaudio/best', '-x', '--audio-format', 'mp3', '--audio-quality', '0',
        // Without a cover of our own, keep the video's thumbnail.
        ...(cover ? [] : ['--embed-thumbnail', '--convert-thumbnails', 'jpg']),
        '-o', path.join(temp, 'audio.%(ext)s'),
        `https://music.youtube.com/watch?v=${videoId}`,
      ],
      600_000,
    );
    const audio = path.join(temp, 'audio.mp3');
    const tagged = path.join(temp, 'tagged.mp3');
    const picture = await saveCover(cover, temp);
    const tags = ['-metadata', `title=${track.title}`, '-metadata', `artist=${track.artist}`, '-metadata', `album=${track.album}`];
    const withCover = picture
      ? ['-i', picture, '-map', '0:a', '-map', '1:v', '-metadata:s:v', 'title=Album cover', '-metadata:s:v', 'comment=Cover (front)', '-disposition:v', 'attached_pic']
      : ['-map', '0'];
    try {
      await tool('ffmpeg', ['-y', '-loglevel', 'error', '-i', audio, ...withCover, '-c', 'copy', '-id3v2_version', '3', ...tags, tagged], 120_000);
    } catch (error) {
      if (errorCode(error) === 'MISSING') throw error;
      // An odd cover image should not cost the track: write the tags alone.
      await tool('ffmpeg', ['-y', '-loglevel', 'error', '-i', audio, '-map', '0:a', '-c', 'copy', '-id3v2_version', '3', ...tags, tagged], 120_000);
    }
    await fs.copyFile(tagged, final);

    const lyrics = withLyrics ? await lyricsFor(videoId).catch(() => null) : null;
    if (lyrics) {
      // Lyrics live in their own folder so the download folder stays a plain list of tracks.
      const lyricsDir = path.join(dir, 'lyrics');
      await fs.mkdir(lyricsDir, { recursive: true });
      await fs.writeFile(path.join(lyricsDir, `${name}.lrc`), lyrics, 'utf8');
    }
    return final;
  } catch (error) {
    throw friendly(error);
  } finally {
    if (temp) await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
  }
}

/** Turns the failures a person can do something about into a sentence saying what. */
function friendly(error: unknown): Error {
  const code = errorCode(error);
  const name = (error as Error | null)?.name;
  if (code === 'TIMEOUT' || name === 'TimeoutError') return new Error('That took too long and was stopped. Check the connection and try again.');
  if (name === 'TypeError' && /fetch/i.test(String((error as Error).message))) return new Error('Could not reach the service. Check the connection.');
  return error instanceof Error ? error : new Error(String(error));
}
