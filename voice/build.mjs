// One file with everything in it: the library alone is 150 MB, too much for the Pi's image and slow to load there.
import { build } from 'esbuild';

await build({
  entryPoints: ['main.ts'],
  outfile: 'dist/voice.mjs',
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  minify: true,
  keepNames: true,
  legalComments: 'linked',
  // What some packages still load the old way.
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  // The library also knows another runtime, whose modules Node does not have and never asks for.
  plugins: [
    {
      name: 'no-bun',
      setup(b) {
        b.onResolve({ filter: /^bun:/ }, ({ path }) => ({ path, namespace: 'no-bun' }));
        b.onLoad({ filter: /.*/, namespace: 'no-bun' }, () => ({ contents: 'export const Database = undefined, constants = undefined;' }));
      },
    },
  ],
  logLevel: 'warning',
});
