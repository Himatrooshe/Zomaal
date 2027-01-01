/**
 * Where YouCan really keeps delivery and product data in an order, checked
 * against GET /orders and GET /orders/{id} on 2027-01-01. Both the order sync
 * and the parcel data read it here, so they cannot disagree.
 */
export interface YouCanRecipient {
  name: string | null;
  phone: string | null;
  address: string | null;
  city: string | null;
  country: string | null;
}

export function readYouCanRecipient(order: unknown): YouCanRecipient {
  const customer = child(order, 'customer');
  // An order without a delivery address has an empty array here.
  const raw = child(child(order, 'shipping'), 'address');
  const address: unknown = Array.isArray(raw) ? raw[0] : raw;

  return {
    // Never mix two people: a gift can have another name on the address.
    name: personName(address) ?? personName(customer),
    phone: text(address, 'phone') ?? text(customer, 'phone'),
    address: join(
      ', ',
      text(address, 'first_line'),
      text(address, 'second_line'),
    ),
    city: text(address, 'city') ?? text(customer, 'city'),
    country:
      text(address, 'country_name') ??
      text(address, 'country_code') ??
      text(customer, 'country'),
  };
}

export interface YouCanLineProduct {
  productId: string | null;
  variantId: string | null;
  name: string | null;
  /** Chosen options such as "L / Blue"; null for a product without options. */
  variantName: string | null;
  sku: string | null;
  imageUrl: string | null;
}

/** An order line holds only a price and a quantity; the rest is nested. */
export function readYouCanLineProduct(line: unknown): YouCanLineProduct {
  const variant = child(line, 'variant');
  const product = child(variant, 'product');
  const values = child(variant, 'values');
  const options = (Array.isArray(values) ? values : []).filter(
    (value): value is string =>
      typeof value === 'string' &&
      value.trim() !== '' &&
      value.trim().toLowerCase() !== 'default',
  );

  return {
    productId: text(product, 'id'),
    variantId: text(variant, 'id'),
    name: text(product, 'name'),
    variantName: options.join(' / ') || null,
    sku: text(variant, 'sku'),
    imageUrl:
      text(child(variant, 'image'), 'url') ?? text(product, 'thumbnail'),
  };
}

function personName(person: unknown): string | null {
  return (
    join(' ', text(person, 'first_name'), text(person, 'last_name')) ??
    text(person, 'full_name')
  );
}

function join(separator: string, ...parts: Array<string | null>) {
  return parts.filter(Boolean).join(separator) || null;
}

function child(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

function text(value: unknown, key: string): string | null {
  const found = child(value, key);
  if (typeof found === 'number') return String(found);
  return typeof found === 'string' ? found.trim() || null : null;
}
