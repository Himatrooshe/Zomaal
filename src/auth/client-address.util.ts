import { isIPv4, isIPv6 } from 'node:net';

/**
 * One counting key per client. An IPv6 customer owns a whole /64 and can pick
 * a new address in it for every request, so only that prefix counts.
 */
export function clientAddressKey(address: string | undefined): string {
  const value = (address ?? '').split('%')[0].toLowerCase();
  if (isIPv4(value)) return value;
  if (!isIPv6(value)) return 'unknown';
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(value);
  if (mapped) return mapped[1];

  const [head, tail] = value.split('::');
  const groups = head ? head.split(':') : [];
  if (tail !== undefined) {
    const rest = tail ? tail.split(':') : [];
    // A trailing IPv4 part takes the room of two groups.
    const size = rest.length + (rest.at(-1)?.includes('.') ? 1 : 0);
    while (groups.length + size < 8) groups.push('0');
    groups.push(...rest);
  }
  const prefix = groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ''));
  return `${prefix.join(':')}::/64`;
}
