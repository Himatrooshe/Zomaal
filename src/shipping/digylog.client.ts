import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { asRecord, pick, text } from './new-courier-values';
import { parseProviderJson } from './utils/provider-response';

export type DigylogRecord = Record<string, unknown>;
/** A delivery network or a store of the seller account. */
export type DigylogChoice = { id: string; name: string; isDefault: boolean };

const DEFAULT_BASE_URL = 'https://api.digylog.com/api/v2/seller';
/** Every documented call sends this fixed value. */
const REFERER = 'https://apiseller.digylog.com';
const REQUEST_TIMEOUT_MS = 20_000;

/**
 * Digylog seller API v2. The merchant creates an application under
 * "Configuration de l'API" and its token is sent as a bearer token. Digylog
 * spells the tracking number `traking` in its answers.
 */
@Injectable()
export class DigylogClient {
  constructor(private readonly configService: ConfigService) {}

  async networks(token: string): Promise<DigylogChoice[]> {
    return choices(await this.request(token, 'GET', '/networks'));
  }

  async stores(token: string): Promise<DigylogChoice[]> {
    return choices(await this.request(token, 'GET', '/stores'));
  }

  createStandardOrder(token: string, body: DigylogRecord): Promise<unknown> {
    return this.request(token, 'POST', '/orders/standard', body);
  }

  getOrder(token: string, tracking: string): Promise<unknown> {
    return this.request(
      token,
      'GET',
      `/order/${encodeURIComponent(tracking)}/infos`,
    );
  }

  private async request(
    token: string,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<unknown> {
    const response = await this.send(token, method, path, body);
    if (response.status === 401) {
      throw new BadRequestException(
        'Digylog refused this API token. Check it in your Digylog account.',
      );
    }
    if (response.status === 403) {
      throw new BadRequestException(
        'This Digylog API token is not allowed to do this. Check its permissions in your Digylog account.',
      );
    }
    const parsed = await parseProviderJson<unknown>(response, 'Digylog');
    // Digylog answers 400 "order not found" for an unknown tracking number.
    if (
      response.status === 404 ||
      (response.status === 400 &&
        /not found/i.test(digylogMessage(parsed) ?? ''))
    ) {
      throw new NotFoundException(
        `Digylog: ${digylogMessage(parsed) ?? 'not found'}`,
      );
    }
    if (!response.ok) {
      throw new BadGatewayException({
        message: `Digylog request failed with status ${response.status}`,
        digylog: digylogMessage(parsed),
      });
    }
    return parsed;
  }

  private async send(
    token: string,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Response> {
    try {
      return await fetch(`${this.baseUrl()}${path}`, {
        method,
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Referer: REFERER,
          Authorization: `Bearer ${token}`,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new ServiceUnavailableException('Digylog is currently unreachable');
    }
  }

  private baseUrl(): string {
    return (
      this.configService.get<string>('DIGYLOG_API_BASE_URL') || DEFAULT_BASE_URL
    ).replace(/\/+$/, '');
  }
}

/** The first explanation in an answer, including per-order `errors`. */
export function digylogMessage(body: unknown): string | null {
  const record = asRecord(Array.isArray(body) ? body[0] : body);
  const errors = Array.isArray(record.errors) ? record.errors : [];
  return (
    text(asRecord(errors[0]).message, 300) ??
    text(errors[0], 300) ??
    text(pick(record, 'message', 'error_description', 'error'), 300)
  );
}

function choices(body: unknown): DigylogChoice[] {
  const rows = Array.isArray(body) ? body : asRecord(body).data;
  if (!Array.isArray(rows)) {
    throw new BadGatewayException('Digylog returned an unexpected list');
  }
  return rows.flatMap((row) => {
    const id = text(asRecord(row).id, 60);
    return id
      ? [
          {
            id,
            name: text(asRecord(row).name) ?? id,
            isDefault: asRecord(row).default === true,
          },
        ]
      : [];
  });
}
