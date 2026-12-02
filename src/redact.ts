const secretKey = /token$|password|secret|passcode|pairing|discriminator/i;
const secretParameter = /([?&](?:token|authSig)=)[^&#\s]+/g;
const hidden = 'REDACTED';

/** Replaces credentials in data from HA: values under credential keys, and tokens in URLs. */
export function redact(value: unknown): unknown {
  if (typeof value === 'string') {
    return value.replace(secretParameter, `$1${hidden}`);
  }
  if (Array.isArray(value)) {
    return value.map(redact);
  }
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      // Booleans and empty values say whether something is set, not what it is.
      secretKey.test(key) && item !== null && item !== '' && typeof item !== 'boolean'
        ? hidden
        : redact(item)
    ])
  );
}
