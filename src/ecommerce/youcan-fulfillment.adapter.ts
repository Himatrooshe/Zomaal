import { BadGatewayException, Injectable } from '@nestjs/common';
import {
  EcommerceOrderStatus,
  EcommercePaymentStatus,
  EcommercePlatform,
  Prisma,
} from '@prisma/client';
import { YouCanConnectionService } from '../youcan/youcan-connection.service';
import {
  readYouCanLineProduct,
  readYouCanRecipient,
} from '../youcan/youcan-order-fields.util';
import { unwrapYouCanOrder } from '../youcan/youcan-order-response.util';
import type {
  EcommerceFulfillmentAdapter,
  EcommerceFulfillmentPreview,
  EcommerceOrderProducts,
} from './interfaces/ecommerce-fulfillment-adapter.interface';

interface RawYouCanFulfillmentOrder {
  id: string;
  ref: string | null;
  currency: string | null;
  total: string | number;
  status: string | null;
  status_new: string | null;
  status_object: { slug?: string } | null;
  payment_status_new: string | null;
  payment: { status_text?: string; status_object?: { slug?: string } } | null;
  shipping_status: string | null;
  shipping: { status_text?: string } | null;
  notes: string | null;
  variants: Array<{
    id?: string;
    quantity: number | string;
    price: number | string;
  }> | null;
}

@Injectable()
export class YouCanFulfillmentAdapter implements EcommerceFulfillmentAdapter {
  constructor(
    private readonly youCanConnectionService: YouCanConnectionService,
  ) {}

  async fetchFulfillmentPreview(
    userId: string,
    externalOrderId: string,
  ): Promise<EcommerceFulfillmentPreview> {
    const [response, storeCurrency] = await Promise.all([
      this.youCanConnectionService.getJsonForUser<unknown>(
        userId,
        `/orders/${externalOrderId}`,
        {
          include: 'customer,shipping,variants',
        },
      ),
      this.youCanConnectionService.getStoreCurrency(userId),
    ]);
    const order = unwrapYouCanOrder<RawYouCanFulfillmentOrder>(response);

    if (!order) {
      throw new BadGatewayException('YouCan order not found');
    }

    const data = order;
    const variants = Array.isArray(data.variants) ? data.variants : [];
    const recipient = readYouCanRecipient(data);

    const lineItems = variants.map((line) => {
      const product = readYouCanLineProduct(line);
      return {
        title: product.name ?? 'Unknown Product',
        sku: product.sku ?? '',
        quantity: Number(line.quantity) || 1,
      };
    });

    return {
      platform: EcommercePlatform.YOUCAN,
      externalOrderId: String(data.id),
      orderReference: data.ref || String(data.id),
      recipientName: recipient.name,
      recipientPhone: recipient.phone,
      address: recipient.address,
      city: recipient.city,
      country: recipient.country,
      currency: (data.currency || storeCurrency).toUpperCase(),
      codAmount: String(data.total || '0'),
      lineItems,
      notes: data.notes || null,
      status: this.mapOrderStatus(data),
      financialStatus: this.mapPaymentStatus(data),
      fulfillmentStatus:
        data.shipping_status || data.shipping?.status_text || 'unknown',
    };
  }

  async fetchOrderProducts(
    userId: string,
    externalOrderId: string,
  ): Promise<EcommerceOrderProducts> {
    const [response, storeCurrency] = await Promise.all([
      this.youCanConnectionService.getJsonForUser<unknown>(
        userId,
        `/orders/${externalOrderId}`,
        {
          include: 'variants',
        },
      ),
      this.youCanConnectionService.getStoreCurrency(userId),
    ]);
    const data = unwrapYouCanOrder<RawYouCanFulfillmentOrder>(response);
    if (!data) {
      throw new BadGatewayException('YouCan order not found');
    }

    const currency = (data.currency || storeCurrency).toUpperCase();
    const variants = Array.isArray(data.variants) ? data.variants : [];
    return {
      platform: EcommercePlatform.YOUCAN,
      externalOrderId: String(data.id),
      orderReference: data.ref || String(data.id),
      currency,
      complete: true,
      products: variants.map((item, index) => {
        const quantity = positiveQuantity(item.quantity);
        const unitPrice = decimalMoney(item.price);
        const product = readYouCanLineProduct(item);
        return {
          lineItemId: item.id || `${data.id}:${index + 1}`,
          productId: product.productId,
          variantId: product.variantId,
          title: product.name ?? 'Unknown Product',
          variantTitle: product.variantName,
          sku: product.sku,
          quantity,
          unitPrice,
          totalPrice:
            unitPrice === null
              ? null
              : new Prisma.Decimal(unitPrice).times(quantity).toFixed(4),
          currency,
          imageUrl: product.imageUrl,
        };
      }),
    };
  }

  private mapOrderStatus(
    order: RawYouCanFulfillmentOrder,
  ): EcommerceOrderStatus {
    const slug = (
      order.status_object?.slug ??
      order.status_new ??
      order.status ??
      ''
    ).toLowerCase();
    if (/cancel/.test(slug)) {
      return EcommerceOrderStatus.CANCELLED;
    }
    if (/closed|processed/.test(slug)) {
      return EcommerceOrderStatus.CLOSED;
    }
    if (/open/.test(slug) || slug === '1') {
      return EcommerceOrderStatus.OPEN;
    }
    return EcommerceOrderStatus.UNKNOWN;
  }

  private mapPaymentStatus(
    order: RawYouCanFulfillmentOrder,
  ): EcommercePaymentStatus {
    const slug = (
      order.payment?.status_object?.slug ??
      order.payment?.status_text ??
      order.payment_status_new ??
      ''
    )
      .trim()
      .toLowerCase()
      .replace(/[\s_]+/g, '-');

    switch (slug) {
      case 'paid':
      case 'captured':
        return EcommercePaymentStatus.PAID;
      case 'partially-paid':
        return EcommercePaymentStatus.PARTIALLY_PAID;
      case 'authorized':
        return EcommercePaymentStatus.AUTHORIZED;
      case 'pending':
      case 'unpaid':
        return EcommercePaymentStatus.PENDING;
      case 'refunded':
        return EcommercePaymentStatus.REFUNDED;
      case 'voided':
      case 'canceled':
      case 'cancelled':
        return EcommercePaymentStatus.VOIDED;
      case 'expired':
        return EcommercePaymentStatus.EXPIRED;
      default:
        return EcommercePaymentStatus.UNKNOWN;
    }
  }
}

function positiveQuantity(value: number | string): number {
  const quantity = Number(value);
  return Number.isInteger(quantity) && quantity > 0 ? quantity : 1;
}

function decimalMoney(value: number | string): string | null {
  try {
    return new Prisma.Decimal(value).toFixed(4);
  } catch {
    return null;
  }
}
