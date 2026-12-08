import { BadRequestException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import {
  getCountries,
  getCountryCallingCode,
  parsePhoneNumberFromString,
  type CountryCode,
} from 'libphonenumber-js';

/** Countries new accounts can register with when OTP_ALLOWED_COUNTRIES is unset. */
export const DEFAULT_ALLOWED_PHONE_COUNTRIES: readonly CountryCode[] = ['MA'];

export function isKnownCountry(code: string): code is CountryCode {
  return (getCountries() as string[]).includes(code);
}

/** Comma-separated ISO codes; unknown codes are dropped. */
export function parseCountryList(value: string | undefined): Set<CountryCode> {
  return new Set(
    (value ?? '')
      .split(',')
      .map((code) => code.trim().toUpperCase())
      .filter(isKnownCountry),
  );
}

/**
 * Countries a phone number may belong to when it is newly attached to an
 * account (sign-up, phone change, staff creation). Existing accounts are not
 * re-checked, so a merchant who registered before the restriction keeps
 * signing in.
 */
export function allowedPhoneCountries(
  configService: Pick<ConfigService, 'get'>,
): Set<CountryCode> {
  const configured = parseCountryList(
    configService.get<string>('OTP_ALLOWED_COUNTRIES'),
  );
  return configured.size > 0
    ? configured
    : new Set(DEFAULT_ALLOWED_PHONE_COUNTRIES);
}

export function isPhoneCountryAllowed(
  phone: string,
  allowed: ReadonlySet<CountryCode>,
): boolean {
  const parsed = parsePhoneNumberFromString(phone);
  if (!parsed) return false;
  if (parsed.country) return allowed.has(parsed.country);
  // Shared calling codes (+212 is Morocco and Western Sahara) do not always
  // resolve to one country; fall back to the calling code itself.
  return [...allowed].some(
    (code) => getCountryCallingCode(code) === parsed.countryCallingCode,
  );
}

export function assertPhoneCountryAllowed(
  phone: string,
  allowed: ReadonlySet<CountryCode>,
): void {
  if (!isPhoneCountryAllowed(phone, allowed)) {
    throw new BadRequestException(unsupportedPhoneCountryMessage(allowed));
  }
}

export function unsupportedPhoneCountryMessage(
  allowed: ReadonlySet<CountryCode>,
): string {
  const names = new Intl.DisplayNames(['en'], { type: 'region' });
  const list = [...allowed]
    .map((code) => names.of(code) ?? code)
    .sort((a, b) => a.localeCompare(b, 'en'));
  return `Only phone numbers from ${list.join(', ')} are supported`;
}
