export interface Cover {
  mime: string;
  bytes: Uint8Array;
}

export interface TrackInfo {
  path: string;
  title: string;
  artist: string;
  album: string;
  /** Seconds; 0 when unknown. */
  duration: number;
  cover: Cover | null;
  /** Lyrics from a sidecar .lrc file or embedded tags: LRC when timed, otherwise plain text. */
  lrc: string | null;
  /** Word-timed lyrics from a sidecar .ttml file. Preferred over `lrc` when present. */
  ttml: string | null;
}

export interface AudioData {
  mime: string;
  bytes: Uint8Array;
}

export interface LyricsQuery {
  path: string;
  title: string;
  artist: string;
  album: string;
  duration: number;
}

/** A track found online, before it has been fetched. */
export interface OnlineTrack {
  /** Where the track was found: a Spotify or YouTube link. */
  url: string;
  title: string;
  /** Artists, joined with ", ". */
  artist: string;
  album: string;
  duration: number;
  /** Square cover image to embed, or '' to keep the video's thumbnail. */
  cover: string;
  /** The YouTube video to take the audio from; '' for a Spotify track that still has to be matched. */
  videoId: string;
}

/** A Spotify album or playlist: its name and tracks. */
export interface OnlineList {
  name: string;
  tracks: OnlineTrack[];
}

/** Folders the user has chosen. Kept by the main process, which is the only side that picks them. */
export interface Folders {
  /** Loaded into the queue at startup; '' when none is set. */
  music: string;
  /** Where fetched tracks are saved. Defaults to Music/ascii-music. */
  download: string;
}

/** A track in the music folder, as the library lists it: tags only, no cover. */
export interface LibraryTrack {
  path: string;
  title: string;
  artist: string;
  /** The album's artist when tagged, otherwise the track's. */
  albumArtist: string;
  album: string;
  duration: number;
  /** Track number on the album; 0 when untagged. */
  no: number;
}

/** One line of a playlist: enough to show it before the file is read. */
export interface PlaylistEntry {
  path: string;
  title: string;
  artist: string;
  duration: number;
}

export interface ImportedPlaylist {
  name: string;
  entries: PlaylistEntry[];
}

/** What a saved file is, which decides the folder and file types the save dialog offers. */
export type SaveKind = 'png' | 'clip';

/** Whether the programs that online fetch and GIF export rely on were found. */
export interface Tools {
  ytDlp: boolean;
  ffmpeg: boolean;
}

/** Where an update check stands. */
export interface UpdateState {
  /**
   * idle: not asked yet. none: this is the newest. available: a newer one is out but has to be
   * installed by hand. ready: downloaded, installs when the app closes. unavailable: this copy
   * cannot update itself (see note).
   */
  phase: 'idle' | 'checking' | 'none' | 'available' | 'downloading' | 'ready' | 'error' | 'unavailable';
  /** The newer version, once one is known. */
  version: string;
  /** Download progress, 0 to 100. */
  percent: number;
  /** Why it failed or cannot work; '' otherwise. */
  note: string;
}

export interface AppInfo {
  version: string;
  electron: string;
  chrome: string;
  platform: string;
}

/** Exposed to the renderer as `window.api`. */
export interface Api {
  openFiles(): Promise<string[]>;
  openFolder(): Promise<string[]>;
  /** Audio files passed on the command line / "Open with". */
  initialPaths(): Promise<string[]>;
  /** Keeps audio files, replaces folders with the audio files inside them. */
  expandPaths(paths: string[]): Promise<string[]>;
  readTrack(path: string): Promise<TrackInfo>;
  readAudio(path: string): Promise<AudioData>;
  pathForFile(file: File): string;
  /**
   * Looks up lyrics on LRCLIB (sends title, artist, album and duration). Cached on disk.
   * Resolves to LRC when the service has timing, otherwise to plain text.
   */
  fetchLyrics(query: LyricsQuery): Promise<string | null>;
  /**
   * Typed text searches YouTube Music for songs; a Spotify track, album or playlist link lists
   * its tracks; a YouTube link gives that video.
   */
  searchOnline(query: string): Promise<OnlineTrack[]>;
  /**
   * Fetches the track into Music/ascii-music as a tagged MP3 with cover and, when there are
   * lyrics, an .lrc beside it. With `folder`, into a folder of that name inside the download
   * folder (a playlist's own folder). Resolves to the audio file's path.
   */
  downloadOnline(track: OnlineTrack, withLyrics: boolean, folder?: string): Promise<string>;
  /**
   * Writes `<name>.m3u` into the playlist's folder inside the download folder, listing the
   * entries. Resolves to that folder.
   */
  savePlaylistFile(name: string, entries: PlaylistEntry[]): Promise<string>;
  folders(): Promise<Folders>;
  /** Asks for a folder and remembers it. Resolves to the new folders, or null if cancelled. */
  chooseFolder(which: keyof Folders): Promise<Folders | null>;
  /** Deletes every cached online lyric. */
  clearLyricsCache(): Promise<void>;
  /**
   * Asks where to save, then writes the file. A clip arrives as WebM; choosing .gif in the
   * dialog converts it (needs ffmpeg). Resolves to the saved path, or null if cancelled.
   */
  saveFile(bytes: Uint8Array, suggestedName: string, kind: SaveKind): Promise<string | null>;
  /** Asks for an .m3u file and reads the audio files it lists that still exist. Null if cancelled. */
  importM3u(): Promise<ImportedPlaylist | null>;
  /** Asks where to save, then writes the playlist as .m3u. Null if cancelled. */
  exportM3u(name: string, entries: PlaylistEntry[]): Promise<string | null>;
  /** Tags of every track in the music folder. Cached on disk, so only new or changed files are read. */
  scanLibrary(): Promise<LibraryTrack[]>;
  checkTools(): Promise<Tools>;
  /**
   * Downloads yt-dlp and ffmpeg into the app's own folder if this computer has none (official
   * release builds, checked against their published checksums). With `update`, also refreshes
   * the app's own yt-dlp. Resolves to what is available afterwards.
   */
  installTools(update: boolean): Promise<Tools>;
  /** Called with a line saying how the install is going; '' when it is done. */
  onToolsProgress(listener: (text: string) => void): void;
  /** A public Spotify playlist or album link as a named list of tracks. */
  listOnline(link: string): Promise<OnlineList>;
  appInfo(): Promise<AppInfo>;
  /** Looks for a newer release on GitHub; downloads it where the app can update itself. */
  checkForUpdates(): Promise<UpdateState>;
  updateState(): Promise<UpdateState>;
  /** Called whenever the update check moves on. */
  onUpdateState(listener: (state: UpdateState) => void): void;
  /** Closes the app and installs a downloaded update. */
  installUpdate(): Promise<void>;
  copyText(text: string): Promise<void>;
  setMini(on: boolean): Promise<void>;
  /** Resolves to whether the window is now on top (mini mode keeps it there regardless). */
  setAlwaysOnTop(on: boolean): Promise<boolean>;
}
