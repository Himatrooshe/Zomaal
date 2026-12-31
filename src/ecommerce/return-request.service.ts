import { CurrencyService } from '../currency/currency.service';
import {
  requiredCurrencyConverter,
  type RequiredCurrencyConverter,
} from '../currency/required-currency-converter';
import {
  conditionSnapshot,
  publicConditionEntries,
  type ConditionInput,
} from './order-condition.service';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  ReturnRequestStatus,
  MediaAssetPurpose,
  WarehouseProductKind,
} from '@prisma/client';
import { dateInZone } from '../common/calendar-date.util';
import { ProductCondition } from './constants/product-condition';
import { OrderEventType } from './constants/order-event-type';
import { COURIER_PARCEL_CTE } from './courier-billing.util';
import { addUtcDays, validateRange } from './ecommerce.service';
import { PrismaService } from '../prisma/prisma.service';
import { StoreAccessService } from '../access/store-access.service';
import type { StoreAccess } from '../access/store-access.service';
import { EcommerceService } from './ecommerce.service';
import { EcommerceOrderFinancialService } from './ecommerce-order-financial.service';
import { CustomerRiskService } from '../customers/customer-risk.service';
import { conditionLoss } from './condition-loss.util';
import {
  INCOMING_RETURN_STATUSES,
  type DetectReturnDto,
  type DetectedReturnResponseDto,
  type ReturnCourierStatusDto,
  type ReturnListFilter,
  type ReturnListQueryDto,
  type ReturnListResponseDto,
  type VerifyReturnDto,
  type VerifiedReturnResponseDto,
} from './dto/return-request.dto';

// A NEED_VERIFICATION return request older than this is presented as
// DELAYED on the Returns list. Not a stored status — computed at read
// time, so there is no background job needed to flip it, and it self-heals
// the moment it's verified.
const DELAYED_AFTER_MS = 2 * 24 * 60 * 60 * 1000; // 2 days

// Conditions that put the product back on sale (ON_HAND stock).
const SELLABLE_CONDITIONS = new Set<string>([
  ProductCondition.GOOD,
  ProductCondition.RETURNED,
]);

// Search matches are resolved to order IDs first; a search this broad is
// not a search any more.
const MAX_SEARCH_ORDERS = 5000;

type ReturnBucket = 'INCOMING' | 'NEED_VERIFICATION' | 'DELAYED' | 'PROCESSED';

type CardLine = {
  name: string;
  warehouseVariant?: {
    title: string;
    product: { name: string; kind: WarehouseProductKind };
  } | null;
};

/** Variant of the linked Zomaal product; null when there is nothing to add. */
export function variantNameOf(line: CardLine): string | null {
  const variant = line.warehouseVariant;
  if (!variant || variant.product.kind === WarehouseProductKind.BUNDLE)
    return null;
  const title = variant.title?.trim();
  return title && title !== 'Default' ? title : null;
}

export function productNameOf(line: CardLine): string {
  return line.warehouseVariant?.product.name ?? line.name;
}

/** The units of a line the customer kept (Mark as Sold), if any. */
function soldEntryOf(line: { conditionAllocations?: unknown }) {
  return conditionSnapshot(line.conditionAllocations)?.entries.find(
    (entry) => entry.condition === ProductCondition.SOLD,
  );
}

/** "Product – Variant" for list cards. */
export function productLabel(line: CardLine): string {
  const variant = variantNameOf(line);
  return variant ? `${productNameOf(line)} – ${variant}` : productNameOf(line);
}

function orderSearch(
  storeId: string,
  term: string,
): Prisma.EcommerceOrderWhereInput[] {
  const phoneTerms = [
    ...new Set([
      term,
      ...(/^[+\d\s().-]+$/.test(term) ? [term.replace(/[^\d+]/g, '')] : []),
    ]),
  ].filter((phone) => /\d/.test(phone));
  return [
    { id: term },
    { externalOrderId: { contains: term, mode: 'insensitive' } },
    { orderName: { contains: term, mode: 'insensitive' } },
    { manualCustomerName: { contains: term, mode: 'insensitive' } },
    ...phoneTerms.map((phone) => ({
      manualCustomerPhone: { contains: phone },
    })),
    {
      customer: {
        is: {
          storeId,
          OR: [
            { name: { contains: term, mode: 'insensitive' } },
            ...phoneTerms.map((phone) => ({ phone: { contains: phone } })),
          ],
        },
      },
    },
    // The courier's tracking number (the return number shown on screen).
    {
      dispatch: {
        is: {
          OR: [
            { merchantTracking: { contains: term, mode: 'insensitive' } },
            { providerTracking: { contains: term, mode: 'insensitive' } },
            ...(
              [
                'senditShipment',
                'quickLivraisonShipment',
                'forceLogShipment',
                'ozoneExpressShipment',
                'olivraisonShipment',
                'cathedisShipment',
                'digylogShipment',
              ] as const
            ).map((relation) => ({
              [relation]: {
                is: { providerCode: { contains: term, mode: 'insensitive' } },
              },
            })),
          ],
        },
      },
    },
  ];
}

/** Prefer PRODUCT_MAIN on the variant, else on the parent product. */
const orderLineImageInclude = {
  warehouseVariant: {
    include: {
      media: {
        where: { purpose: MediaAssetPurpose.PRODUCT_MAIN },
        orderBy: { position: 'asc' as const },
        take: 1,
        select: { id: true },
      },
      product: {
        include: {
          bundleComponents: {
            include: { componentVariant: { include: { product: true } } },
          },
          media: {
            where: { purpose: MediaAssetPurpose.PRODUCT_MAIN },
            orderBy: { position: 'asc' as const },
            take: 1,
            select: { id: true },
          },
        },
      },
    },
  },
} satisfies Prisma.EcommerceOrderLineInclude;

