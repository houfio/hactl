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
  logLevel: 'warning',
  plugins: [precompile.esbuild()]
});
