#!/usr/bin/env node
import { run } from '@stricli/core';
import { app } from './cli/app.ts';
import { buildProcessContext } from './cli/context.ts';

// A reader that closes the pipe early (e.g. `| head`) only drops the rest of the output; the command still finishes.
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EPIPE') {
      throw error;
    }
  });
}

await run(app, process.argv.slice(2), buildProcessContext());
// A WebSocket whose peer stopped answering stays open after close() and would keep the process alive.
process.stdout.write('', () => setTimeout(() => process.exit(), 1000).unref());