const returnRequestWithLinesInclude = {
  lines: {
    include: {
      orderLine: { include: orderLineImageInclude },
    },
  },
} satisfies Prisma.ReturnRequestInclude;

type OrderLineForLoss = {
  conditionAllocations?: unknown;
  id: string;
  quantity: number;
  totalPrice: Prisma.Decimal;
  condition: string | null;
  damageCost: Prisma.Decimal | null;
  warehouseVariant?: { costPrice: Prisma.Decimal } | null;
};

type OrderLineWithImage = Prisma.EcommerceOrderLineGetPayload<{
  include: typeof orderLineImageInclude;
}>;
type ReturnWithLines = Prisma.ReturnRequestGetPayload<{
  include: typeof returnRequestWithLinesInclude;
}>;
type ReturnOrder = {
  id: string;
  connectionId: string;
  orderName: string | null;
  currency: string;
  manualCustomerName: string | null;
  manualCustomerPhone: string | null;
  manualShippingAddress: string | null;
};

@Injectable()
export class ReturnRequestService {
  private readonly logger = new Logger(ReturnRequestService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ecommerceService: EcommerceService,
    private readonly financialService: EcommerceOrderFinancialService,
    private readonly customerRisk: CustomerRiskService,
    private readonly storeAccess: StoreAccessService,
    private readonly currency?: CurrencyService,
  ) {}

  /**
   * Scan screen + Return Detected screen's data source. Resolution order:
   * 1. dto.orderId, if given directly (the client already resolved it via
   *    GET .../search and the user tapped a result).
   * 2. Otherwise, the same scan resolution EcommerceService.scan() uses —
   *    a Zomaal shipment QR or a raw courier tracking number, covering
   *    both ZOMAAL_COURIER and PLATFORM_TRACKING orders.
   * 3. Otherwise, an order ID/name match — the Scan screen's own "Or enter
   *    order ID manually" fallback.
   * Finds an existing open (NEED_VERIFICATION) ReturnRequest for the
   * matched order, or creates one covering every line on the order.
   */
  async detect(
    userId: string,
    dto: DetectReturnDto,
    access?: StoreAccess,
  ): Promise<DetectedReturnResponseDto> {
    const store = await this.requireStore(userId, access);
    const order = await this.resolveOrder(userId, store.id, dto);
    const convert = requiredCurrencyConverter(this.currency);
    const deliveryCost =
      await this.financialService.resolveEffectiveShippingCost(order.id);
    // Resolve required rates before creating a return or recording customer risk.
    await this.computeLoss(
      order.lines,
      deliveryCost,
      order.currency,
      store.baseCurrency,
      convert,
    );

    let returnRequest = await this.prisma.returnRequest.findFirst({
      where: {
        orderId: order.id,
        status: ReturnRequestStatus.NEED_VERIFICATION,
      },
      include: returnRequestWithLinesInclude,
    });
    // True only when THIS call's create() actually won — not when it lost
    // the race below and re-read someone else's row, which would otherwise
    // double-count the same return against the customer's risk score.
    let isNewReturn = false;

    if (!returnRequest) {
      try {
        returnRequest = await this.prisma.returnRequest.create({
          data: {
            orderId: order.id,
            detectedVia: dto.orderId ? 'MANUAL' : 'SCAN',
            scannedValue: dto.value,
            lines: {
              create: order.lines.map((line) => ({
                orderLineId: line.id,
                quantity: line.quantity,
              })),
            },
          },
          include: returnRequestWithLinesInclude,
        });
        isNewReturn = true;
      } catch (error) {
        // Two concurrent detect() calls for the same order (double-tap on
        // the Scan screen, two staff scanning the same parcel) can both
        // pass the findFirst above seeing nothing yet — the partial unique
        // index on ReturnRequest(orderId) WHERE status='NEED_VERIFICATION'
        // (see prisma/migrations/*_open_unique_index) lets exactly one
        // create() win; the loser re-reads and returns the winner's row
        // instead of a 500.
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002'
        ) {
          returnRequest = await this.prisma.returnRequest.findFirstOrThrow({
            where: {
              orderId: order.id,
              status: ReturnRequestStatus.NEED_VERIFICATION,
            },
            include: returnRequestWithLinesInclude,
          });
        } else {
          throw error;
        }
      }
    }

