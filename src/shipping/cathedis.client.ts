import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export type CathedisCredentials = { username: string; password: string };
export type CathedisRecord = Record<string, unknown>;

const DEFAULT_BASE_URL = 'https://api.cathedis.delivery';
const DELIVERY_MODEL = 'com.tracker.delivery.db.Delivery';
/** Kept under Tomcat's default 30-minute idle timeout. */
const SESSION_TTL_MS = 20 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 20_000;

export const CATHEDIS_DELIVERY_FIELDS = [
  'id',
  'code',
  'nomOrder',
  'amount',
  'recipient',
  'phone',
  'city.name',
  'sector.name',
  'deliveryStatus',
  'deliveryStatus.type',
  'status',
  'returnStatus',
  'createdOn',
  'updatedOn',
];
/** Fallback when an account's model lacks one of the optional fields. */
const MINIMAL_DELIVERY_FIELDS = [
  'id',
  'code',
  'nomOrder',
  'amount',
  'city.name',
  'deliveryStatus',
  'status',
  'createdOn',
  'updatedOn',
];

/**
 * Cathedis tracker API (an Axelor server). Signing in posts the account's
 * username and password to `/login.jsp` and returns a JSESSIONID cookie that
 * every other call sends. Answers carry `status: 0` on success and `-1` on
 * error, even under HTTP 200.
 */
@Injectable()
export class CathedisClient {
  private readonly sessions = new Map<
    string,
    { cookie: string; expiresAt: number }
  >();

  constructor(private readonly configService: ConfigService) {}

  /** Signs in and reads one delivery. Throws 400 when the login is refused. */
  async checkCredentials(credentials: CathedisCredentials): Promise<void> {
    this.sessions.delete(cacheKey(credentials));
    await this.searchDeliveries(credentials, { offset: 0, limit: 1 });
  }

  /** Newest-updated first. `updatedSince` limits to deliveries changed after it. */
  async searchDeliveries(
    credentials: CathedisCredentials,
    options: { offset: number; limit: number; updatedSince?: Date | null },
  ): Promise<{ data: CathedisRecord[]; total: number | null }> {
    const body = (fields: string[]) => ({
      offset: options.offset,
      limit: options.limit,
      fields,
      sortBy: ['-updatedOn'],
      ...(options.updatedSince
        ? {
            data: {
              _domain: 'self.updatedOn >= :since',
              _domainContext: { since: options.updatedSince.toISOString() },
            },
          }
        : {}),
    });
    const result = await this.withFieldFallback((fields) =>
      this.call(credentials, `/ws/rest/${DELIVERY_MODEL}/search`, body(fields)),
    );
    const data = Array.isArray(result.data)
      ? (result.data as CathedisRecord[])
      : [];
    return {
      data,
      total: typeof result.total === 'number' ? result.total : null,
    };
  }

  async fetchDelivery(
    credentials: CathedisCredentials,
    id: string,
  ): Promise<CathedisRecord | null> {
    if (!/^\d+$/.test(id)) return null;
    const result = await this.withFieldFallback((fields) =>
      this.call(credentials, `/ws/rest/${DELIVERY_MODEL}/${id}/fetch`, {
        fields,
      }),
    );
    return firstRecord(result.data);
  }

  /** Finds a delivery by its Cathedis code or by the merchant order number. */
  async findDelivery(
    credentials: CathedisCredentials,
    criteria: { code?: string; nomOrder?: string },
  ): Promise<CathedisRecord | null> {
    const [field, value] = criteria.code
      ? ['code', criteria.code]
      : ['nomOrder', criteria.nomOrder];
    if (!value) return null;
    const result = await this.withFieldFallback((fields) =>
      this.call(credentials, `/ws/rest/${DELIVERY_MODEL}/search`, {
        offset: 0,
        limit: 1,
        fields,
        data: { [field]: value },
      }),
    );
    return firstRecord(result.data);
  }

  /** Creates a delivery ("delivery.api.save"). Cathedis answers with its id. */
  async createDelivery(
    credentials: CathedisCredentials,
    delivery: CathedisRecord,
  ): Promise<CathedisRecord> {
    const result = await this.call(credentials, '/ws/action', {
      action: 'delivery.api.save',
      data: { context: { delivery } },
    });
    const first = Array.isArray(result.data)
      ? (result.data[0] as CathedisRecord)
      : null;
    const values = first?.values as CathedisRecord | undefined;
    const saved = values?.delivery as CathedisRecord | undefined;
    if (!saved || saved.id === undefined || saved.id === null) {
      throw new BadGatewayException(
        'Cathedis saved the delivery without an id',
      );
    }
    return saved;
  }

