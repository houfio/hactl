// eslint-disable-next-line no-control-regex -- Control characters in names are exactly what must be refused.
const controlChar = /[\x00-\x1f\x7f]/;

export const validManifestPath = (path: string): boolean =>
  path !== '' &&
  !path.startsWith('/') &&
  !path.split('/').some((part) => part === '' || part === '.' || part === '..') &&
  !controlChar.test(path);

const block = 512;

export class TarError extends Error {}

const octalField = (buffer: Buffer, offset: number, length: number, value: number): void => {
  buffer.write(value.toString(8).padStart(length - 1, '0'), offset, 'latin1');
};

const padding = (size: number): Buffer => Buffer.alloc((block - (size % block)) % block);

function ustarHeader(name: Buffer, size: number, typeflag: number, mtime: number): Buffer {
  const buffer = Buffer.alloc(block);
  name.copy(buffer, 0, 0, Math.min(name.length, 100));
  octalField(buffer, 100, 8, 0o644);
  octalField(buffer, 108, 8, 0);
  octalField(buffer, 116, 8, 0);
  octalField(buffer, 124, 12, size);
  octalField(buffer, 136, 12, mtime);
  buffer.fill(0x20, 148, 156);
  buffer[156] = typeflag;
  buffer.write('ustar\0', 257, 'latin1');
  buffer.write('00', 263, 'latin1');
  let sum = 0;
  for (const byte of buffer) sum += byte;
  buffer.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'latin1');
  return buffer;
}

/** ustar of regular files (mode 0644, uid/gid 0); GNU 'L' records name paths over 100 bytes. */
export function tarBytes(
  files: readonly { readonly path: string; readonly bytes: Buffer }[],
  mtime = 0
): Buffer {
  const parts: Buffer[] = [];
  for (const file of files) {
    const name = Buffer.from(file.path, 'utf8');
    if (name.length > 100) {
      parts.push(
        ustarHeader(Buffer.from('././@LongLink'), name.length, 0x4c, mtime),
        name,
        padding(name.length)
      );
    }
    parts.push(
      ustarHeader(name.subarray(0, 100), file.bytes.length, 0x30, mtime),
      file.bytes,
      padding(file.bytes.length)
    );
  }
  parts.push(Buffer.alloc(2 * block));
  return Buffer.concat(parts);
}

const isZero = (bytes: Uint8Array): boolean => bytes.every((byte) => byte === 0);

function octal(header: Uint8Array, offset: number, length: number, field: string): number {
  let end = offset;
  while (end < offset + length && header[end] !== 0) end++;
  const raw = Buffer.from(header.subarray(offset, end)).toString('latin1').trim();
  if (!/^[0-7]+$/.test(raw)) {
    throw new TarError(`invalid ${field} field in a tar header`);
  }
  return Number.parseInt(raw, 8);
}

/** Legacy tars may sum signed bytes, so both sums are accepted. */
function checksum(header: Uint8Array): boolean {
  const stored = octal(header, 148, 8, 'checksum');
  let unsigned = 0;
  let signed = 0;
  for (let index = 0; index < block; index++) {
    const byte = index >= 148 && index < 156 ? 0x20 : (header[index] as number);
    unsigned += byte;
    signed += byte < 128 ? byte : byte - 256;
  }
  return stored === unsigned || stored === signed;
}

function headerName(header: Uint8Array): string {
  const name = Buffer.from(header.subarray(0, 100)).toString('utf8').split('\0')[0] ?? '';
  const prefix = Buffer.from(header.subarray(345, 500)).toString('utf8').split('\0')[0] ?? '';
  return prefix === '' ? name : `${prefix}/${name}`;
}

export interface TarEntry {
  readonly path: string;
  readonly bytes: Buffer;
}

/** Reads only ustar regular files, ignored dirs and 'L' long names; anything else is refused. */
export function parseTar(archive: Uint8Array): TarEntry[] {
  const entries: TarEntry[] = [];
  const seen = new Set<string>();
  let offset = 0;
  let longName: string | undefined;
  for (;;) {
    if (offset + block > archive.length) {
      if (isZero(archive.subarray(offset))) break;
      throw new TarError('truncated tar archive');
    }
    const head = archive.subarray(offset, offset + block);
    if (isZero(head)) {
      if (!isZero(archive.subarray(offset))) {
        throw new TarError('nonzero data after the tar end-of-archive');
      }
      break;
    }
    if (Buffer.from(head.subarray(257, 262)).toString('latin1') !== 'ustar') {
      throw new TarError('not a ustar archive');
    }
    if (!checksum(head)) {
      throw new TarError('invalid tar header checksum');
    }
    const size = octal(head, 124, 12, 'size');
    const dataStart = offset + block;
    const dataEnd = dataStart + size;
    if (dataEnd > archive.length) {
      throw new TarError('truncated tar archive');
    }
    const data = Buffer.from(archive.subarray(dataStart, dataEnd));
    offset = dataStart + Math.ceil(size / block) * block;
    const type = head[156] as number;
    if (type === 0x4c) {
      longName = data.toString('utf8').replace(/\0+$/, '');
      continue;
    }
    const name = (longName ?? headerName(head)).replace(/^(?:\.\/)+/, '').replace(/\/+$/, '');
    longName = undefined;
    if (type === 0x35) {
      continue;
    }
    if (type !== 0x30 && type !== 0x00) {
      throw new TarError(`unsupported tar entry type ${JSON.stringify(String.fromCharCode(type))}`);
    }
    if (!validManifestPath(name)) {
      throw new TarError(`refused archive path ${JSON.stringify(name)}`);
    }
    if (seen.has(name)) {
      throw new TarError(`duplicate archive path ${JSON.stringify(name)}`);
    }
    seen.add(name);
    entries.push({ path: name, bytes: data });
  }
  return entries;
}