    const customer = await this.resolveCustomer(userId, order);
    if (isNewReturn) {
      await this.recordReturnRisk(store.id, order, customer);
    }
    return this.present(
      userId,
      returnRequest,
      order,
      store.baseCurrency,
      customer,
      convert,
      deliveryCost,
    );
  }

  async get(
    userId: string,
    id: string,
    access?: StoreAccess,
  ): Promise<DetectedReturnResponseDto> {
    const store = await this.requireStore(userId, access);
    const request = await this.prisma.returnRequest.findFirst({
      where: { id, order: { connection: { storeId: store.id } } },
      include: { ...returnRequestWithLinesInclude, order: true },
    });
    if (!request) throw new NotFoundException('Return request not found');
    return this.present(userId, request, request.order, store.baseCurrency);
  }

  private async present(
    userId: string,
    returnRequest: ReturnWithLines,
    order: ReturnOrder,
    baseCurrency: string,
    providedCustomer?: {
      name: string | null;
      phone: string | null;
      address: string | null;
    },
    convert = requiredCurrencyConverter(this.currency),
    providedDeliveryCost?: Prisma.Decimal,
  ): Promise<DetectedReturnResponseDto> {
    const customer =
      providedCustomer ?? (await this.resolveCustomer(userId, order));
    const deliveryCost =
      providedDeliveryCost ??
      (await this.financialService.resolveEffectiveShippingCost(order.id));
    const lines = returnRequest.lines.map((rl) => rl.orderLine);
    const markedSold = new Map(
      returnRequest.lines.map((rl) => [rl.orderLineId, rl.markedSoldAt]),
    );
    const courier = await this.courierStatuses([order.id]);

    return {
      currency: order.currency,
      returnRequestId: returnRequest.id,
      orderId: order.id,
      orderName: order.orderName,
      status: this.presentStatus(returnRequest),
      courierStatus: courier.get(order.id) ?? null,
      detectedAt: returnRequest.createdAt.toISOString(),
      customerName: customer.name,
      customerPhone: customer.phone,
      address: customer.address,
      reason: returnRequest.reason ?? null,
      products: lines.map((line) => ({
        orderLineId: line.id,
        productCode: line.warehouseVariant?.productCode ?? null,
        name: line.name,
        productName: productNameOf(line),
        variantName: variantNameOf(line),
        quantity: line.quantity,
        unitPrice: line.unitPrice.toFixed(2),
        totalPrice: line.totalPrice.toFixed(2),
        soldQuantity: soldEntryOf(line)?.quantity ?? 0,
        markedSoldAt: soldEntryOf(line)
          ? (markedSold.get(line.id)?.toISOString() ?? null)
          : null,
        imageUrl: this.resolveLineImageUrl(line),
        condition: line.condition,
        allocations: publicConditionEntries(line.conditionAllocations),
        conditionComplete:
          conditionSnapshot(line.conditionAllocations)?.completed ?? null,
        conditionRevision: line.conditionRevision,
        kind: line.warehouseVariant?.product.kind ?? null,
        components: (line.warehouseVariant?.product.bundleComponents ?? []).map(
          (c) => ({
            componentVariantId: c.componentVariant.id,
            productCode: c.componentVariant.productCode,
            productName: c.componentVariant.product.name,
            variantTitle: c.componentVariant.title,
            quantityPerPack: c.quantity,
            quantity: c.quantity * line.quantity,
          }),
        ),
      })),
      lossSummary: await this.computeLoss(
        lines,
        deliveryCost,
        order.currency,
        baseCurrency,
        convert,
      ),
    };
  }

  /**
   * Return Detected screen's Confirm/Save. Records each line's condition
   * via EcommerceService.recordProductConditionByLineId — the exact same
   * inventory-movement + damage-loss-financial-event logic as the existing
   * per-order condition endpoint, never duplicated here. Once every line on
   * the return request has a recorded condition, the request auto-advances
   * to PROCESSED.
   */
  async verify(
    userId: string,
    returnRequestId: string,
    dto: VerifyReturnDto,
    access?: StoreAccess,
  ): Promise<VerifiedReturnResponseDto> {
    const store = await this.requireStore(userId, access);
    const returnRequest = await this.prisma.returnRequest.findFirst({
      where: {
        id: returnRequestId,
        order: { connection: { storeId: store.id } },
      },
      include: { lines: true, order: { select: { id: true, currency: true } } },
    });
    if (!returnRequest) {
      throw new NotFoundException('Return request not found');
    }

    const lineIds = new Set(returnRequest.lines.map((l) => l.orderLineId));
    for (const input of dto.lines) {
      if (!lineIds.has(input.orderLineId))
        throw new BadRequestException(
          'Order line is not part of this return request',
        );
    }
    const convert = requiredCurrencyConverter(this.currency);
    // Preflight the cost rate and shipping conversion before committing conditions.
    await convert(
      new Prisma.Decimal(1),
      store.baseCurrency,
      returnRequest.order.currency,
    );
    const deliveryCost =
      await this.financialService.resolveEffectiveShippingCost(
        returnRequest.orderId,
      );
    await this.ecommerceService.verifyProductConditions(
      store.id,
      returnRequest.orderId,
      dto.lines,
      { returnRequestId, reason: dto.reason },
    );

    const updated = await this.prisma.returnRequest.findUniqueOrThrow({
      where: { id: returnRequest.id },
      include: {
        lines: {
          include: {
            orderLine: {
              include: { warehouseVariant: { select: { costPrice: true } } },
            },
          },
        },
      },
    });

    const lines = updated.lines.map((rl) => rl.orderLine);
    const allVerified = lines.every(
      (line) =>
        conditionSnapshot(line.conditionAllocations)?.completed ??
        line.condition !== null,
    );

    return {
      currency: returnRequest.order.currency,
      returnRequestId: updated.id,
      status: allVerified ? 'PROCESSED' : 'NEED_VERIFICATION',
      lossSummary: await this.computeLoss(
        lines,
        deliveryCost,
        returnRequest.order.currency,
        store.baseCurrency,
        convert,
      ),
    };
  }

  /**
   * "Mark as Sold" on the Return Detected screen (partial delivery): the
   * customer kept `quantity` units of this product and paid for them cash on
   * delivery; the rest of the parcel comes back. Final (no undo). Steps, each
   * idempotent so a retry or double tap completes without repeating work:
   * 1. book the partial sale (order financial ledger; revenue for the kept
   *    units only),
   * 2. record SOLD for those units in the line's condition allocations (the
   *    other units keep, or later get, Good/Damaged/Missing),
   * 3. take the kept units out of stock as delivered,
   * 4. stamp the product and add "Partially delivered" to the timeline.
   */
  async markSold(
    userId: string,
    returnRequestId: string,
    orderLineId: string,
    requestedQuantity?: number,
    access?: StoreAccess,
  ): Promise<DetectedReturnResponseDto> {
    const store = await this.requireStore(userId, access);
    const request = await this.prisma.returnRequest.findFirst({
      where: {
        id: returnRequestId,
        order: { connection: { storeId: store.id } },
      },
      include: {
        order: { select: { id: true, orderName: true } },
        lines: { include: { orderLine: true } },
      },
    });
    if (!request) throw new NotFoundException('Return request not found');
    const member = request.lines.find((rl) => rl.orderLineId === orderLineId);
    if (!member)
      throw new NotFoundException('Product is not part of this return');

    const line = member.orderLine;
    const snapshot = conditionSnapshot(line.conditionAllocations);
    const entries = snapshot?.entries ?? [];
    const soldEntry = entries.find(
      (entry) => entry.condition === ProductCondition.SOLD,
    );
    let quantity: number;
    let inputs: ConditionInput[] | null = null;

    if (soldEntry) {
      quantity = soldEntry.quantity;
      if (requestedQuantity !== undefined && requestedQuantity !== quantity)
        throw new ConflictException(
          `This product is already marked as sold (${quantity} kept by the customer)`,
        );
    } else {
      quantity = requestedQuantity ?? line.quantity;
      if (quantity < 1 || quantity > line.quantity)
        throw new BadRequestException(
          `Quantity kept must be between 1 and ${line.quantity}`,
        );
      if (entries.some((entry) => entry.componentVariantId !== null))
        throw new ConflictException(
          'This pack has conditions per component; a pack can only be marked as sold as a whole before its components are checked',
        );
      // Units already recorded as Good/Returned were not really back if the
      // customer kept them: take the kept units from those first.
      let shortfall =
        quantity -
        (line.quantity - entries.reduce((sum, e) => sum + e.quantity, 0));
      const kept = entries.map((entry) => ({ ...entry }));
      for (const entry of kept) {
        if (shortfall <= 0) break;
        if (!SELLABLE_CONDITIONS.has(entry.condition)) continue;
        const take = Math.min(entry.quantity, shortfall);
        entry.quantity -= take;
        shortfall -= take;
      }
      if (shortfall > 0)
        throw new ConflictException(
          'Not enough units left: change the condition of the damaged or missing units first',
        );
      inputs = [
        { orderLineId, condition: ProductCondition.SOLD, quantity },
        ...kept
          .filter((entry) => entry.quantity > 0)
          .map((entry) => ({
            orderLineId,
            condition: entry.condition,
            quantity: entry.quantity,
            ...(entry.damageCost !== null
              ? { damageCost: Number(entry.damageCost) }
              : {}),
          })),
      ];
    }

    await this.financialService.recognizePartialSale(
      request.orderId,
      orderLineId,
      quantity,
    );
    if (inputs) {
      await this.ecommerceService.verifyProductConditions(
        store.id,
        request.orderId,
        inputs,
        { returnRequestId },
      );
    }

    await this.financialService.consumeSoldStock(store.id, orderLineId);

    const now = new Date();
    const stamped = await this.prisma.returnRequestLine.updateMany({
      where: { id: member.id, markedSoldAt: null },
      data: { markedSoldAt: now, markedSoldByUserId: userId },
    });
    if (stamped.count > 0 || member.markedSoldAt === null) {
      await this.prisma.ecommerceOrderEvent.upsert({
        where: {
          orderId_providerEventId: {
            orderId: request.orderId,
            providerEventId: `system-partial-delivery-${orderLineId}`,
          },
        },
        create: {
          orderId: request.orderId,
          providerEventId: `system-partial-delivery-${orderLineId}`,
          source: 'SYSTEM',
          type: OrderEventType.PARTIALLY_DELIVERED,
          title: 'Partially delivered',
          message: `Customer kept ${quantity} × ${line.name}; the rest is returned`,
          actor: 'MERCHANT',
          metadata: { returnRequestId, orderLineId, quantity },
          occurredAt: now,
          synthetic: false,
        },
        update: {},
      });
    }

    await this.settleIfEverythingKept(
      userId,
      store.id,
      request.orderId,
      request.lines,
    );

    return this.get(userId, returnRequestId, access);
  }

  /**
   * When the customer kept every product, the order was in fact delivered:
   * add a Delivered timeline entry (the order's status becomes Delivered),
   * and take the return back off the customer's risk count. Runs once per
   * order: the timeline entry's unique key is the guard.
   */
  private async settleIfEverythingKept(
    userId: string,
    storeId: string,
    orderId: string,
    members: { orderLineId: string }[],
  ) {
    const lines = await this.prisma.ecommerceOrderLine.findMany({
      where: { id: { in: members.map((member) => member.orderLineId) } },
      select: { quantity: true, conditionAllocations: true },
    });
    const everythingKept =
      lines.length > 0 &&
      lines.every(
        (line) => (soldEntryOf(line)?.quantity ?? 0) >= line.quantity,
      );
    if (!everythingKept) return;
    const inserted = await this.prisma.ecommerceOrderEvent.createMany({
      data: [
        {
          orderId,
          providerEventId: `system-kept-everything-${orderId}`,
          source: 'SYSTEM',
          type: OrderEventType.DELIVERED,
          title: 'Delivered',
          message: 'The customer kept every product (marked as sold)',
          actor: 'MERCHANT',
          occurredAt: new Date(),
          synthetic: false,
        },
      ],
      skipDuplicates: true,
    });
    if (inserted.count === 0) return;
    try {
      const order = await this.prisma.ecommerceOrder.findUniqueOrThrow({
        where: { id: orderId },
        select: {
          id: true,
          customerId: true,
          connectionId: true,
          manualCustomerName: true,
          manualCustomerPhone: true,
          manualShippingAddress: true,
        },
      });
      const customerId = await this.riskCustomerId(
        storeId,
        order,
        await this.resolveCustomer(userId, order),
      );
      if (customerId)
        await this.customerRisk.decrementRiskCounter(
          storeId,
          customerId,
          'RETURNS',
        );
    } catch (error) {
      // Risk bookkeeping never fails Mark as Sold.
      this.logger.warn(
        `Return risk not reverted for order ${orderId}: ${String(error)}`,
      );
    }
  }

  /**
   * Returns screen: the four cards, filter counts and the list. Scanned
   * returns (ReturnRequest) date by detection; INCOMING rows are parcels the
   * courier reports as coming back that were never scanned, dated by the
   * courier's last status change. DELAYED is derived (open > 2 days).
   */
  async list(
    userId: string,
    query: ReturnListQueryDto,
    access?: StoreAccess,
  ): Promise<ReturnListResponseDto> {
    const store = await this.requireStore(userId, access);
    const range = validateRange(query);
    const delayedCutoff = new Date(Date.now() - DELAYED_AFTER_MS);
    const filter: ReturnListFilter = query.status ?? 'ALL';
    const page = query.page || 1;
    const limit = query.limit || 20;

    let orderIds: string[] | null = null;
    const term = query.search?.trim();
    if (term) {
      orderIds = (
        await this.prisma.ecommerceOrder.findMany({
          where: {
            connection: { storeId: store.id },
            OR: orderSearch(store.id, term),
          },
          select: { id: true },
          take: MAX_SEARCH_ORDERS,
        })
      ).map((order) => order.id);
    }

    const source = returnSourceSql(store.id, delayedCutoff, range, orderIds);
    type BucketRow = {
      bucket: ReturnBucket;
      currency: string;
      orders: number;
      value: Prisma.Decimal;
    };
    const bucketsOf = (sql: Prisma.Sql) =>
      this.prisma.$queryRaw<BucketRow[]>(Prisma.sql`
        ${sql}
        SELECT bucket, currency, COUNT(*)::int AS orders,
          COALESCE(SUM(value), 0) AS value
        FROM return_source GROUP BY 1, 2
      `);
    // Cards cover the store for the selected dates; the filter counts and
    // the list also follow the search.
    const [summaryRows, searchRows, pageRows, confirmOrders] =
      await Promise.all([
        bucketsOf(returnSourceSql(store.id, delayedCutoff, range, null)),
        orderIds === null ? Promise.resolve(null) : bucketsOf(source),
        this.prisma.$queryRaw<
          {
            returnRequestId: string | null;
            orderId: string;
            at: Date;
            bucket: ReturnBucket;
            currency: string;
            value: Prisma.Decimal;
          }[]
        >(Prisma.sql`
        ${source}
        SELECT "returnRequestId", "orderId", at, bucket, currency, value
        FROM return_source
        ${filter === 'ALL' ? Prisma.empty : Prisma.sql`WHERE bucket = ${filter}`}
        ORDER BY at DESC NULLS LAST, "orderId"
        LIMIT ${limit} OFFSET ${(page - 1) * limit}
      `),
        this.prisma.ecommerceOrder.groupBy({
          by: ['currency'],
          where: {
            connection: { storeId: store.id },
            financialStatus: 'PENDING',
            codAmount: { not: null },
            status: { not: 'CANCELLED' },
          },
          _sum: { totalCollected: true },
          _count: true,
        }),
      ]);

    const convert = requiredCurrencyConverter(this.currency);
    const zero = () => ({ value: new Prisma.Decimal(0), orders: 0 });
    const cards: Record<
      ReturnBucket,
      { value: Prisma.Decimal; orders: number }
    > = {
      INCOMING: zero(),
      NEED_VERIFICATION: zero(),
      DELAYED: zero(),
      PROCESSED: zero(),
    };
    for (const row of summaryRows) {
      const card = cards[row.bucket];
      card.orders += Number(row.orders);
      card.value = card.value.plus(
        await convert(row.value, row.currency, store.baseCurrency),
      );
    }
    let confirmValue = new Prisma.Decimal(0);
    let confirmCount = 0;
    for (const row of confirmOrders) {
      confirmValue = confirmValue.plus(
        await convert(
          row._sum.totalCollected ?? new Prisma.Decimal(0),
          row.currency,
          store.baseCurrency,
        ),
      );
      confirmCount += row._count;
    }

    const pending = {
      value: cards.NEED_VERIFICATION.value.plus(cards.DELAYED.value),
      orders: cards.NEED_VERIFICATION.orders + cards.DELAYED.orders,
    };
    const total = {
      value: cards.INCOMING.value
        .plus(pending.value)
        .plus(cards.PROCESSED.value),
      orders: cards.INCOMING.orders + pending.orders + cards.PROCESSED.orders,
    };
    const card = (c: { value: Prisma.Decimal; orders: number }) => ({
      value: c.value.toFixed(2),
      orders: c.orders,
    });
    const countOf = (bucket: ReturnBucket) =>
      (searchRows ?? summaryRows)
        .filter((row) => row.bucket === bucket)
        .reduce((sum, row) => sum + Number(row.orders), 0);
    const counts = {
      incoming: countOf('INCOMING'),
      needVerification: countOf('NEED_VERIFICATION'),
      delayed: countOf('DELAYED'),
      processed: countOf('PROCESSED'),
      all: 0,
    };
    counts.all =
      counts.incoming +
      counts.needVerification +
      counts.delayed +
      counts.processed;

    return {
      currency: store.baseCurrency,
      summary: {
        totalReturns: card(total),
        incomingReturns: card(cards.INCOMING),
        verifiedOrders: card(cards.PROCESSED),
        pendingVerification: card(pending),
        totalOrderConfirm: {
          value: confirmValue.toFixed(2),
          orders: confirmCount,
        },
      },
      counts,
      data: await this.presentListRows(pageRows, store.baseCurrency, convert),
      total:
        filter === 'ALL'
          ? counts.all
          : filter === 'INCOMING'
            ? counts.incoming
            : filter === 'NEED_VERIFICATION'
              ? counts.needVerification
              : filter === 'DELAYED'
                ? counts.delayed
                : counts.processed,
      page,
      limit,
    };
  }

  private async presentListRows(
    rows: {
      returnRequestId: string | null;
      orderId: string;
      at: Date;
      bucket: ReturnBucket;
      currency: string;
      value: Prisma.Decimal;
    }[],
    baseCurrency: string,
    convert: RequiredCurrencyConverter,
  ) {
    if (!rows.length) return [];
    const orderIds = [...new Set(rows.map((row) => row.orderId))];
    const requestIds = rows
      .map((row) => row.returnRequestId)
      .filter((id): id is string => id !== null);
    const cardLineInclude = {
      warehouseVariant: {
        select: {
          title: true,
          product: { select: { name: true, kind: true } },
        },
      },
    } satisfies Prisma.EcommerceOrderLineInclude;
    const [orders, requestLines, couriers] = await Promise.all([
      this.prisma.ecommerceOrder.findMany({
        where: { id: { in: orderIds } },
        select: {
          id: true,
          orderName: true,
          manualCustomerName: true,
          manualCustomerPhone: true,
          customer: { select: { name: true, phone: true } },
          lines: {
            include: cardLineInclude,
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          },
        },
      }),
      requestIds.length
        ? this.prisma.returnRequestLine.findMany({
            where: { returnRequestId: { in: requestIds } },
            select: { returnRequestId: true, orderLineId: true },
          })
        : Promise.resolve([]),
      this.courierStatuses(orderIds),
    ]);
    const orderById = new Map(orders.map((order) => [order.id, order]));
    const returnedLineIds = new Map<string, Set<string>>();
    for (const rl of requestLines) {
      const set = returnedLineIds.get(rl.returnRequestId) ?? new Set();
      set.add(rl.orderLineId);
      returnedLineIds.set(rl.returnRequestId, set);
    }

    return Promise.all(
      rows.map(async (row) => {
        const order = orderById.get(row.orderId);
        const members = row.returnRequestId
          ? returnedLineIds.get(row.returnRequestId)
          : null;
        const lines = (order?.lines ?? []).filter(
          (line) => !members || members.has(line.id),
        );
        const first = lines[0];
        return {
          returnRequestId: row.returnRequestId,
          orderId: row.orderId,
          orderName: order?.orderName ?? null,
          customerName:
            order?.manualCustomerName ?? order?.customer?.name ?? null,
          customerPhone:
            order?.manualCustomerPhone ?? order?.customer?.phone ?? null,
          productSummary: first
            ? lines.length > 1
              ? `${productLabel(first)} +${lines.length - 1} more`
              : productLabel(first)
            : 'No products',
          status: row.bucket,
          value: (await convert(row.value, row.currency, baseCurrency)).toFixed(
            2,
          ),
          courierStatus: couriers.get(row.orderId) ?? null,
          createdAt: (row.at ?? new Date(0)).toISOString(),
        };
      }),
    );
  }

  /** Current courier parcel status for each order shipped through a courier. */
  private async courierStatuses(
    orderIds: string[],
  ): Promise<Map<string, ReturnCourierStatusDto>> {
    if (!orderIds.length) return new Map();
    const rows = await this.prisma.$queryRaw<
      {
        orderId: string;
        courier: string;
        status: string;
        statusAt: Date | null;
        trackingNumber: string | null;
      }[]
    >(Prisma.sql`
      ${COURIER_PARCEL_CTE}
      SELECT "orderId", courier, "normalizedStatus"::text AS status, "statusAt", "trackingNumber"
      FROM courier_parcel
      WHERE "orderId" IN (${Prisma.join(orderIds)})
        AND "normalizedStatus" IS NOT NULL
    `);
    return new Map(
      rows.map((row) => [
        row.orderId,
        {
          courier: row.courier,
          status: row.status,
          statusAt: row.statusAt ? new Date(row.statusAt).toISOString() : null,
          trackingNumber: row.trackingNumber?.trim() || null,
        },
      ]),
    );
  }

  /**
   * Manual Verification screen's search box. Order ID/name matches every
   * platform. Customer name/phone matches manual fields and the linked
   * Customer captured during platform sync. Legacy orders without either
   * source remain searchable by order identifiers; no live provider call.
   */
  async search(userId: string, q: string, access?: StoreAccess) {
    if (typeof q !== 'string' || !q.trim()) {
      throw new BadRequestException('A non-empty search query is required');
    }
    const term = q.trim();
    const store = await this.requireStore(userId, access);
    const orders = await this.prisma.ecommerceOrder.findMany({
      where: {
        connection: { storeId: store.id },
        OR: orderSearch(store.id, term),
      },
      take: 20,
      orderBy: { processedAt: 'desc' },
      select: {
        id: true,
        orderName: true,
        externalOrderId: true,
        manualCustomerName: true,
        manualCustomerPhone: true,
        customer: { select: { name: true, phone: true } },
      },
    });
    return {
      data: orders.map((o) => ({
        orderId: o.id,
        orderName: o.orderName,
        externalOrderId: o.externalOrderId,
        customerName: o.manualCustomerName ?? o.customer?.name ?? null,
        customerPhone: o.manualCustomerPhone ?? o.customer?.phone ?? null,
      })),
    };
  }

  private async resolveOrder(
    userId: string,
    storeId: string,
    dto: DetectReturnDto,
  ) {
    const linesInclude = { lines: { include: orderLineImageInclude } };

    if (dto.orderId) {
      const order = await this.prisma.ecommerceOrder.findFirst({
        where: { id: dto.orderId, connection: { storeId } },
        include: linesInclude,
      });
      if (!order) throw new NotFoundException('Order not found');
      return order;
    }

    const trimmedValue = dto.value.trim();
    try {
      const scanned = await this.ecommerceService.resolveScannedCode(
        userId,
        trimmedValue,
      );
      const order = await this.prisma.ecommerceOrder.findFirst({
        where: { id: scanned.orderId, connection: { storeId } },
        include: linesInclude,
      });
      if (order) return order;
    } catch (error) {
      if (!(error instanceof NotFoundException)) throw error;
      if (trimmedValue.startsWith('{')) throw error;
    }
    const candidates = await this.prisma.ecommerceOrder.findMany({
      where: {
        connection: { storeId },
        OR: [
          { id: trimmedValue },
          { externalOrderId: trimmedValue },
          { orderName: trimmedValue },
        ],
      },
      take: 2,
      include: linesInclude,
    });
    if (candidates.length > 1)
      throw new ConflictException(
        'Order reference is ambiguous; select an order explicitly',
      );
    if (candidates[0]) return candidates[0];
    throw new NotFoundException('No order matches this code');
  }

  /**
   * Prefers the order's already-linked customerId (set at sync/creation
   * time); falls back to resolving by phone for orders synced before the
   * Customer module existed. Never fails detect() over risk tracking.
   */
  private async recordReturnRisk(
    storeId: string,
    order: { id: string; customerId: string | null },
    customer: {
      name: string | null;
      phone: string | null;
      address: string | null;
    },
  ): Promise<void> {
    const customerId = await this.riskCustomerId(storeId, order, customer);
    if (!customerId) return;

    await this.customerRisk
      .incrementRiskCounter(storeId, customerId, 'RETURNS')
      .catch(() => undefined);
  }

  /** The customer a return counts against (same lookup as detect). */
  private async riskCustomerId(
    storeId: string,
    order: { customerId: string | null },
    customer: {
      name: string | null;
      phone: string | null;
      address: string | null;
    },
  ): Promise<string | null> {
    return (
      order.customerId ??
      (
        await this.customerRisk.upsertCustomer({
          storeId,
          phone: customer.phone,
          name: customer.name,
          address: customer.address,
        })
      )?.id ??
      null
    );
  }

  private async resolveCustomer(
    userId: string,
    order: {
      id: string;
      connectionId: string;
      manualCustomerName: string | null;
      manualCustomerPhone: string | null;
      manualShippingAddress: string | null;
    },
  ) {
    if (order.manualCustomerName || order.manualCustomerPhone) {
      return {
        name: order.manualCustomerName,
        phone: order.manualCustomerPhone,
        address: order.manualShippingAddress,
      };
    }
    try {
      const preview = await this.ecommerceService.getFulfillmentPreview(
        userId,
        order.id,
      );
      return {
        name: preview.recipientName,
        phone: preview.recipientPhone,
        address:
          [preview.address, preview.city, preview.country]
            .filter(Boolean)
            .join(', ') || null,
      };
    } catch {
      // Platform temporarily unreachable — the return can still be
      // processed without customer info displayed; never block on this.
      return { name: null, phone: null, address: null };
    }
  }

  private resolveLineImageUrl(line: OrderLineWithImage): string | null {
    const variantMediaId = line.warehouseVariant?.media?.[0]?.id;
    if (variantMediaId) {
      return `/warehouse/media/${variantMediaId}/content`;
    }
    const productMediaId = line.warehouseVariant?.product?.media?.[0]?.id;
    if (productMediaId) {
      return `/warehouse/media/${productMediaId}/content`;
    }
    return null;
  }

  private async computeLoss(
    lines: OrderLineForLoss[],
    deliveryCost: Prisma.Decimal,
    orderCurrency: string,
    baseCurrency: string,
    convert: RequiredCurrencyConverter,
  ) {
    // Units the customer kept were sold, not returned.
    const originalOrderValue = lines.reduce(
      (sum, line) =>
        sum.plus(line.totalPrice).minus(soldEntryOf(line)?.saleValue ?? 0),
      new Prisma.Decimal(0),
    );
    let itemLoss = new Prisma.Decimal(0);
    for (const line of lines) {
      const loss = conditionLoss(line);
      // Saved allocations and explicit damage amounts are already in order currency.
      // Legacy fallback purchase costs come from the warehouse in store currency.
      const inOrderCurrency =
        conditionSnapshot(line.conditionAllocations) !== null ||
        (line.condition === 'DAMAGED' && line.damageCost !== null);
      itemLoss = itemLoss.plus(
        inOrderCurrency
          ? loss
          : await convert(loss, baseCurrency, orderCurrency),
      );
    }
    return {
      originalOrderValue: originalOrderValue.toFixed(2),
      deliveryCost: deliveryCost.toFixed(2),
      netLoss: deliveryCost.plus(itemLoss).toFixed(2),
    };
  }

  private presentStatus(returnRequest: {
    status: ReturnRequestStatus;
    createdAt: Date;
  }): 'NEED_VERIFICATION' | 'DELAYED' | 'PROCESSED' {
    if (returnRequest.status === ReturnRequestStatus.PROCESSED) {
      return 'PROCESSED';
    }
    return returnRequest.createdAt.getTime() < Date.now() - DELAYED_AFTER_MS
      ? 'DELAYED'
      : 'NEED_VERIFICATION';
  }

  private async requireStore(
    userId: string,
    access?: StoreAccess,
  ): Promise<{ id: string; baseCurrency: string }> {
    // Reuse the permission guard's result only within this authenticated request.
    if (access?.userId === userId) {
      return { id: access.storeId, baseCurrency: access.baseCurrency };
    }
    const store = await this.storeAccess.requireStore(userId);
    return store;
  }
}

