import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  getCountryCallingCode,
  parsePhoneNumberFromString,
  type CountryCode,
} from 'libphonenumber-js';
import type { OtpChannel } from './dto/send-otp.dto';
import {
  allowedPhoneCountries,
  assertPhoneCountryAllowed,
  isKnownCountry,
  isPhoneCountryAllowed,
  parseCountryList,
} from './phone-country-policy';

export interface OtpCountry {
  code: string;
  name: string;
  dialCode: string;
  flag: string;
  sms: boolean;
  whatsapp: boolean;
}

/**
 * Countries the phone picker can offer, with the OTP channels that work for
 * each. The picker lists only OTP_ALLOWED_COUNTRIES (default MA). Channel
 * blocks mirror the OTP provider's own geo permissions and are configured per
 * environment (OTP_SMS_DISABLED_COUNTRIES / OTP_WHATSAPP_DISABLED_COUNTRIES,
 * comma-separated ISO codes).
 */
@Injectable()
export class OtpCountriesService {
  private readonly allowed: Set<CountryCode>;
  private readonly smsDisabled: Set<string>;
  private readonly whatsappDisabled: Set<string>;
  private readonly defaultCountry: string;
  private cached: OtpCountry[] | null = null;

  constructor(configService: ConfigService) {
    this.allowed = allowedPhoneCountries(configService);
    this.smsDisabled = parseCountryList(
      configService.get<string>('OTP_SMS_DISABLED_COUNTRIES'),
    );
    this.whatsappDisabled = parseCountryList(
      configService.get<string>('OTP_WHATSAPP_DISABLED_COUNTRIES'),
    );
    const configured = configService
      .get<string>('OTP_DEFAULT_COUNTRY')
      ?.trim()
      .toUpperCase();
    const sortedAllowed = [...this.allowed].sort();
    this.defaultCountry =
      configured && isKnownCountry(configured) && this.allowed.has(configured)
        ? configured
        : this.allowed.has('MA')
          ? 'MA'
          : sortedAllowed[0];
  }

  list(): { defaultCountry: string; countries: OtpCountry[] } {
    if (!this.cached) {
      const names = new Intl.DisplayNames(['en'], { type: 'region' });
      this.cached = [...this.allowed]
        .map((code) => ({
          code,
          name: names.of(code) ?? code,
          dialCode: `+${getCountryCallingCode(code)}`,
          flag: flagEmoji(code),
          sms: !this.smsDisabled.has(code),
          whatsapp: !this.whatsappDisabled.has(code),
        }))
        .sort((a, b) => a.name.localeCompare(b.name, 'en'));
    }
    return { defaultCountry: this.defaultCountry, countries: this.cached };
  }

  /** Whether a number from this country can be newly attached to an account. */
  isAllowed(phone: string): boolean {
    return isPhoneCountryAllowed(phone, this.allowed);
  }

  /** Rejects numbers that cannot be newly attached to an account. */
  assertAllowed(phone: string): void {
    assertPhoneCountryAllowed(phone, this.allowed);
  }

  /** Rejects before calling the provider when the channel is off for the number's country. */
  assertChannelAvailable(phone: string, channel: OtpChannel): void {
    const country = parsePhoneNumberFromString(phone)?.country;
    if (!country) return;
    const disabled =
      channel === 'whatsapp' ? this.whatsappDisabled : this.smsDisabled;
    if (disabled.has(country)) {
      const channelName = channel === 'whatsapp' ? 'WhatsApp' : 'SMS';
      throw new BadRequestException(
        `${channelName} verification is not available for this country`,
      );
    }
  }
}

function flagEmoji(code: string): string {
  return String.fromCodePoint(
    ...[...code].map((char) => 0x1f1e6 + char.charCodeAt(0) - 65),
  );
}
