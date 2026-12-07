import { fileURLToPath } from 'node:url';
import { precompile } from '@ark/aot/unplugin';
import { build } from 'esbuild';

await build({
  entryPoints: ['src/cli.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node26',
  outfile: 'dist/cli.js',
  conditions: ['production'],
  // yaml's node export is CJS and calls require('process'), which breaks esbuild's ESM bundle.
  alias: {
    yaml: fileURLToPath(new URL('../node_modules/yaml/browser/index.js', import.meta.url))
  },
  logLevel: 'warning',
  plugins: [precompile.esbuild()]
});