/**
 * Every return of the store, one row per return: scanned returns
 * (ReturnRequest) plus INCOMING parcels the courier reports as coming back
 * that no return was ever opened for. `value` is the returned products'
 * total in order currency; `at` drives the date filter.
 */
function returnSourceSql(
  storeId: string,
  delayedCutoff: Date,
  range: { from: string | null; to: string | null; timezone: string },
  orderIds: string[] | null,
): Prisma.Sql {
  const from = range.from ? dateInZone(range.from, range.timezone) : null;
  const to = range.to
    ? dateInZone(addUtcDays(range.to, 1), range.timezone)
    : null;
  const orderFilter =
    orderIds === null
      ? Prisma.empty
      : orderIds.length
        ? Prisma.sql`AND o."id" IN (${Prisma.join(orderIds)})`
        : Prisma.sql`AND FALSE`;
  return Prisma.sql`
    ${COURIER_PARCEL_CTE},
    all_returns AS (
      SELECT
        rr."id" AS "returnRequestId",
        rr."orderId" AS "orderId",
        rr."createdAt" AS at,
        CASE
          WHEN rr."status" = 'PROCESSED' THEN 'PROCESSED'
          WHEN rr."createdAt" <= ${delayedCutoff} THEN 'DELAYED'
          ELSE 'NEED_VERIFICATION'
        END AS bucket,
        o."currency" AS currency,
        (
          SELECT COALESCE(SUM(ol."totalPrice" - COALESCE((
            SELECT SUM((e->>'saleValue')::numeric)
            FROM jsonb_array_elements(COALESCE(ol."conditionAllocations"->'entries', '[]'::jsonb)) e
            WHERE e->>'condition' = 'SOLD'
          ), 0)), 0)
          FROM "ReturnRequestLine" rrl
          INNER JOIN "EcommerceOrderLine" ol ON ol."id" = rrl."orderLineId"
          WHERE rrl."returnRequestId" = rr."id"
        ) AS value
      FROM "ReturnRequest" rr
      INNER JOIN "EcommerceOrder" o ON o."id" = rr."orderId"
      INNER JOIN "EcommerceConnection" c ON c."id" = o."connectionId"
      WHERE c."storeId" = ${storeId} ${orderFilter}
        -- The customer kept everything (Mark as Sold): a delivery, not a return.
        AND EXISTS (
          SELECT 1
          FROM "ReturnRequestLine" rrl
          INNER JOIN "EcommerceOrderLine" ol ON ol."id" = rrl."orderLineId"
          WHERE rrl."returnRequestId" = rr."id"
            AND COALESCE((
              SELECT SUM((e->>'quantity')::int)
              FROM jsonb_array_elements(COALESCE(ol."conditionAllocations"->'entries', '[]'::jsonb)) e
              WHERE e->>'condition' = 'SOLD'
            ), 0) < ol."quantity"
        )
      UNION ALL
      SELECT
        NULL,
        o."id",
        cp."statusAt",
        'INCOMING',
        o."currency",
        (
          SELECT COALESCE(SUM(ol."totalPrice"), 0)
          FROM "EcommerceOrderLine" ol WHERE ol."orderId" = o."id"
        )
      FROM "EcommerceOrder" o
      INNER JOIN "EcommerceConnection" c ON c."id" = o."connectionId"
      INNER JOIN courier_parcel cp ON cp."orderId" = o."id"
      WHERE c."storeId" = ${storeId} ${orderFilter}
        AND cp."normalizedStatus"::text IN (${Prisma.join([...INCOMING_RETURN_STATUSES])})
        AND NOT EXISTS (
          SELECT 1 FROM "ReturnRequest" existing WHERE existing."orderId" = o."id"
        )
    ),
    return_source AS (
      SELECT * FROM all_returns
      WHERE TRUE
        ${from ? Prisma.sql`AND at >= ${from}` : Prisma.empty}
        ${to ? Prisma.sql`AND at < ${to}` : Prisma.empty}
    )
  `;
}
