import { HttpStatus, HttpException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RateLimitService } from '../redis/rate-limit.service';
import { clientAddressKey } from './client-address.util';

const TOO_MANY = 'Too many OTP requests. Please try again later.';
const PHONE_LIMIT = 3;
const PHONE_WINDOW_SECONDS = 10 * 60;
const HOUR_SECONDS = 60 * 60;
// Mobile carriers put many customers behind one address, so this is generous.
const DEFAULT_PER_ADDRESS = 60;
const DEFAULT_TOTAL = 300;

/**
 * Every code costs money and lands on someone's phone, so all routes that send
 * one share these limits: per phone (SMS and WhatsApp together), per client
 * address, and one hourly total for the whole server.
 */
@Injectable()
export class OtpSendLimitService {
  private readonly logger = new Logger(OtpSendLimitService.name);

  constructor(
    private readonly rateLimit: RateLimitService,
    private readonly config: ConfigService,
  ) {}

  /** All limits, for routes that always send a code. */
  async assertCanSend(phone: string, address?: string): Promise<void> {
    // In this order, a refused request does not use up the wider limits.
    await this.assertCanRequest(phone, address);
    await this.assertTotal();
  }

  /** The limits that count a request even when no code will be sent. */
  async assertCanRequest(phone: string, address?: string): Promise<void> {
    await this.rateLimit.assert(
      `auth:otp:send:${phone}`,
      PHONE_LIMIT,
      PHONE_WINDOW_SECONDS,
      TOO_MANY,
    );
    await this.rateLimit.assert(
      `auth:otp:send-address:${clientAddressKey(address)}`,
      this.limit('OTP_SEND_MAX_PER_IP_PER_HOUR', DEFAULT_PER_ADDRESS),
      HOUR_SECONDS,
      TOO_MANY,
    );
  }

  /** Counts one code towards the server total; 429 once it is used up. */
  async assertTotal(): Promise<void> {
    const total = this.limit('OTP_SEND_MAX_PER_HOUR', DEFAULT_TOTAL);
    try {
      await this.rateLimit.assert(
        'auth:otp:send-total',
        total,
        HOUR_SECONDS,
        TOO_MANY,
      );
    } catch (error) {
      if (isTooManyRequests(error)) {
        this.logger.error(
          `OTP_SEND_MAX_PER_HOUR (${total}) reached: no codes are sent until the hour ends`,
        );
      }
      throw error;
    }
  }

  private limit(name: string, fallback: number): number {
    const value = Number(this.config.get<string>(name));
    return Number.isInteger(value) && value > 0 ? value : fallback;
  }
}

export function isTooManyRequests(error: unknown): boolean {
  return (
    error instanceof HttpException &&
    error.getStatus() === Number(HttpStatus.TOO_MANY_REQUESTS)
  );
}
