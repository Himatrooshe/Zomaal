import { groupByBusiness, LOGIN_BUSINESS_ID } from './ads-business.service';

const account = (
  id: string,
  businessId: string | null,
  businessName: string | null = null,
) => ({
  id,
  name: `Account ${id}`,
  currency: 'MAD',
  timezone: 'Asia/Dubai',
  businessId,
  businessName,
});

describe('groupByBusiness', () => {
  it('groups ad accounts by business and puts the rest under the login', () => {
    const businesses = groupByBusiness([
      account('1', 'b-1', 'Business one'),
      account('2', null),
      account('3', 'b-1', 'Business one'),
      account('4', 'b-2', null),
    ]);
    expect(
      businesses.map((b) => [
        b.id,
        b.name,
        b.kind,
        b.adAccounts.map((a) => a.id),
      ]),
    ).toEqual([
      ['b-1', 'Business one', 'BUSINESS', ['1', '3']],
      [LOGIN_BUSINESS_ID, null, 'LOGIN', ['2']],
      ['b-2', null, 'BUSINESS', ['4']],
    ]);
  });

  it('lists an ad account once even if the provider repeats it', () => {
    const [business] = groupByBusiness([
      account('1', 'b-1'),
      account('1', 'b-1'),
    ]);
    expect(business.adAccounts).toHaveLength(1);
  });

  it('returns nothing for no ad accounts', () => {
    expect(groupByBusiness([])).toEqual([]);
  });
});
