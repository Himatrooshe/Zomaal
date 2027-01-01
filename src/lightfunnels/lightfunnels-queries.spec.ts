import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The names below were checked against the Lightfunnels API on 2027-01-01. */
describe('Lightfunnels queries', () => {
  const files = [
    'lightfunnels/lightfunnels-data.service.ts',
    'ecommerce/lightfunnels-revenue.adapter.ts',
    'ecommerce/lightfunnels-fulfillment.adapter.ts',
    'ecommerce/lightfunnels-order-timeline.adapter.ts',
  ];
  const queries = files.flatMap((file) => [
    ...readFileSync(join(__dirname, '..', file), 'utf8').matchAll(
      /`\s*query (\w+)[\s\S]*?`/g,
    ),
  ]);

  it.each(queries.map(([text, name]) => [name, text]))(
    '%s asks for exact dates and existing address fields',
    (_name, text) => {
      // Without a format the answer is text such as "a day ago".
      expect(text).not.toMatch(/\b(created|updated|cancelled)_at\s/);
      const address = /shipping_address \{([^}]*)\}/.exec(text)?.[1] ?? '';
      const known = 'first_name last_name phone line1 line2 city country';
      for (const field of address.split(/\s+/).filter(Boolean))
        expect(known.split(' ')).toContain(field);
    },
  );

  it('covers every query', () => expect(queries).toHaveLength(9));
});
