import { isIP } from 'node:net';

export type TrustProxySetting = false | number | string[];

const NAMED_RANGES = new Set(['loopback', 'linklocal', 'uniquelocal']);
const MAX_HOPS = 10;

/**
 * Parses TRUST_PROXY for Express' `trust proxy` setting.
 *
 *  - empty / `false` / `0`: ignore X-Forwarded-* (default)
 *  - a number: how many proxies sit in front of the app
 *  - a comma-separated list of IPs, CIDR ranges or loopback, linklocal,
 *    uniquelocal: the proxies to trust
 *
 * `true` is refused: it trusts whatever X-Forwarded-For the client sends, so
 * anyone could choose their own IP address.
 */
export function parseTrustProxy(value: unknown): TrustProxySetting {
  const raw =
    typeof value === 'string' || typeof value === 'number'
      ? String(value).trim()
      : '';
  if (!raw || raw.toLowerCase() === 'false') return false;

  if (/^\d+$/.test(raw)) {
    const hops = Number(raw);
    if (hops > MAX_HOPS) throw new Error(trustProxyError());
    return hops === 0 ? false : hops;
  }

  const entries = raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (entries.length === 0 || !entries.every(isTrustedRange)) {
    throw new Error(trustProxyError());
  }
  return entries;
}

function isTrustedRange(entry: string): boolean {
  if (NAMED_RANGES.has(entry)) return true;
  const [address, prefix, ...rest] = entry.split('/');
  const version = isIP(address);
  if (!version || rest.length > 0) return false;
  if (prefix === undefined) return true;
  return (
    /^\d{1,3}$/.test(prefix) &&
    Number(prefix) >= 1 &&
    Number(prefix) <= (version === 4 ? 32 : 128)
  );
}

function trustProxyError(): string {
  return `TRUST_PROXY must be false, a number of proxies up to ${MAX_HOPS}, or a comma-separated list of IPs, CIDR ranges, loopback, linklocal or uniquelocal`;
}
