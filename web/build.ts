/**
 * Builds the dashboard into dist/: the Svelte app and its styles bundled and minified by esbuild
 * (app.js, app.css), and index.html asking for them with a fingerprint of their content. Run with `npm run build` (Node runs this TypeScript directly).
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
// The page asks for app.js and app.css with a fingerprint of their content: a browser or a proxy
// holding an older copy cannot pair it with this page (an old app.js on the new page drew nothing).
const fingerprint = createHash('sha256').update(readFileSync(`${here}dist/app.js`)).update(readFileSync(`${here}dist/app.css`)).digest('hex').slice(0, 10);
const page = readFileSync(`${here}index.html`, 'utf8').replace('href="app.css"', `href="app.css?v=${fingerprint}"`).replace('src="app.js"', `src="app.js?v=${fingerprint}"`);
if (!page.includes(fingerprint)) throw new Error('index.html: app.js and app.css not found');
writeFileSync(`${here}dist/index.html`, page);
