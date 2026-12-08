import { EQ_BANDS, EQ_MAX_DB } from './player';
import { FONT_MAX, FONT_MIN, INTENSITIES, THEMES, VISUALS, type Intensity, type Theme, type Visual } from './ascii';

export const REPEATS = ['off', 'all', 'one'] as const;
export type Repeat = (typeof REPEATS)[number];
/** How the window itself is dressed: solid terminal panels, or glass over the blurred cover. */
export const LOOKS = ['terminal', 'hazy'] as const;
export type Look = (typeof LOOKS)[number];
export const RATES = [0.75, 1, 1.25, 1.5] as const;
/** Seconds one track overlaps the next; 0 is off. */
export const CROSSFADES = [0, 2, 4, 6, 8] as const;
/** Length of a recorded clip, in seconds. */
export const CLIP_LENGTHS = [5, 10, 15, 30] as const;

/** Equalizer presets: gain in dB for each of EQ_BANDS. "custom" is whatever the listener dialled in. */
export const EQ_PRESETS = {
  flat: [0, 0, 0, 0, 0, 0, 0, 0],
  'bass boost': [7, 5, 3, 0, 0, 0, 0, 0],
  vocal: [-3, -2, 0, 3, 5, 3, 1, -1],
  treble: [0, 0, 0, 0, 1, 3, 5, 7],
  loudness: [6, 4, 0, -1, 0, 1, 4, 6],
} as const satisfies Record<string, readonly number[]>;
export const EQ_PRESET_NAMES = [...Object.keys(EQ_PRESETS), 'custom'] as EqPreset[];
export type EqPreset = keyof typeof EQ_PRESETS | 'custom';

export interface Settings {
  shuffle: boolean;
  repeat: Repeat;
  rate: number;
  visual: Visual;
  theme: Theme;
  look: Look;
  fontPx: number;
  /** How strongly the art reacts to the music. */
  intensity: Intensity;
  /** A blurred wash of the cover's colours behind the glyphs. */
  glow: boolean;
  /** Seconds added to the playback position when following lyrics (positive shows them earlier). */
  lyricOffset: number;
  /** Show artist, lyrics and letter count over the art. */
  showInfo: boolean;
  alwaysOnTop: boolean;
  /** Look up missing lyrics on LRCLIB. Off by default: it sends track details to that service. */
  onlineLyrics: boolean;
  eqPreset: EqPreset;
  /** Gain in dB for each of EQ_BANDS. */
  eqGains: number[];
  crossfade: number;
  clipSeconds: number;
  /** Bring back the last track, paused where it stopped, when the app starts. */
  resumeOnLaunch: boolean;
  /** Save lyrics alongside tracks fetched from online search. */
  fetchLyrics: boolean;
  /** Ask GitHub for a newer version each time the app starts. */
  autoUpdate: boolean;
  /** The setup guide has been seen (or skipped). */
  setupDone: boolean;
}

export interface QueueItem {
  path: string;
  title: string;
  artist: string;
  duration: number;
}

export interface Session {
  queue: QueueItem[];
  current: number;
  position: number;
}

const SETTINGS_KEY = 'ascii-music.settings';
const SESSION_KEY = 'ascii-music.session';

const DEFAULTS: Settings = {
  shuffle: false,
  repeat: 'off',
  rate: 1,
  visual: 'radial',
  theme: 'cover',
  look: 'terminal',
  fontPx: 9,
  intensity: 'normal',
  glow: false,
  lyricOffset: 0,
  showInfo: true,
  alwaysOnTop: false,
  onlineLyrics: false,
  eqPreset: 'flat',
  eqGains: [...EQ_PRESETS.flat],
  crossfade: 0,
  clipSeconds: 10,
  resumeOnLaunch: true,
  fetchLyrics: true,
  autoUpdate: true,
  setupDone: false,
};

export const defaultSettings = (): Settings => ({ ...DEFAULTS, eqGains: [...DEFAULTS.eqGains] });

function read(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}

const oneOf = <T>(list: readonly T[], value: unknown, fallback: T): T =>
  list.includes(value as T) ? (value as T) : fallback;

