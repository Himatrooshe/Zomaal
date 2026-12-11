import {
  BadGatewayException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { SenditLoginResponse } from './interfaces/sendit-login-response.interface';
import type { SenditCredentials } from './sendit-connection.service';
import { parseProviderJson } from './utils/provider-response';

@Injectable()
export class SenditClient {
  private readonly tokens = new Map<
    string,
    { token: string; expiresAt: number }
  >();

  constructor(private readonly configService: ConfigService) {}

  listDeliveries(
    storeId: string,
    credentials: SenditCredentials,
    query: Record<string, string | number | undefined>,
  ) {
    return this.request(storeId, credentials, 'GET', '/deliveries', { query });
  }

  createDelivery(
    storeId: string,
    credentials: SenditCredentials,
    payload: unknown,
  ) {
    return this.request(storeId, credentials, 'POST', '/deliveries', {
      body: payload,
    });
  }

  getDelivery(storeId: string, credentials: SenditCredentials, code: string) {
    return this.request(
      storeId,
      credentials,
      'GET',
      `/deliveries/${encodeURIComponent(code)}`,
    );
  }

  updateDelivery(
    storeId: string,
    credentials: SenditCredentials,
    code: string,
    payload: unknown,
  ) {
    return this.request(
      storeId,
      credentials,
      'PUT',
      `/deliveries/${encodeURIComponent(code)}`,
      {
        body: payload,
      },
    );
  }

  deleteDelivery(
    storeId: string,
    credentials: SenditCredentials,
    code: string,
  ) {
    return this.request(
      storeId,
      credentials,
      'DELETE',
      `/deliveries/${encodeURIComponent(code)}`,
    );
  }

  printDeliveryLabels(
    storeId: string,
    credentials: SenditCredentials,
    payload: unknown,
  ) {
    return this.request(storeId, credentials, 'POST', '/deliveries/getlabels', {
      body: payload,
    });
  }

  listDeliveryStatuses(storeId: string, credentials: SenditCredentials) {
    return this.request(storeId, credentials, 'GET', '/all-status-deliveries');
  }

  listDistricts(
    storeId: string,
    credentials: SenditCredentials,
    query: Record<string, string | number | undefined>,
  ) {
    return this.request(storeId, credentials, 'GET', '/districts', { query });
  }

  listPickupCities(storeId: string, credentials: SenditCredentials) {
    return this.request(
      storeId,
      credentials,
      'GET',
      '/districts/pickup-cities',
    );
  }

  getDistrict(storeId: string, credentials: SenditCredentials, id: number) {
    return this.request(storeId, credentials, 'GET', `/districts/${id}`);
  }

  listPickups(
    storeId: string,
    credentials: SenditCredentials,
    query: Record<string, string | number | undefined>,
  ) {
    return this.request(storeId, credentials, 'GET', '/pickups', { query });
  }

  createPickup(
    storeId: string,
    credentials: SenditCredentials,
    payload: unknown,
  ) {
    return this.request(storeId, credentials, 'POST', '/pickups', {
      body: payload,
    });
  }

  getPickup(storeId: string, credentials: SenditCredentials, code: string) {
    return this.request(
      storeId,
      credentials,
      'GET',
      `/pickups/${encodeURIComponent(code)}`,
    );
  }

  updatePickup(
    storeId: string,
    credentials: SenditCredentials,
    code: string,
    payload: unknown,
  ) {
    return this.request(
      storeId,
      credentials,
      'PUT',
      `/pickups/${encodeURIComponent(code)}`,
      {
        body: payload,
      },
    );
  }

  deletePickup(storeId: string, credentials: SenditCredentials, code: string) {
    return this.request(
      storeId,
      credentials,
      'DELETE',
      `/pickups/${encodeURIComponent(code)}`,
    );
  }

  listReturns(
    storeId: string,
    credentials: SenditCredentials,
    query: Record<string, string | number | undefined>,
  ) {
    return this.request(storeId, credentials, 'GET', '/returns', { query });
  }

  createReturn(
    storeId: string,
    credentials: SenditCredentials,
    payload: unknown,
  ) {
    return this.request(storeId, credentials, 'POST', '/returns', {
      body: payload,
    });
  }

  getReturn(storeId: string, credentials: SenditCredentials, code: string) {
    return this.request(
      storeId,
      credentials,
      'GET',
      `/returns/${encodeURIComponent(code)}`,
    );
  }

  updateReturn(
    storeId: string,
    credentials: SenditCredentials,
    code: string,
    payload: unknown,
  ) {
    return this.request(
      storeId,
      credentials,
      'PUT',
      `/returns/${encodeURIComponent(code)}`,
      {
        body: payload,
      },
    );
  }

  deleteReturn(storeId: string, credentials: SenditCredentials, code: string) {
    return this.request(
      storeId,
      credentials,
      'DELETE',
      `/returns/${encodeURIComponent(code)}`,
    );
  }

  async getAccessToken(
    storeId: string,
    credentials: SenditCredentials,
  ): Promise<string> {
    const cached = this.tokens.get(storeId);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.token;
    }

    const login = await this.authenticate(credentials);
    const token = login.data?.token;

    if (!token) {
      throw new BadGatewayException('Sendit did not return an access token');
    }

    this.cacheLogin(storeId, login);
    return token;
  }

  async authenticate(
    credentials: SenditCredentials,
  ): Promise<SenditLoginResponse> {
    let response: Response;
    try {
      response = await fetch(this.buildUrl('/login'), {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          public_key: credentials.publicKey,
          secret_key: credentials.secretKey,
        }),
        signal: AbortSignal.timeout(this.getRequestTimeoutMs()),
      });
    } catch {
      throw new ServiceUnavailableException(
        'Sendit is currently unreachable. Please try again.',
      );
    }

    if (response.status === 401 || response.status === 422) {
      const errorText = await response.text();
      throw new UnauthorizedException(
        `Sendit credentials were rejected. Provider says: ${errorText.substring(0, 200)}`,
      );
    }

    if (!response.ok) {
      throw new BadGatewayException(
        `Sendit login failed with status ${response.status}`,
      );
    }

    const body = await parseProviderJson<SenditLoginResponse>(
      response,
      'Sendit',
    );
    const token = body.data?.token;

    if (!body.success || !token) {
      throw new BadGatewayException(body.message || 'Sendit login failed');
    }

    return body;
  }

  cacheLogin(storeId: string, login: SenditLoginResponse) {
    const token = login.data?.token;
    if (token)
      this.tokens.set(storeId, {
        token,
        expiresAt: Date.now() + this.getTokenTtlMs(),
      });
  }

  clearUserToken(storeId: string) {
    this.tokens.delete(storeId);
  }

  private async request<T = unknown>(
    storeId: string,
    credentials: SenditCredentials,
    method: string,
    path: string,
    options: {
      query?: Record<string, string | number | undefined>;
      body?: unknown;
    } = {},
  ): Promise<T> {
    const token = await this.getAccessToken(storeId, credentials);
    let response: Response;
    try {
      response = await fetch(this.buildUrl(path, options.query), {
        method,
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: AbortSignal.timeout(this.getRequestTimeoutMs()),
      });
    } catch {
      throw new ServiceUnavailableException(
        'Sendit is currently unreachable. Please try again.',
      );
    }

    if (response.status === 401 || response.status === 403) {
      this.clearUserToken(storeId);
      throw new UnauthorizedException('Sendit request was not authorized');
    }

    const body = await parseProviderJson<T>(response, 'Sendit');

    if (!response.ok) {
      throw new BadGatewayException({
        message: `Sendit request failed with status ${response.status}`,
        sendit: body,
      });
    }

    return body;
  }

  private buildUrl(
    path: string,
    query?: Record<string, string | number | undefined>,
  ): string {
    const baseUrl = this.configService.get<string>(
      'SENDIT_API_BASE_URL',
      'https://app.sendit.ma/api/v1',
    );
    const normalizedBaseUrl = baseUrl.replace(/\/+$/, '');
    const normalizedPath = path.replace(/^\/+/, '');
    const url = new URL(`${normalizedBaseUrl}/${normalizedPath}`);

    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined && value !== '') {
        url.searchParams.set(key, String(value));
      }
    }

    return url.toString();
  }

  private getTokenTtlMs(): number {
    const ttlSeconds = this.configService.get<number>(
      'SENDIT_TOKEN_TTL_SECONDS',
      3300,
    );

    return ttlSeconds * 1000;
  }

  private getRequestTimeoutMs(): number {
    const configured = Number(
      this.configService.get<string | number>('SENDIT_API_TIMEOUT_MS', 10000),
    );
    return Number.isFinite(configured) && configured > 0 ? configured : 10000;
  }
}
