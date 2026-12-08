import { build } from 'esbuild';
import { cp, mkdir } from 'node:fs/promises';

const common = { bundle: true, sourcemap: true, logLevel: 'info' };
const node = { ...common, platform: 'node', format: 'cjs', target: 'node20' };

await mkdir('dist/renderer', { recursive: true });

await Promise.all([
  build({
    ...node,
    entryPoints: ['src/main/main.ts'],
    outfile: 'dist/main.js',
    // music-metadata is ESM-only: keep it external and load it with import().
    external: ['electron', 'music-metadata', 'electron-updater'],
  }),
  build({
    ...node,
    entryPoints: ['src/main/preload.ts'],
    outfile: 'dist/preload.js',
    external: ['electron'],
  }),
  build({
    ...common,
    entryPoints: ['src/renderer/app.ts'],
    outfile: 'dist/renderer/app.js',
    platform: 'browser',
    format: 'iife',
    target: 'chrome120',
  }),
  cp('src/renderer/index.html', 'dist/renderer/index.html'),
  cp('src/renderer/style.css', 'dist/renderer/style.css'),
  cp('build/icon.png', 'dist/icon.png'),
]);
