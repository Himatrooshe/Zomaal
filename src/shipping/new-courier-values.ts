import { Prisma } from '@prisma/client';

type Value = Record<string, unknown>;

export function asRecord(value: unknown): Value {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Value)
    : {};
}

/** First non-empty value among keys; dotted keys read nested objects too. */
export function pick(source: Value, ...keys: string[]): unknown {
  for (const key of keys) {
    let value: unknown = source[key];
    if (value === undefined && key.includes('.')) {
      value = key
        .split('.')
        .reduce<unknown>((current, part) => asRecord(current)[part], source);
    }
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return undefined;
}

export function text(value: unknown, max = 255): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'object') {
    const named = asRecord(value).name ?? asRecord(value).label;
    return typeof named === 'string'
      ? named.trim().slice(0, max) || null
      : null;
  }
  if (
    typeof value !== 'string' &&
    typeof value !== 'number' &&
    typeof value !== 'boolean'
  ) {
    return null;
  }
  const result = String(value).trim();
  return result ? result.slice(0, max) : null;
}

export function money(value: unknown): Prisma.Decimal | null {
  if (value === undefined || value === null || value === '') return null;
  const normalized =
    typeof value === 'string' ? value.replace(',', '.').trim() : value;
  try {
    const decimal = new Prisma.Decimal(normalized as string | number);
    return decimal.isFinite() ? decimal.toDecimalPlaces(4) : null;
  } catch {
    return null;
  }
}

export function instant(value: unknown): Date | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}
