import {
  BadGatewayException,
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { OlivraisonClient } from './olivraison.client';

const credentials = { apiKey: 'test-key', secretKey: 'test-secret' };
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status });

function jwt(expSeconds: number) {
  const part = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'none' })}.${part({ exp: expSeconds })}.sig`;
}

describe('OlivraisonClient', () => {
  const fetchMock = jest.fn<Promise<Response>, [string, RequestInit]>();
  const config = {
    get: jest.fn().mockReturnValue('https://olivraison.test/'),
  } as unknown as ConfigService;
  let client: OlivraisonClient;
  const realFetch = global.fetch;
  afterAll(() => {
    global.fetch = realFetch;
  });

  beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock;
    client = new OlivraisonClient(config);
  });

  it('signs in once and reuses the bearer token', async () => {
    fetchMock
      .mockResolvedValueOnce(json(200, { token: 'token-1' }))
      .mockResolvedValueOnce(
        json(200, { trackingID: 'OL-1', status: 'CREATED' }),
      )
      .mockResolvedValueOnce(
        json(200, { trackingID: 'OL-1', status: 'PICKUP' }),
      );

    await client.getPackage(credentials, 'OL-1');
    const second = await client.getPackage(credentials, 'OL-1');

    expect(second).toEqual({ trackingID: 'OL-1', status: 'PICKUP' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const [loginUrl, login] = fetchMock.mock.calls[0];
    expect(loginUrl).toBe('https://olivraison.test/auth/login');
    expect(JSON.parse(login.body as string)).toEqual(credentials);
    const [packageUrl, get] = fetchMock.mock.calls[2];
    expect(packageUrl).toBe('https://olivraison.test/package/OL-1');
    expect((get.headers as Record<string, string>).Authorization).toBe(
      'Bearer token-1',
    );
  });

  it('signs in again once when the token is rejected', async () => {
    fetchMock
      .mockResolvedValueOnce(json(200, { token: 'old' }))
      .mockResolvedValueOnce(new Response('', { status: 401 }))
      .mockResolvedValueOnce(json(200, { token: 'new' }))
      .mockResolvedValueOnce(json(200, { trackingID: 'OL-1' }));

    await expect(client.getPackage(credentials, 'OL-1')).resolves.toEqual({
      trackingID: 'OL-1',
    });
    const [, retry] = fetchMock.mock.calls[3];
    expect((retry.headers as Record<string, string>).Authorization).toBe(
      'Bearer new',
    );
  });

  it('does not reuse a token past its JWT expiry', async () => {
    const expired = jwt(Math.floor(Date.now() / 1000) - 10);
    fetchMock
      .mockResolvedValueOnce(json(200, { token: expired }))
      .mockResolvedValueOnce(json(200, {}))
      .mockResolvedValueOnce(json(200, { token: 'fresh' }))
      .mockResolvedValueOnce(json(200, {}));

    await client.getPackage(credentials, 'A');
    await client.getPackage(credentials, 'B');

    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it.each([
    [new Response('Unauthorized', { status: 401 })],
    [json(403, { message: 'bad key' })],
    [json(200, { message: 'no token here' })],
  ])('reports refused credentials as a 400', async (response) => {
    fetchMock.mockResolvedValueOnce(response);
    await expect(client.checkCredentials(credentials)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('reports provider errors as 502 and network failures as 503', async () => {
    fetchMock
      .mockResolvedValueOnce(json(200, { token: 't' }))
      .mockResolvedValueOnce(json(500, { error: 'boom' }));
    await expect(client.getPackage(credentials, 'X')).rejects.toBeInstanceOf(
      BadGatewayException,
    );

    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(
      new OlivraisonClient(config).checkCredentials(credentials),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('url-encodes tracking codes', async () => {
    fetchMock
      .mockResolvedValueOnce(json(200, { token: 't' }))
      .mockResolvedValueOnce(json(200, {}));
    await client.getPackage(credentials, 'A/B 1');
    expect(fetchMock.mock.calls[1][0]).toBe(
      'https://olivraison.test/package/A%2FB%201',
    );
  });
});
