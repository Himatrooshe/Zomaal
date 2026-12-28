import { WhatsAppTokenRenewalService } from './whatsapp-token-renewal.service';

describe('WhatsAppTokenRenewalService', () => {
  const findMany = jest.fn();
  const updateMany = jest.fn();
  const isEnabled = jest.fn();
  const renewAccessToken = jest.fn();
  const service = new WhatsAppTokenRenewalService(
    { whatsAppConnection: { findMany, updateMany } } as never,
    { isEnabled, renewAccessToken } as never,
    {
      decrypt: (value: string) => value.replace('enc:', ''),
      encrypt: (value: string) => `enc:${value}`,
    } as never,
  );
  const connection = (id: string) => ({
    id,
    storeId: `store-${id}`,
    wabaId: `waba-${id}`,
    encryptedAccessToken: `enc:old-${id}`,
  });

  beforeEach(() => {
    jest.resetAllMocks();
    isEnabled.mockReturnValue(true);
  });

  it('stores the renewed token only if the old one is still in place', async () => {
    const expiresAt = new Date('2030-03-01T00:00:00.000Z');
    findMany.mockResolvedValue([connection('1')]);
    renewAccessToken.mockResolvedValue({ accessToken: 'new-1', expiresAt });

    await expect(service.renewExpiring()).resolves.toEqual({
      due: 1,
      renewed: 1,
      failed: 0,
    });
    expect(renewAccessToken).toHaveBeenCalledWith('old-1');
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: '1', status: 'ACTIVE', encryptedAccessToken: 'enc:old-1' },
      data: {
        encryptedAccessToken: 'enc:new-1',
        accessTokenExpiresAt: expiresAt,
      },
    });
  });

  it('keeps the current token and continues when one renewal fails', async () => {
    findMany.mockResolvedValue([connection('1'), connection('2')]);
    renewAccessToken
      .mockRejectedValueOnce(new Error('unavailable'))
      .mockResolvedValueOnce({ accessToken: 'new-2', expiresAt: null });

    await expect(service.renewExpiring()).resolves.toEqual({
      due: 2,
      renewed: 1,
      failed: 1,
    });
    expect(updateMany).toHaveBeenCalledTimes(1);
  });

  it('does nothing while WhatsApp is disabled', async () => {
    isEnabled.mockReturnValue(false);

    await service.renewExpiring();

    expect(findMany).not.toHaveBeenCalled();
  });
});
