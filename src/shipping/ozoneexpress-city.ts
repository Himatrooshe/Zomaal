import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';

const LIST = 'GET /shipping/ozoneexpress/cities';

/**
 * OzoneExpress takes a city ID, not a name. Returns the ID for an ID or an
 * exact name from its list; anything else is refused rather than guessed.
 */
export function findOzoneExpressCityId(catalog: unknown, city: string): string {
  const cities = readCities(catalog);
  if (cities.length === 0) {
    throw new ServiceUnavailableException(
      'The OzoneExpress city list could not be read. Try again later',
    );
  }
  const wanted = city.trim();
  if (cities.some(({ id }) => id === wanted)) return wanted;

  const name = comparable(wanted);
  const matches = cities.filter((entry) => comparable(entry.name) === name);
  if (matches.length === 1) return matches[0].id;
  throw new BadRequestException(
    matches.length > 1
      ? `OzoneExpress has several cities named "${wanted}". Choose one from ${LIST} and send its ID as destinationCity`
      : `"${wanted}" is not in the OzoneExpress city list. Choose a city from ${LIST} and send its ID as destinationCity`,
  );
}

/** The list arrives as an array or as `{ CITIES: { "<id>": { ID, NAME } } }`. */
function readCities(catalog: unknown): { id: string; name: string }[] {
  const list =
    (catalog as { CITIES?: unknown } | null | undefined)?.CITIES ?? catalog;
  if (!list || typeof list !== 'object') return [];
  return Object.values(list as Record<string, unknown>).flatMap((value) => {
    const { ID, NAME } = (value ?? {}) as { ID?: unknown; NAME?: unknown };
    return (typeof ID === 'string' || typeof ID === 'number') &&
      typeof NAME === 'string'
      ? [{ id: String(ID).trim(), name: NAME }]
      : [];
  });
}

function comparable(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();
}
