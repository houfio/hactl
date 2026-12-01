import { UsageError } from './errors.ts';

interface Input extends NodeJS.ReadableStream {
  readonly isTTY?: boolean;
  setRawMode?: (mode: boolean) => unknown;
}

/** Reads the token from a hidden prompt on a terminal, otherwise all of standard input. */
export async function readTokenInput(
  stdin: Input,
  prompt: { write: (text: string) => unknown }
): Promise<string> {
  if (stdin.isTTY === true && stdin.setRawMode !== undefined) {
    return readHidden(stdin, prompt);
  }
  let data = '';
  stdin.setEncoding('utf8');
  for await (const chunk of stdin) {
    data += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
  }
  return data;
}

function readHidden(stdin: Input, prompt: { write: (text: string) => unknown }): Promise<string> {
  return new Promise((resolve, reject) => {
    let value = '';
    prompt.write('Token (input hidden): ');
    stdin.setRawMode?.(true);
    stdin.setEncoding('utf8');
    const finish = (error?: Error) => {
      stdin.removeListener('data', onData);
      stdin.setRawMode?.(false);
      stdin.pause();
      prompt.write('\n');
      if (error === undefined) {
        resolve(value);
      } else {
        reject(error);
      }
    };
    const onData = (chunk: string | Buffer) => {
      for (const char of typeof chunk === 'string' ? chunk : chunk.toString('utf8')) {
        if (char === '\r' || char === '\n' || char === '\u0004') {
          finish();
          return;
        }
        if (char === '\u0003') {
          finish(new UsageError('cancelled', 'Run the command again to store the token.'));
          return;
        }
        value = char === '\u007f' || char === '\b' ? value.slice(0, -1) : value + char;
      }
    };
    stdin.on('data', onData);
    stdin.resume();
  });
}
