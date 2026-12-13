/**
 * Builds the dashboard into dist/: the Svelte app and its styles bundled and minified by esbuild
 * (app.js, app.css), and index.html. Run with `npm run build` (Node runs this TypeScript directly).
 */
import { copyFileSync, mkdirSync } from 'node:fs';
import { build } from 'esbuild';
import sveltePlugin from 'esbuild-svelte';

const here = new URL('.', import.meta.url).pathname;
mkdirSync(`${here}dist`, { recursive: true });
await build({
  entryPoints: [`${here}src/main.ts`],
  bundle: true,
  minify: true,
  format: 'esm',
  target: 'es2022',
  outdir: `${here}dist`,
  entryNames: 'app',
  // Svelte's own exports for the browser build.
  mainFields: ['svelte', 'browser', 'module', 'main'],
  conditions: ['svelte', 'browser'],
  plugins: [sveltePlugin({ compilerOptions: { css: 'external' } })],
  logLevel: 'warning',
});
copyFileSync(`${here}index.html`, `${here}dist/index.html`);
