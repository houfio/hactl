#!/usr/bin/env node
import { run, type StricliProcess } from '@stricli/core';
import { app } from './app.ts';
import { buildProcessContext } from './context.ts';

// A reader that closes the pipe early (e.g. `| head`) only drops the rest of the output; the command still finishes.
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EPIPE') {
      throw error;
    }
  });
}

/** Lets stricli set the real process exit code. */
const stricliProcess: StricliProcess = {
  stdout: process.stdout,
  stderr: process.stderr,
  env: process.env,
  get exitCode() {
    return process.exitCode ?? null;
  },
  set exitCode(code) {
    process.exitCode = code;
  }
};

await run(app, process.argv.slice(2), { ...buildProcessContext(), process: stricliProcess });
// A WebSocket whose peer stopped answering stays open after close() and would keep the process alive.
process.stdout.write('', () => setTimeout(() => process.exit(), 1000).unref());
