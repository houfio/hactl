import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseTar, tarBytes, TarError } from '../../src/ha/tar.ts';

const file = (path: string, content: string) => ({ path, bytes: Buffer.from(content) });

test('a written archive parses back to the same files', () => {
  const files = [file('a.py', 'x'), file('sub/dir/b.py', 'yy\n'), file('empty.py', '')];
  assert.deepEqual(parseTar(tarBytes(files)), files);
});

test('paths over 100 bytes round-trip through a longname record', () => {
  const long = `${'d'.repeat(60)}/${'f'.repeat(60)}.py`;
  const files = [file(long, 'content'), file('plain.py', 'x')];
  assert.deepEqual(parseTar(tarBytes(files)), files);
});

test('non-utf8 bytes survive the round trip', () => {
  const bytes = Buffer.from([0x00, 0xff, 0x80, 0x61]);
  assert.deepEqual(parseTar(tarBytes([{ path: 'bin.py', bytes }]))[0]?.bytes, bytes);
});

function patchHeader(archive: Buffer, offset: number, value: number): Buffer {
  const patched = Buffer.from(archive);
  patched[offset] = value;
  patched.fill(0x20, 148, 156);
  let sum = 0;
  for (const byte of patched.subarray(0, 512)) sum += byte;
  patched.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'latin1');
  return patched;
}

for (const [type, name] of [
  [0x31, 'hard link'],
  [0x32, 'symlink'],
  [0x78, 'pax header'],
  [0x67, 'pax global header'],
  [0x34, 'device']
] as const) {
  test(`a ${name} entry is refused`, () => {
    assert.throws(
      () => parseTar(patchHeader(tarBytes([file('a.py', 'x')]), 156, type)),
      /unsupported tar entry type/
    );
  });
}

test('a broken checksum is refused', () => {
  const archive = Buffer.from(tarBytes([file('a.py', 'x')]));
  archive[10] = 0x7f;
  assert.throws(() => parseTar(archive), TarError);
});

test('an absolute path in an archive is refused', () => {
  const archive = tarBytes([file('tmp/x.py', 'x')]);
  const patched = patchHeader(archive, 0, '/'.charCodeAt(0));
  assert.throws(() => parseTar(patched), /refused archive path/);
});

test('a path escaping the tree is refused', () => {
  const archive = tarBytes([file('a/../x.py', 'x')]);
  assert.throws(() => parseTar(archive), /refused archive path/);
});

test('a duplicate path is refused', () => {
  const entry = tarBytes([file('a.py', 'x')]).subarray(0, 1024);
  const archive = Buffer.concat([entry, entry, Buffer.alloc(1024)]);
  assert.throws(() => parseTar(archive), /duplicate archive path/);
});

test('a truncated archive is refused', () => {
  const archive = tarBytes([file('big.py', 'x'.repeat(2000))]);
  assert.throws(() => parseTar(archive.subarray(0, 700)), /truncated/);
});

test('nonzero data after the end marker is refused', () => {
  const archive = Buffer.concat([
    tarBytes([]),
    tarBytes([file('sneak.py', 'x')]).subarray(0, 1024)
  ]);
  assert.throws(() => parseTar(archive), /after the tar end-of-archive/);
});
