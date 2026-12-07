import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseTar, tarBytes, TarError } from '../src/tar.ts';

const file = (path: string, content: string) => ({ path, bytes: Buffer.from(content) });

test('a written archive parses back to the same files', () => {
  const files = [file('a.py', 'x'), file('sub/dir/b.py', 'yy\n'), file('empty.py', '')];
  assert.deepEqual(
    parseTar(tarBytes(files)),
    files.map(({ path, bytes }) => ({ path, bytes: Buffer.from(bytes) }))
  );
});

test('paths over 100 bytes round-trip through a longname record', () => {
  const long = `${'d'.repeat(60)}/${'f'.repeat(60)}.py`;
  const files = [file(long, 'content'), file('plain.py', 'x')];
  const archive = tarBytes(files);
  assert.deepEqual(
    parseTar(archive).map((entry) => entry.path),
    [long, 'plain.py']
  );
  assert.deepEqual(parseTar(archive)[0]?.bytes.toString(), 'content');
});

test('non-utf8 bytes survive the round trip', () => {
  const bytes = Buffer.from([0x00, 0xff, 0x80, 0x61]);
  assert.deepEqual(parseTar(tarBytes([{ path: 'bin.py', bytes }]))[0]?.bytes, bytes);
});

/** Re-flags the first entry's type byte and fixes its checksum, like a hostile archive. */
function retype(archive: Buffer, typeflag: number): Buffer {
  const patched = Buffer.from(archive);
  patched[156] = typeflag;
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
      () => parseTar(retype(tarBytes([file('a.py', 'x')]), type)),
      /unsupported tar entry type/
    );
  });
}

test('a broken checksum is refused', () => {
  const archive = Buffer.from(tarBytes([file('a.py', 'x')]));
  archive[10] = 0x7f;
  assert.throws(() => parseTar(archive), TarError);
});

test('a directory entry is ignored', () => {
  assert.equal(parseTar(retype(tarBytes([file('a/b.py', 'x')]), 0x35)).length, 0);
});

test('an absolute path in an archive is refused', () => {
  const archive = tarBytes([file('tmp/x.py', 'x')]);
  const patched = Buffer.from(archive);
  patched[0] = '/'.charCodeAt(0);
  patched.fill(0x20, 148, 156);
  let sum = 0;
  for (const byte of patched.subarray(0, 512)) sum += byte;
  patched.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'latin1');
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

test('an empty archive parses to no files', () => {
  assert.deepEqual(parseTar(tarBytes([])), []);
});
