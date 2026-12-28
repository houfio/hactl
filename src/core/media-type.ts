const isMedia = /^(image|video|audio)\/[\w.+-]+$/;
const isPlaylist = /mpegurl|dash\+xml/;
const isPage = /^\s*<(!doctype html|html)/i;

/** Bytes needed to recognise every format below. */
export const sniffLength = 64;

export const mediaType = (header: string | null) =>
  header?.split(';')[0]!.trim().toLowerCase() ?? '';

/** A stream has no end, or only lists the parts of a recording. */
export const isStream = (type: string) => type.startsWith('multipart/') || isPlaylist.test(type);

function boxType(brand: string) {
  if (/^avi[fs]$/.test(brand)) return 'image/avif';
  if (/^(hei[cxms]|he[iv][cx]|mif1|msf1)$/.test(brand)) return 'image/heic';
  if (brand === 'qt  ') return 'video/quicktime';
  return /^M4[AB] $/.test(brand) ? 'audio/mp4' : 'video/mp4';
}

function signature(head: string) {
  if (head.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (/^GIF8[79]a/.test(head)) return 'image/gif';
  if (/^RIFF[^]{4}WEBP/.test(head)) return 'image/webp';
  return head.slice(4, 8) === 'ftyp' ? boxType(head.slice(8, 12)) : undefined;
}

/** The type a file really has, since names and labels can be wrong. Undefined if it is no media. */
export function fileType(start: Uint8Array, declared: string): string | 'stream' | undefined {
  const head = Buffer.from(start.subarray(0, sniffLength)).toString('latin1');
  const known = signature(head);
  if (known !== undefined) return known;
  if (isStream(declared) || head.startsWith('#EXTM3U')) return 'stream';
  return isMedia.test(declared) && !isPage.test(head) ? declared : undefined;
}