  /** Public city list with sectors; no login needed. */
  async cities(): Promise<CathedisRecord[]> {
    const response = await this.send('GET', '/ws/public/c2c/city');
    const body = await readJson(response);
    if (!response.ok || body?.status !== 0 || !Array.isArray(body.data)) {
      throw new BadGatewayException('Cathedis did not return its city list');
    }
    return body.data as CathedisRecord[];
  }

  private async withFieldFallback(
    run: (fields: string[]) => Promise<CathedisRecord>,
  ): Promise<CathedisRecord> {
    try {
      return await run(CATHEDIS_DELIVERY_FIELDS);
    } catch (error) {
      if (!(error instanceof BadGatewayException)) throw error;
      return run(MINIMAL_DELIVERY_FIELDS);
    }
  }

  private async call(
    credentials: CathedisCredentials,
    path: string,
    body: unknown,
  ): Promise<CathedisRecord> {
    let response = await this.send(
      'POST',
      path,
      body,
      await this.session(credentials),
    );
    if (signedOut(response)) {
      this.sessions.delete(cacheKey(credentials));
      response = await this.send(
        'POST',
        path,
        body,
        await this.session(credentials),
      );
    }
    if (signedOut(response)) {
      throw new BadRequestException(
        'Cathedis refused these credentials. Check the username and password.',
      );
    }
    const parsed = await readJson(response);
    if (!response.ok || !parsed || parsed.status !== 0) {
      throw new BadGatewayException({
        message: `Cathedis request failed with status ${response.status}`,
        cathedis: errorMessage(parsed),
      });
    }
    return parsed;
  }

  private async session(credentials: CathedisCredentials): Promise<string> {
    const key = cacheKey(credentials);
    const cached = this.sessions.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.cookie;

    const login = await this.send('POST', '/login.jsp', {
      username: credentials.username,
      password: credentials.password,
    });
    const cookie = sessionCookie(login);
    if (!cookie || login.status === 401 || login.status === 403) {
      throw new BadRequestException(
        'Cathedis refused these credentials. Check the username and password.',
      );
    }
    this.sessions.set(key, { cookie, expiresAt: Date.now() + SESSION_TTL_MS });
    return cookie;
  }

  private async send(
    method: string,
    path: string,
    body?: unknown,
    cookie?: string,
  ): Promise<Response> {
    try {
      return await fetch(`${this.baseUrl()}${path}`, {
        method,
        redirect: 'manual',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...(cookie ? { Cookie: cookie } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new ServiceUnavailableException(
        'Cathedis is currently unreachable',
      );
    }
  }

  private baseUrl(): string {
    return (
      this.configService.get<string>('CATHEDIS_API_BASE_URL') ||
      DEFAULT_BASE_URL
    ).replace(/\/+$/, '');
  }
}

function cacheKey(credentials: CathedisCredentials): string {
  return `${credentials.username}\u0000${credentials.password}`;
}

function sessionCookie(response: Response): string | null {
  const cookies =
    typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : [response.headers.get('set-cookie') ?? ''];
  for (const cookie of cookies) {
    const match = /JSESSIONID=([^;]+)/.exec(cookie);
    if (match) return `JSESSIONID=${match[1]}`;
  }
  return null;
}

/** A 401/403, a redirect to the login page, or that page served as HTML. */
function signedOut(response: Response): boolean {
  if ([401, 403].includes(response.status)) return true;
  if (response.status >= 300 && response.status < 400) return true;
  const type = response.headers.get('content-type') ?? '';
  return response.ok && type.includes('text/html');
}

async function readJson(response: Response): Promise<CathedisRecord | null> {
  const text = await response.text();
  if (!text) return null;
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === 'object'
      ? (parsed as CathedisRecord)
      : null;
  } catch {
    return null;
  }
}

function errorMessage(body: CathedisRecord | null): string | null {
  const data = body?.data;
  if (typeof data === 'string') return data.slice(0, 300);
  if (data && typeof data === 'object') {
    const value = data as CathedisRecord;
    const message = value.message ?? value.title;
    return typeof message === 'string' ? message.slice(0, 300) : null;
  }
  return null;
}

function firstRecord(data: unknown): CathedisRecord | null {
  const row: unknown = Array.isArray(data) ? data[0] : null;
  return row && typeof row === 'object' ? (row as CathedisRecord) : null;
}
