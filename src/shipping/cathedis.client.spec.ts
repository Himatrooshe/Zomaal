import { BadGatewayException, BadRequestException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { CATHEDIS_DELIVERY_FIELDS, CathedisClient } from './cathedis.client';

const credentials = { username: 'test-user', password: 'test-pass' };
const login = (session = 'abc') =>
  new Response('', {
    status: 200,
    headers: { 'set-cookie': `JSESSIONID=${session}; Path=/; HttpOnly` },
  });
const ok = (data: unknown, extra: Record<string, unknown> = {}) =>
  new Response(JSON.stringify({ status: 0, data, ...extra }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
const loginPage = () =>
  new Response('<html>login</html>', {
    status: 200,
    headers: { 'content-type': 'text/html' },
  });

describe('CathedisClient', () => {
  const fetchMock = jest.fn<Promise<Response>, [string, RequestInit]>();
  const realFetch = global.fetch;
  const config = {
    get: jest.fn().mockReturnValue('https://cathedis.test'),
  } as unknown as ConfigService;
  let client: CathedisClient;

  beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock;
    client = new CathedisClient(config);
  });
  afterAll(() => {
    global.fetch = realFetch;
  });

  const body = (call: number) =>
    JSON.parse(fetchMock.mock.calls[call][1].body as string) as Record<
      string,
      unknown
    >;
  const headers = (call: number) =>
    fetchMock.mock.calls[call][1].headers as Record<string, string>;

  it('signs in with the session cookie and searches newest-updated first', async () => {
    fetchMock
      .mockResolvedValueOnce(login())
      .mockResolvedValueOnce(ok([{ id: 7, code: 'CT-7' }], { total: 1 }));

    const result = await client.searchDeliveries(credentials, {
      offset: 0,
      limit: 100,
      updatedSince: new Date('2026-12-01T00:00:00.000Z'),
    });

    expect(result).toEqual({ data: [{ id: 7, code: 'CT-7' }], total: 1 });
    expect(fetchMock.mock.calls[0][0]).toBe('https://cathedis.test/login.jsp');
    expect(body(0)).toEqual(credentials);
    expect(fetchMock.mock.calls[1][0]).toBe(
      'https://cathedis.test/ws/rest/com.tracker.delivery.db.Delivery/search',
    );
    expect(headers(1).Cookie).toBe('JSESSIONID=abc');
    expect(body(1)).toMatchObject({
      offset: 0,
      limit: 100,
      sortBy: ['-updatedOn'],
      fields: CATHEDIS_DELIVERY_FIELDS,
      data: { _domainContext: { since: '2026-12-01T00:00:00.000Z' } },
    });
  });

  it('signs in again once when the session has expired', async () => {
    fetchMock
      .mockResolvedValueOnce(login('old'))
      .mockResolvedValueOnce(loginPage())
      .mockResolvedValueOnce(login('new'))
      .mockResolvedValueOnce(ok([]));

    await client.searchDeliveries(credentials, { offset: 0, limit: 1 });

    expect(headers(3).Cookie).toBe('JSESSIONID=new');
  });

  it('reports a refused login as a 400', async () => {
    fetchMock.mockResolvedValueOnce(new Response('', { status: 401 }));
    await expect(client.checkCredentials(credentials)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('reports a login that never gets a working session as a 400', async () => {
    fetchMock
      .mockResolvedValueOnce(login())
      .mockResolvedValueOnce(loginPage())
      .mockResolvedValueOnce(login())
      .mockResolvedValueOnce(loginPage());
    await expect(client.checkCredentials(credentials)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('retries with fewer fields when the account rejects the full list', async () => {
    fetchMock
      .mockResolvedValueOnce(login())
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ status: -1, data: { message: 'no field' } }),
          {
            status: 200,
          },
        ),
      )
      .mockResolvedValueOnce(ok([{ id: 1 }]));

    await expect(client.fetchDelivery(credentials, '1')).resolves.toEqual({
      id: 1,
    });
    expect(body(2).fields).not.toContain('recipient');
  });

  it('does not query when the delivery id is not numeric', async () => {
    await expect(
      client.fetchDelivery(credentials, '1/../x'),
    ).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('creates a delivery and returns the saved record', async () => {
    fetchMock
      .mockResolvedValueOnce(login())
      .mockResolvedValueOnce(
        ok([{ values: { delivery: { id: 42, code: 'CT-42' } } }]),
      );

    await expect(
      client.createDelivery(credentials, { recipient: 'Recipient' }),
    ).resolves.toEqual({ id: 42, code: 'CT-42' });
    expect(body(1)).toEqual({
      action: 'delivery.api.save',
      data: { context: { delivery: { recipient: 'Recipient' } } },
    });
  });

  it('fails clearly when Cathedis saves without an id', async () => {
    fetchMock
      .mockResolvedValueOnce(login())
      .mockResolvedValueOnce(ok([{ values: {} }]));
    await expect(client.createDelivery(credentials, {})).rejects.toBeInstanceOf(
      BadGatewayException,
    );
  });
});
