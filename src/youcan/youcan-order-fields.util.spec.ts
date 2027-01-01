import { readYouCanRecipient } from './youcan-order-fields.util';

describe('readYouCanRecipient', () => {
  const customer = {
    first_name: 'Test',
    last_name: 'Customer',
    phone: '+447700900123',
    city: null,
  };

  it('reads Arabic text and an address without a second line', () => {
    expect(
      readYouCanRecipient({
        customer,
        shipping: {
          address: {
            first_name: 'تجربة',
            last_name: 'زبون',
            phone: '+447700900124',
            first_line: 'شارع الاختبار 5',
            second_line: null,
            city: 'الرباط',
            country_name: null,
            country_code: 'MA',
          },
        },
      }),
    ).toEqual({
      name: 'تجربة زبون',
      phone: '+447700900124',
      address: 'شارع الاختبار 5',
      city: 'الرباط',
      country: 'MA',
    });
  });

  it.each([{ address: [] }, { address: null }, null])(
    'leaves the address empty when the order has none (%j)',
    (shipping) => {
      expect(readYouCanRecipient({ customer, shipping })).toEqual({
        name: 'Test Customer',
        phone: '+447700900123',
        address: null,
        city: null,
        country: null,
      });
    },
  );

  it('returns only empty values for an order without a customer', () => {
    expect(
      Object.values(readYouCanRecipient({ customer: null, shipping: {} })),
    ).toEqual([null, null, null, null, null]);
  });

  it('never joins the names of two people', () => {
    const shipping = { address: { first_name: 'Gift', last_name: null } };

    expect(readYouCanRecipient({ customer, shipping }).name).toBe('Gift');
  });
});