export function loadSettings(): Settings {
  const raw = (read(SETTINGS_KEY) ?? {}) as Partial<Record<keyof Settings, unknown>>;
  const bool = (key: keyof Settings) => (typeof raw[key] === 'boolean' ? (raw[key] as boolean) : (DEFAULTS[key] as boolean));
  const fontPx = Number(raw.fontPx);
  const lyricOffset = Number(raw.lyricOffset);
  return {
    shuffle: bool('shuffle'),
    repeat: oneOf(REPEATS, raw.repeat, DEFAULTS.repeat),
    rate: oneOf<number>(RATES, raw.rate, DEFAULTS.rate),
    visual: oneOf(VISUALS, raw.visual, DEFAULTS.visual),
    theme: oneOf(Object.keys(THEMES) as Theme[], raw.theme, DEFAULTS.theme),
    look: oneOf(LOOKS, raw.look, DEFAULTS.look),
    fontPx: fontPx >= FONT_MIN && fontPx <= FONT_MAX ? fontPx : DEFAULTS.fontPx,
    intensity: oneOf(Object.keys(INTENSITIES) as Intensity[], raw.intensity, DEFAULTS.intensity),
    glow: bool('glow'),
    lyricOffset: Math.abs(lyricOffset) <= 10 ? Math.round(lyricOffset * 10) / 10 : 0,
    showInfo: bool('showInfo'),
    alwaysOnTop: bool('alwaysOnTop'),
    onlineLyrics: bool('onlineLyrics'),
    eqPreset: oneOf(EQ_PRESET_NAMES, raw.eqPreset, DEFAULTS.eqPreset),
    eqGains: EQ_BANDS.map((_, n) => {
      const gain = Math.round(Number(Array.isArray(raw.eqGains) ? raw.eqGains[n] : 0)) || 0;
      return Math.max(-EQ_MAX_DB, Math.min(EQ_MAX_DB, gain));
    }),
    crossfade: oneOf<number>(CROSSFADES, raw.crossfade, DEFAULTS.crossfade),
    clipSeconds: oneOf<number>(CLIP_LENGTHS, raw.clipSeconds, DEFAULTS.clipSeconds),
    resumeOnLaunch: bool('resumeOnLaunch'),
    fetchLyrics: bool('fetchLyrics'),
    autoUpdate: bool('autoUpdate'),
    setupDone: bool('setupDone'),
  };
}

export function saveSettings(settings: Settings): void {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

export function loadSession(): Session {
  const raw = read(SESSION_KEY) as Partial<Session> | null;
  const queue = queueItems(raw?.queue);
  const current = Number(raw?.current);
  return {
    queue,
    current: Number.isInteger(current) && current >= 0 && current < queue.length ? current : -1,
    position: Math.max(0, Number(raw?.position) || 0),
  };
}

const PLAYLISTS_KEY = 'ascii-music.playlists';

function queueItems(list: unknown): QueueItem[] {
  const items: QueueItem[] = [];
  if (!Array.isArray(list)) return items;
  for (const item of list as Partial<QueueItem>[]) {
    if (typeof item?.path !== 'string') continue;
    items.push({
      path: item.path,
      title: typeof item.title === 'string' ? item.title : item.path,
      artist: typeof item.artist === 'string' ? item.artist : '',
      duration: Number(item.duration) || 0,
    });
  }
  return items;
}

/** Saved queues by name, in the order they were saved. */
export function loadPlaylists(): Map<string, QueueItem[]> {
  const raw = read(PLAYLISTS_KEY);
  const playlists = new Map<string, QueueItem[]>();
  if (raw && typeof raw === 'object') {
    for (const [name, list] of Object.entries(raw as Record<string, unknown>)) playlists.set(name, queueItems(list));
  }
  return playlists;
}

export function savePlaylists(playlists: Map<string, QueueItem[]>): void {
  localStorage.setItem(PLAYLISTS_KEY, JSON.stringify(Object.fromEntries(playlists)));
}

export function saveSession(session: Session): void {
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}
