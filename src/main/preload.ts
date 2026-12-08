import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { Api } from '../shared/types';

const api: Api = {
  openFiles: () => ipcRenderer.invoke('open-files'),
  openFolder: () => ipcRenderer.invoke('open-folder'),
  initialPaths: () => ipcRenderer.invoke('initial-paths'),
  expandPaths: (paths) => ipcRenderer.invoke('expand-paths', paths),
  readTrack: (path) => ipcRenderer.invoke('read-track', path),
  readAudio: (path) => ipcRenderer.invoke('read-audio', path),
  pathForFile: (file) => webUtils.getPathForFile(file),
  fetchLyrics: (query) => ipcRenderer.invoke('fetch-lyrics', query),
  searchOnline: (query) => ipcRenderer.invoke('search-online', query),
  downloadOnline: (track, withLyrics, folder) => ipcRenderer.invoke('download-online', track, withLyrics, folder),
  savePlaylistFile: (name, entries) => ipcRenderer.invoke('save-playlist-file', name, entries),
  appInfo: () => ipcRenderer.invoke('app-info'),
  checkForUpdates: () => ipcRenderer.invoke('check-updates'),
  updateState: () => ipcRenderer.invoke('update-state'),
  onUpdateState: (listener) => void ipcRenderer.on('update-state', (_event, state) => listener(state)),
  installUpdate: () => ipcRenderer.invoke('install-update'),
  folders: () => ipcRenderer.invoke('folders'),
  chooseFolder: (which) => ipcRenderer.invoke('choose-folder', which),

  clearLyricsCache: () => ipcRenderer.invoke('clear-lyrics-cache'),
  saveFile: (bytes, suggestedName, kind) => ipcRenderer.invoke('save-file', bytes, suggestedName, kind),
  importM3u: () => ipcRenderer.invoke('import-m3u'),
  exportM3u: (name, entries) => ipcRenderer.invoke('export-m3u', name, entries),
  scanLibrary: () => ipcRenderer.invoke('scan-library'),
  checkTools: () => ipcRenderer.invoke('check-tools'),
  installTools: (update) => ipcRenderer.invoke('install-tools', update),
  onToolsProgress: (listener) => void ipcRenderer.on('tools-progress', (_event, text: string) => listener(text)),
  listOnline: (link) => ipcRenderer.invoke('list-online', link),
  copyText: (text) => ipcRenderer.invoke('copy-text', text),
  setMini: (on) => ipcRenderer.invoke('set-mini', on),
  setAlwaysOnTop: (on) => ipcRenderer.invoke('set-always-on-top', on),
};

contextBridge.exposeInMainWorld('api', api);
