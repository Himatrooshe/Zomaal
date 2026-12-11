import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { parseProviderJson } from './utils/provider-response';

export type OlivraisonCredentials = { apiKey: string; secretKey: string };
type Record_ = Record<string, unknown>;

const DEFAULT_BASE_URL = 'https://partners.olivraison.com';
const TOKEN_TTL_MS = 50 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 20_000;

/**
 * Olivraison partner API. Authentication exchanges the account's API key and
 * secret key for a bearer token (`POST /auth/login`), which every other call
 * sends. Tokens are cached per account and renewed once on a 401.
 */
@Injectable()
export class OlivraisonClient {
  private readonly tokens = new Map<
    string,
    { token: string; expiresAt: number }
  >();

  constructor(private readonly configService: ConfigService) {}

  /** Validates credentials by signing in. Throws 400 when they are refused. */
  async checkCredentials(credentials: OlivraisonCredentials): Promise<void> {
    this.tokens.delete(cacheKey(credentials));
    await this.token(credentials);
  }

  getPackage(credentials: OlivraisonCredentials, trackingId: string) {
    return this.request<Record_>(
      credentials,
      'GET',
      `/package/${encodeURIComponent(trackingId)}`,
    );
  }

  createPackage(credentials: OlivraisonCredentials, payload: Record_) {
    return this.request<Record_>(credentials, 'POST', '/package/new', payload);
  }

  getCities(credentials: OlivraisonCredentials) {
    return this.request<unknown>(credentials, 'GET', '/cities');
  }

  private async token(credentials: OlivraisonCredentials): Promise<string> {
    const key = cacheKey(credentials);
    const cached = this.tokens.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.token;

    const response = await this.send('POST', '/auth/login', undefined, {
      apiKey: credentials.apiKey,
      secretKey: credentials.secretKey,
    });
    const refused = response.status === 401 || response.status === 403;
    const body = refused
      ? {}
      : await parseProviderJson<Record_>(response, 'Olivraison');
    const token = typeof body.token === 'string' ? body.token : null;
    if (refused || (response.ok && !token)) {
      throw new BadRequestException(
        'Olivraison refused these credentials. Check the API key and secret key.',
      );
    }
    if (!response.ok || !token) {
      throw new BadGatewayException(
        `Olivraison sign-in failed with status ${response.status}`,
      );
    }
    this.tokens.set(key, {
      token,
      expiresAt: Math.min(
        jwtExpiry(token) ?? Infinity,
        Date.now() + TOKEN_TTL_MS,
      ),
    });
    return token;
  }

  private async request<T>(
    credentials: OlivraisonCredentials,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    let response = await this.send(
      method,
      path,
      await this.token(credentials),
      body,
    );
    if (response.status === 401) {
      this.tokens.delete(cacheKey(credentials));
      response = await this.send(
        method,
        path,
        await this.token(credentials),
        body,
      );
    }
    const parsed = await parseProviderJson<T>(response, 'Olivraison');
    if (!response.ok) {
      throw new BadGatewayException({
        message: `Olivraison request failed with status ${response.status}`,
        olivraison: parsed,
      });
    }
    return parsed;
  }

  private async send(
    method: string,
    path: string,
    token: string | undefined,
    body?: unknown,
  ): Promise<Response> {
    try {
      return await fetch(`${this.baseUrl()}${path}`, {
        method,
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new ServiceUnavailableException(
        'Olivraison is currently unreachable',
      );
    }
  }

  private baseUrl(): string {
    return (
      this.configService.get<string>('OLIVRAISON_API_BASE_URL') ||
      DEFAULT_BASE_URL
    ).replace(/\/+$/, '');
  }
}

function cacheKey(credentials: OlivraisonCredentials): string {
  return `${credentials.apiKey}\u0000${credentials.secretKey}`;
}

function jwtExpiry(token: string): number | null {
  const payload = token.split('.')[1];
  if (!payload) return null;
  try {
    const exp = (
      JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
        exp?: unknown;
      }
    ).exp;
    return typeof exp === 'number' ? exp * 1000 - 60_000 : null;
  } catch {
    return null;
  }
}
