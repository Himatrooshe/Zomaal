import type { INestApplication } from '@nestjs/common';
import { json, type NextFunction, type Request, type Response } from 'express';

/**
 * Meta batches WhatsApp events up to 3 MB and a large Shopify order also
 * passes the default 100 KB limit; refusing one loses the event. Only the
 * signed platform webhooks get the higher limit. The raw body is kept because
 * their signatures cover the exact bytes.
 */
export function acceptLargeWebhooks(app: INestApplication): void {
  const parse = json({
    limit: '5mb',
    verify: (request, _response, buffer) => {
      (request as Request & { rawBody?: Buffer }).rawBody = buffer;
    },
  });
  // Wrapped on purpose: Nest skips its own parser for every other route when
  // it finds a middleware named "jsonParser" already registered.
  app.use(
    '/webhooks',
    (request: Request, response: Response, next: NextFunction) =>
      parse(request, response, next),
  );
}
