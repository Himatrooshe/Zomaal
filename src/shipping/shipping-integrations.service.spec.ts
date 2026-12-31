import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ShippingIntegrationsService } from './shipping-integrations.service';

describe('ShippingIntegrationsService', () => {
  type ConnectionMock = {
    getStatus: jest.Mock;
    connect: jest.Mock;
    disconnect: jest.Mock;
  };
  let sendit: ConnectionMock;
  let quickLivraison: ConnectionMock;
  let forceLog: ConnectionMock;
  let ozoneExpress: ConnectionMock;
  let ameex: ConnectionMock;
  let olivraison: ConnectionMock;
  let cathedis: ConnectionMock;
  let digylog: ConnectionMock;
  let service: ShippingIntegrationsService;
  const senditGroupBy = jest.fn();
  const quickGroupBy = jest.fn();
  const forceLogGroupBy = jest.fn();
  const ozoneGroupBy = jest.fn();
  const senditFindFirst = jest.fn();
  const quickFindFirst = jest.fn();
  const forceLogFindFirst = jest.fn();
  const ozoneFindFirst = jest.fn();
  const ameexGroupBy = jest.fn();
  const ameexFindFirst = jest.fn();
  const suggestionCreate = jest.fn();
  let flags: Record<string, string>;
  const emptyDelegate = () => ({
    groupBy: jest.fn().mockResolvedValue([]),
    findFirst: jest.fn().mockResolvedValue(null),
  });

  const connectionMock = (provider: string): ConnectionMock => ({
    getStatus: jest.fn().mockResolvedValue({
      connected: false,
      connectedAt: null,
      message: `${provider} account is not connected`,
    }),
    connect: jest.fn().mockResolvedValue({
      connected: true,
      connectedAt: '2026-07-16T10:30:00.000Z',
      message: `${provider} account is connected`,
    }),
    disconnect: jest.fn().mockResolvedValue({
      connected: false,
      connectedAt: null,
      message: `${provider} account disconnected`,
    }),
  });

  beforeEach(() => {
    sendit = connectionMock('Sendit');
    quickLivraison = connectionMock('QuickLivraison');
    forceLog = connectionMock('ForceLog');
    ozoneExpress = connectionMock('OzoneExpress');
    ameex = connectionMock('Ameex');
    flags = {
      OLIVRAISON_ENABLED: 'true',
      CATHEDIS_ENABLED: 'true',
      DIGYLOG_ENABLED: 'true',
    };
    olivraison = connectionMock('Olivraison');
    cathedis = connectionMock('Cathedis');
    digylog = connectionMock('Digylog');
    senditGroupBy.mockResolvedValue([]);
    quickGroupBy.mockResolvedValue([]);
    forceLogGroupBy.mockResolvedValue([]);
    ozoneGroupBy.mockResolvedValue([]);
    senditFindFirst.mockResolvedValue(null);
    quickFindFirst.mockResolvedValue(null);
    forceLogFindFirst.mockResolvedValue(null);
    ozoneFindFirst.mockResolvedValue(null);
    ameexGroupBy.mockResolvedValue([]);
    ameexFindFirst.mockResolvedValue(null);
    service = new ShippingIntegrationsService(
      sendit as never,
      quickLivraison as never,
      forceLog as never,
      ozoneExpress as never,
      ameex as never,
      olivraison as never,
      cathedis as never,
      digylog as never,
      {
        senditShipment: {
          groupBy: senditGroupBy,
          findFirst: senditFindFirst,
        },
        quickLivraisonShipment: {
          groupBy: quickGroupBy,
          findFirst: quickFindFirst,
        },
        forceLogShipment: {
          groupBy: forceLogGroupBy,
          findFirst: forceLogFindFirst,
        },
        ozoneExpressShipment: {
          groupBy: ozoneGroupBy,
          findFirst: ozoneFindFirst,
        },
        ameexShipment: {
          groupBy: ameexGroupBy,
          findFirst: ameexFindFirst,
        },
        olivraisonShipment: emptyDelegate(),
        cathedisShipment: emptyDelegate(),
        digylogShipment: emptyDelegate(),
        shippingCourierSuggestion: { create: suggestionCreate },
      } as never,
      { get: (key: string) => flags[key] } as never,
    );
  });

  it('returns one flat list of the eight couriers with form fields and status', async () => {
    sendit.getStatus.mockResolvedValue({
      connected: true,
      connectedAt: '2026-07-16T09:00:00.000Z',
      message: 'Sendit account is connected',
    });

    const result = await service.list('store-1');
    const byCode = (code: string) =>
      result.companies.find((company) => company.code === code);

    expect(result).not.toHaveProperty('countries');
    expect(result.companies.map((company) => company.code)).toEqual([
      'ameex',
      'sendit',
      'olivraison',
      'ozoneexpress',
      'cathedis',
      'digylog',
      'forcelog',
      'quicklivraison',
    ]);
    expect(result.companies[0]).not.toHaveProperty('countryCode');
    expect(byCode('sendit')).toMatchObject({
      connected: true,
      connectedAt: '2026-07-16T09:00:00.000Z',
    });
    expect(byCode('forcelog')).toMatchObject({
      analyticsAvailable: true,
      totalShipments: 0,
      activeShipments: 0,
    });
    expect(byCode('olivraison')).toMatchObject({
      name: 'Olivraison',
      connected: false,
      analyticsAvailable: true,
    });
    expect(byCode('cathedis')).toMatchObject({ name: 'Cathedis' });
    for (const courier of [
      sendit,
      quickLivraison,
      forceLog,
      ozoneExpress,
      ameex,
      olivraison,
      cathedis,
      digylog,
    ]) {
      expect(courier.getStatus).toHaveBeenCalledWith('store-1');
    }
    expect(result.summary).toEqual({
      connectedCouriers: 1,
      totalShipments: 0,
      activeShipments: 0,
    });
  });

  it('adds local provider metrics and supports catalog filters', async () => {
    sendit.getStatus.mockResolvedValue({
      connected: true,
      connectedAt: '2026-07-16T09:00:00.000Z',
      message: 'Sendit account is connected',
    });
    quickLivraison.getStatus.mockResolvedValue({
      connected: true,
      connectedAt: '2026-07-16T09:00:00.000Z',
      message: 'QuickLivraison account is connected',
    });
    senditGroupBy.mockResolvedValue([
      {
        normalizedStatus: 'DELIVERED',
        _count: { _all: 8 },
      },
      {
        normalizedStatus: 'IN_TRANSIT',
        _count: { _all: 2 },
      },
    ]);
    quickGroupBy.mockResolvedValue([
      {
        normalizedStatus: 'PENDING',
        _count: { _all: 3 },
      },
    ]);

    const result = await service.list('store-1', {
      search: 'quick',
      connected: true,
    });

    expect(result.summary).toEqual({
      connectedCouriers: 2,
      totalShipments: 13,
      activeShipments: 5,
    });
    expect(result.companies).toEqual([
      expect.objectContaining({
        code: 'quicklivraison',
        analyticsAvailable: true,
        totalShipments: 3,
        activeShipments: 3,
      }),
    ]);
  });

  it('uses secure_text metadata for sensitive values and never returns credentials', async () => {
    const result = await service.list('store-1');
    const byCode = (code: string) =>
      result.companies.find((company) => company.code === code);
    const forceLogCompany = byCode('forcelog');
    const ozoneCompany = byCode('ozoneexpress');

    expect(forceLogCompany?.authFields).toEqual([
      expect.objectContaining({
        key: 'apiKey',
        inputType: 'secure_text',
        sensitive: true,
      }),
    ]);
    expect(ozoneCompany?.authFields).toEqual([
      expect.objectContaining({
        key: 'customerId',
        inputType: 'text',
        sensitive: false,
      }),
      expect.objectContaining({
        key: 'apiKey',
        inputType: 'secure_text',
        sensitive: true,
      }),
    ]);
    expect(byCode('olivraison')?.authFields).toEqual([
      expect.objectContaining({ key: 'apiKey', inputType: 'text' }),
      expect.objectContaining({
        key: 'secretKey',
        inputType: 'secure_text',
        sensitive: true,
      }),
    ]);
    expect(byCode('cathedis')?.authFields).toEqual([
      expect.objectContaining({ key: 'username', inputType: 'text' }),
      expect.objectContaining({
        key: 'password',
        inputType: 'secure_text',
        sensitive: true,
      }),
    ]);
    expect(JSON.stringify(result)).not.toContain('encryptedPassword');
    expect(JSON.stringify(result)).not.toContain('encryptedApiKey');
  });

  it('dispatches generic connections to the selected provider', async () => {
    await expect(
      service.connect(
        'store-1',
        'ozoneexpress',
        { customerId: '12345', apiKey: 'secret' },
        'user-1',
      ),
    ).resolves.toEqual({
      companyCode: 'ozoneexpress',
      connected: true,
      connectedAt: '2026-07-16T10:30:00.000Z',
      message: 'OzoneExpress account is connected',
    });
    expect(ozoneExpress.connect).toHaveBeenCalledWith('store-1', {
      customerId: '12345',
      apiKey: 'secret',
    });
  });

  it('routes the new couriers with the store and the connecting user', async () => {
    await service.connect(
      'store-1',
      'olivraison',
      { apiKey: 'key', secretKey: 'secret' },
      'user-1',
    );
    await service.connect(
      'store-1',
      'cathedis',
      { username: 'name', password: 'pass' },
      'user-1',
    );
    expect(olivraison.connect).toHaveBeenCalledWith('store-1', 'user-1', {
      apiKey: 'key',
      secretKey: 'secret',
    });
    expect(cathedis.connect).toHaveBeenCalledWith('store-1', 'user-1', {
      username: 'name',
      password: 'pass',
    });
    await expect(
      service.disconnect('store-1', 'cathedis'),
    ).resolves.toMatchObject({ companyCode: 'cathedis', connected: false });
    expect(cathedis.disconnect).toHaveBeenCalledWith('store-1');
    await service.connect('store-1', 'digylog', { apiKey: 'token' }, 'user-1');
    expect(digylog.connect).toHaveBeenCalledWith('store-1', 'user-1', {
      apiKey: 'token',
    });
  });

  it('rejects missing and provider-inappropriate credential fields', async () => {
    await expect(
      service.connect('store-1', 'forcelog', {}, 'user-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.connect('store-1', 'cathedis', { username: 'name' }, 'user-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.connect(
        'store-1',
        'olivraison',
        { apiKey: 'key', secretKey: 'secret', password: 'x' },
        'user-1',
      ),
    ).rejects.toThrow('Unexpected credential fields for olivraison: password');
    await expect(
      service.connect(
        'store-1',
        'forcelog',
        { apiKey: 'secret', customerId: 'not-allowed' },
        'user-1',
      ),
    ).rejects.toThrow('Unexpected credential fields for forcelog: customerId');
    expect(forceLog.connect).not.toHaveBeenCalled();
    expect(cathedis.connect).not.toHaveBeenCalled();
    expect(olivraison.connect).not.toHaveBeenCalled();
  });

  it('disconnects generically and rejects unknown company codes', async () => {
    await expect(
      service.disconnect('store-1', 'quicklivraison'),
    ).resolves.toMatchObject({
      companyCode: 'quicklivraison',
      connected: false,
    });
    expect(quickLivraison.disconnect).toHaveBeenCalledWith('store-1');
    await expect(
      service.disconnect('store-1', 'unknown'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('stores a courier suggestion without contacting a provider', async () => {
    suggestionCreate.mockResolvedValue({
      id: 'suggestion-1',
      courierName: 'Example Courier',
      website: 'https://example.ma',
      countryCode: 'MA',
      notes: 'Please add it',
      status: 'PENDING',
      createdAt: new Date('2026-08-14T00:00:00Z'),
    });

    await expect(
      service.suggestCourier('user-1', {
        courierName: 'Example Courier',
        website: 'https://example.ma',
        countryCode: 'MA',
        notes: 'Please add it',
      }),
    ).resolves.toEqual({
      id: 'suggestion-1',
      courierName: 'Example Courier',
      website: 'https://example.ma',
      countryCode: 'MA',
      notes: 'Please add it',
      status: 'PENDING',
      createdAt: '2026-08-14T00:00:00.000Z',
    });
  });

  describe('until Olivraison, Cathedis and Digylog are switched on', () => {
    beforeEach(() => {
      flags = {};
    });

    it('hides them from the connect list', async () => {
      const result = await service.list('store-1');
      expect(result.companies.map((company) => company.code)).toEqual([
        'ameex',
        'sendit',
        'ozoneexpress',
        'forcelog',
        'quicklivraison',
      ]);
    });

    it('still lists one a store is already connected to, so it can disconnect', async () => {
      cathedis.getStatus.mockResolvedValue({
        connected: true,
        connectedAt: '2026-12-01T00:00:00.000Z',
        message: 'Cathedis account is connected',
      });
      const result = await service.list('store-1');
      expect(result.companies.map((company) => company.code)).toContain(
        'cathedis',
      );
      await expect(
        service.disconnect('store-1', 'cathedis'),
      ).resolves.toMatchObject({ connected: false });
    });

    it('refuses new connections with COURIER_NOT_AVAILABLE', async () => {
      const attempt = service.connect(
        'store-1',
        'olivraison',
        { apiKey: 'key', secretKey: 'secret' },
        'user-1',
      );
      await expect(attempt).rejects.toBeInstanceOf(NotFoundException);
      await expect(attempt).rejects.toMatchObject({
        response: { reason: 'COURIER_NOT_AVAILABLE' },
      });
      expect(olivraison.connect).not.toHaveBeenCalled();
    });

    it('turns each courier on separately', async () => {
      flags = { CATHEDIS_ENABLED: 'true' };
      const codes = (await service.list('store-1')).companies.map(
        (company) => company.code,
      );
      expect(codes).toContain('cathedis');
      expect(codes).not.toContain('olivraison');
    });
  });
});
