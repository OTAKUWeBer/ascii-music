import { app } from 'electron';
import { autoUpdater } from 'electron-updater';
import type { UpdateState } from '../shared/types';

let state: UpdateState = { phase: 'idle', version: '', percent: 0, note: '' };
let report: (state: UpdateState) => void = () => {};
let wired = false;

function set(change: Partial<UpdateState>): void {
  state = { ...state, note: '', ...change };
  report(state);
}

/** Says why updates cannot work here, or '' when they can. */
function blocked(): string {
  if (!app.isPackaged && !process.env.ASCII_MUSIC_UPDATE_FEED) return 'Updates work in the installed app, not when it is run from source.';
  if (process.platform === 'linux' && app.isPackaged && !process.env.APPIMAGE) return 'Updates work when the app runs as an AppImage.';
  return '';
}

function wire(): void {
  if (wired) return;
  wired = true;
  autoUpdater.logger = null;
  // An unsigned macOS app cannot replace itself, so there it only says a new version is out.
  autoUpdater.autoDownload = process.platform !== 'darwin';
  autoUpdater.autoInstallOnAppQuit = true;
  if (!app.isPackaged && process.env.ASCII_MUSIC_UPDATE_FEED) {
    // For trying the update flow from source against a local folder of release files.
    autoUpdater.forceDevUpdateConfig = true;
    autoUpdater.setFeedURL({ provider: 'generic', url: process.env.ASCII_MUSIC_UPDATE_FEED });
  }
  autoUpdater.on('checking-for-update', () => set({ phase: 'checking' }));
  autoUpdater.on('update-not-available', () => set({ phase: 'none' }));
  autoUpdater.on('update-available', (info) =>
    set({ phase: autoUpdater.autoDownload ? 'downloading' : 'available', version: info.version, percent: 0 }),
  );
  autoUpdater.on('download-progress', (progress) => set({ phase: 'downloading', percent: Math.round(progress.percent) }));
  autoUpdater.on('update-downloaded', (info) => set({ phase: 'ready', version: info.version, percent: 100 }));
  autoUpdater.on('error', (error) => set({ phase: 'error', note: reason(error) }));
}

function reason(error: unknown): string {
  const text = String((error as Error | null)?.message ?? error);
  if (/app-update\.yml|ENOENT/i.test(text)) return 'This build was made without an update source.';
  if (/net::|ENOTFOUND|ETIMEDOUT|ECONNR/i.test(text)) return 'Could not reach the update server. Check the connection.';
  if (/404|latest.*\.yml/i.test(text)) return 'No published release was found.';
  return text.split('\n')[0]!.slice(0, 160);
}

export function onUpdateState(listener: (state: UpdateState) => void): void {
  report = listener;
}

export const updateState = (): UpdateState => state;

/** Asks the release page whether a newer version is out and, where it can, downloads it. */
export async function checkForUpdates(): Promise<UpdateState> {
  const why = blocked();
  if (why) {
    set({ phase: 'unavailable', note: why });
    return state;
  }
  if (state.phase === 'checking' || state.phase === 'downloading' || state.phase === 'ready') return state;
  wire();
  try {
    const result = await autoUpdater.checkForUpdates();
    // A failed download is reported through the error event; keep its promise from going unhandled.
    result?.downloadPromise?.catch(() => {});
  } catch (error) {
    set({ phase: 'error', note: reason(error) });
  }
  return state;
}

/** Closes the app and installs the update that was downloaded. */
export function installUpdate(): void {
  if (state.phase === 'ready') autoUpdater.quitAndInstall();
}
