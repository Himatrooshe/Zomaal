import {
  Body,
  Controller,
  type INestApplication,
  Post,
  Req,
  type RawBodyRequest,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import type { Server } from 'http';
import request from 'supertest';
import { acceptLargeWebhooks } from './webhook-body';

@Controller()
class EchoController {
  @Post(['webhooks/test', 'other'])
  echo(@Req() req: RawBodyRequest<Request>, @Body() body: { pad: string }) {
    return { raw: req.rawBody?.length, pad: body.pad.length };
  }
}

describe('acceptLargeWebhooks', () => {
  let app: INestApplication;
  const send = (path: string, size: number) =>
    request(app.getHttpServer() as Server)
      .post(path)
      .send({ pad: 'x'.repeat(size) });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [EchoController],
    }).compile();
    app = moduleRef.createNestApplication({ rawBody: true, logger: false });
    acceptLargeWebhooks(app);
    await app.listen(0, '127.0.0.1');
  });
  afterAll(() => app.close());

  it('accepts a 3 MB webhook and keeps its exact bytes', async () => {
    const pad = 3 * 1024 * 1024;
    const response = await send('/webhooks/test', pad).expect(201);
    expect(response.body).toEqual({ raw: pad + '{"pad":""}'.length, pad });
  });

  it('still refuses oversized webhooks and large bodies elsewhere', async () => {
    await send('/webhooks/test', 6 * 1024 * 1024).expect(413);
    await send('/other', 150 * 1024).expect(413);
    await send('/other', 10).expect(201);
  });
});
