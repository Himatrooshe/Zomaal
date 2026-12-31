import { CurrencyService } from '../currency/currency.service';
import { requiredCurrencyConverter } from '../currency/required-currency-converter';
import { StoreAccessService } from '../access/store-access.service';
import { randomUUID } from 'node:crypto';
import {
  withOrderTransaction,
  isOrderTransaction,
} from '../prisma/order-transaction';
import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, ShippingShipmentStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { OrderStockService } from './order-stock.service';
import {
  ORDER_LINE_STOCK_INCLUDE,
  orderLineCosts,
  packagingMaterialIds,
  type OrderLineWithStock,
} from './order-stock.util';
import { resolvePackagingUnitCosts } from '../warehouse/packaging-cost.util';
import { OrderEventType } from './constants/order-event-type';
import { ProductCondition } from './constants/product-condition';
import { conditionSnapshot } from './order-condition.service';
import { refreshCodStatus } from './cod-status.util';
import { WhatsAppTriggerService } from '../whatsapp/whatsapp-trigger.service';
import {
  deriveTerminalOutcome,
  TERMINAL_FAILURE_EVENT_TYPES,
} from './order-status.util';

const TERMINAL_FAILURE_STATUSES = new Set<ShippingShipmentStatus>([
  ShippingShipmentStatus.CANCELLED,
  ShippingShipmentStatus.REFUSED,
  ShippingShipmentStatus.RETURNED_TO_SELLER,
  ShippingShipmentStatus.RETURNED_TO_WAREHOUSE,
  ShippingShipmentStatus.RETURN_INSPECTION,
  ShippingShipmentStatus.RETURNED_TO_STOCK,
]);

// The parcel travelled and came back, so the courier still charges for it.
// A plain cancellation may happen before pickup and costs nothing.
const SHIPPED_FAILURE_STATUSES = new Set<ShippingShipmentStatus>([
  ShippingShipmentStatus.REFUSED,
  ShippingShipmentStatus.RETURNED_TO_SELLER,
  ShippingShipmentStatus.RETURNED_TO_WAREHOUSE,
  ShippingShipmentStatus.RETURN_INSPECTION,
  ShippingShipmentStatus.RETURNED_TO_STOCK,
]);
const SHIPPED_FAILURE_EVENT_TYPES = new Set<string>([
  OrderEventType.DELIVERY_FAILED,
  OrderEventType.RETURNED,
]);

const SHIPMENT_SYNC_SELECT = {
  normalizedStatus: true,
  fee: true,
  currency: true,
  recipientPhone: true,
  recipientName: true,
  lastActionAt: true,
  providerUpdatedAt: true,
} as const;

const REVENUE_RECOGNIZED_KEY = 'revenue-recognized';
const REVENUE_REVERSED_KEY = 'revenue-reversed';
const SHIPPING_LOSS_KEY = 'shipping-loss';
export const PARTIAL_SALE_TYPE = 'PARTIAL_SALE';
const partialSaleKey = (orderLineId: string) => `partial-sale:${orderLineId}`;

type SyncReason =
  | 'NOT_DISPATCHED'
  | 'NO_CARRIER_STATUS_YET'
  | 'IN_PROGRESS'
  | 'DELIVERED'
  | 'CANCELLED';

/**
 * The "carrier status -> revenue/profit" engine. Financial events are an
 * append-only ledger (mirrors the EcommerceOrderEvent/InventoryMovement
 * pattern already used elsewhere in this codebase) — corrections add a new
 * event, nothing is ever overwritten.
 *
 * Triggers: the manual POST .../financials/sync, the four courier services
 * (syncFromDispatchId after they persist a normalizedStatus), and damage
 * recorded during EcommerceService.recordProductCondition. The same
 * DELIVERED / cancelled outcome also drives order stock (OrderStockService).
 */
@Injectable()
export class EcommerceOrderFinancialService {
  private readonly logger = new Logger(EcommerceOrderFinancialService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly orderStock: OrderStockService,
    private readonly whatsAppTrigger: WhatsAppTriggerService,
    private readonly storeAccess: StoreAccessService = new StoreAccessService(
      prisma,
    ),
    private readonly currency?: CurrencyService,
  ) {}

  forTransaction(prisma: PrismaService): EcommerceOrderFinancialService {
    return new EcommerceOrderFinancialService(
      prisma,
      this.orderStock.forTransaction(prisma),
      this.whatsAppTrigger,
      new StoreAccessService(prisma),
      this.currency,
    );
  }

  async syncFromAmeexShipmentId(shipmentId: string) {
    const shipment = await this.prisma.ameexShipment.findUnique({
      where: { id: shipmentId },
    });
    if (!shipment?.reference)
      return { applied: false, reason: 'NO_ORDER_REFERENCE' };
    const orders = await this.prisma.ecommerceOrder.findMany({
      where: {
        connection: { storeId: shipment.storeId },
        OR: [{ id: shipment.reference }, { orderName: shipment.reference }],
      },
      take: 2,
      select: { id: true, dispatch: { select: { id: true } } },
    });
    if (orders.length !== 1 || orders[0].dispatch)
      return {
        applied: false,
        reason:
          orders.length > 1
            ? 'AMBIGUOUS_ORDER_REFERENCE'
            : 'NO_MATCHING_UNDISPATCHED_ORDER',
      };
    return withOrderTransaction(this.prisma, orders[0].id, async (tx) => {
      const orderId = orders[0].id;
      const type =
        shipment.normalizedStatus === ShippingShipmentStatus.DELIVERED
          ? OrderEventType.DELIVERED
          : shipment.normalizedStatus === ShippingShipmentStatus.CANCELLED
            ? OrderEventType.ORDER_CANCELLED
            : shipment.normalizedStatus === ShippingShipmentStatus.REFUSED
              ? OrderEventType.DELIVERY_FAILED
              : TERMINAL_FAILURE_STATUSES.has(shipment.normalizedStatus)
                ? OrderEventType.RETURNED
                : shipment.normalizedStatus === ShippingShipmentStatus.PICKED_UP
                  ? OrderEventType.PICKED_UP
                  : OrderEventType.IN_TRANSIT;
      const occurredAt =
        shipment.providerUpdatedAt ??
        shipment.lastActionAt ??
        shipment.updatedAt;
      const providerEventId = `ameex:${shipment.id}:${shipment.normalizedStatus}:${occurredAt.getTime()}`;
      await tx.ecommerceOrderEvent.upsert({
        where: { orderId_providerEventId: { orderId, providerEventId } },
        create: {
          orderId,
          providerEventId,
          source: 'SYSTEM',
          type,
          title: `Ameex ${shipment.normalizedStatus}`,
          occurredAt,
          metadata: {
            number: shipment.providerCode,
            carrier: 'AMEEX',
            shipmentId: shipment.id,
            fee: shipment.fee?.toFixed(4) ?? null,
            currency: shipment.currency,
          },
        },
        update: {},
      });
      const scoped = this.forTransaction(tx);
      if (
        !TERMINAL_FAILURE_STATUSES.has(shipment.normalizedStatus) &&
        shipment.normalizedStatus !== ShippingShipmentStatus.DELIVERED
      )
        await new OrderStockService(tx).reserveOrder(orderId);
      return scoped.syncFromTimelineEvents(orderId);
    });
  }

  /** Customer message for the new courier status; never blocks the ledger. */
  private async queueWhatsApp(
    orderId: string,
    shipment: {
      normalizedStatus: ShippingShipmentStatus;
      recipientPhone: string | null;
      recipientName: string | null;
      lastActionAt: Date | null;
      providerUpdatedAt: Date | null;
    },
  ): Promise<void> {
    try {
      await this.whatsAppTrigger.onShipmentStatus({
        orderId,
        status: shipment.normalizedStatus,
        statusChangedAt: shipment.lastActionAt ?? shipment.providerUpdatedAt,
        recipientPhone: shipment.recipientPhone,
        recipientName: shipment.recipientName,
      });
    } catch (err) {
      this.logger.warn(
        `WhatsApp queue failed for order ${orderId}: ${(err as Error).message}`,
      );
    }
  }

  /** Stock and ledger follow the same carrier outcome in one atomic transaction. */
  private async syncStock(
    orderId: string,
    outcome: 'DELIVERED' | 'CANCELLED',
    deliveredAt?: Date,
  ) {
    try {
      if (outcome === 'DELIVERED') {
        // After a partial delivery the kept units already left stock and the
        // rest came back; a late courier "delivered" must not deduct them.
        if (await this.hasPartialSale(orderId)) return;
        await this.orderStock.deliverOrder(orderId, deliveredAt);
      } else {
        await this.orderStock.releaseOrder(orderId);
      }
    } catch (error) {
      this.logger.error(
        `Order stock sync (${outcome}) failed for order ${orderId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw error;
    }
  }

  private async syncCodStatus(orderId: string) {
    try {
      await refreshCodStatus(this.prisma, orderId);
    } catch (error) {
      this.logger.error(
        `COD status sync failed for order ${orderId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      // PostgreSQL rejects everything after a failed statement, so going on
      // would only hide a conflict that the order transaction can retry.
      throw error;
    }
  }

  async getSummary(userId: string, orderId: string) {
    const { storeId } = await this.storeAccess.require(userId);
    const order = await this.prisma.ecommerceOrder.findFirst({
      where: { id: orderId, connection: { storeId } },
      select: { id: true, currency: true },
    });
    if (!order) {
      throw new NotFoundException('Order not found');
    }

    const events = await this.prisma.ecommerceOrderFinancialEvent.findMany({
      where: { orderId: order.id },
      orderBy: { createdAt: 'asc' },
    });

    let revenue = new Prisma.Decimal(0);
    let productCost = new Prisma.Decimal(0);
    let shippingCost = new Prisma.Decimal(0);
    let damageCost = new Prisma.Decimal(0);
    let giftCost = new Prisma.Decimal(0);
    let packagingCost = new Prisma.Decimal(0);
    let netProfit = new Prisma.Decimal(0);

    for (const event of events) {
      netProfit = netProfit.plus(event.netProfitImpact);
      if (
        event.type === 'REVENUE_RECOGNIZED' ||
        event.type === 'REVENUE_REINSTATED'
      ) {
        revenue = revenue.plus(event.revenue);
        productCost = productCost.plus(event.productCost);
        shippingCost = shippingCost.plus(event.shippingCost);
        giftCost = giftCost.plus(event.giftCost);
        packagingCost = packagingCost.plus(event.packagingCost);
      } else if (event.type === 'REVENUE_REVERSED') {
        revenue = revenue.minus(event.revenue);
        productCost = productCost.minus(event.productCost);
        shippingCost = shippingCost.minus(event.shippingCost);
      } else if (event.type === 'DAMAGE_LOSS') {
        damageCost = damageCost.plus(event.damageCost);
      } else if (event.type === 'SHIPPING_LOSS') {
        shippingCost = shippingCost.plus(event.shippingCost);
      } else if (event.type === PARTIAL_SALE_TYPE) {
        revenue = revenue.plus(event.revenue);
        productCost = productCost.plus(event.productCost);
        giftCost = giftCost.plus(event.giftCost);
      }
    }

    return {
      orderId: order.id,
      currency: order.currency,
      revenue: revenue.toFixed(2),
      productCost: productCost.toFixed(2),
      shippingCost: shippingCost.toFixed(2),
      damageCost: damageCost.toFixed(2),
      giftCost: giftCost.toFixed(2),
      packagingCost: packagingCost.toFixed(2),
      netProfit: netProfit.toFixed(2),
      events: events.map((event) => ({
        id: event.id,
        type: event.type,
        revenue: event.revenue.toFixed(2),
        productCost: event.productCost.toFixed(2),
        shippingCost: event.shippingCost.toFixed(2),
        damageCost: event.damageCost.toFixed(2),
        giftCost: event.giftCost.toFixed(2),
        packagingCost: event.packagingCost.toFixed(2),
        netProfitImpact: event.netProfitImpact.toFixed(2),
        reason: event.reason,
        createdAt: event.createdAt.toISOString(),
      })),
    };
  }

  /**
   * User-facing entry point (the controller's manual "refresh" trigger):
   * resolves orderId -> dispatchId scoped to the caller's store, then
   * delegates to syncFromDispatchId — the same engine the courier
   * sync/webhook hooks call directly by dispatchId.
   */
  async syncFromDispatch(userId: string, orderId: string) {
    const { storeId } = await this.storeAccess.require(userId);
    const order = await this.prisma.ecommerceOrder.findFirst({
      where: { id: orderId, connection: { storeId } },
      select: { id: true, dispatch: { select: { id: true } } },
    });
    if (!order) {
      throw new NotFoundException('Order not found');
    }
    if (!order.dispatch) {
      // No Zomaal courier dispatch — most likely fulfilled via a 3rd-party
      // shipping plugin on Shopify/YouCan/Lightfunnels (any carrier: FedEx,
      // DHL, local couriers). Fall back to the order's Timeline data
      // instead of leaving revenue stuck at 0 forever.
      return withOrderTransaction(this.prisma, order.id, (tx) =>
        this.forTransaction(tx).syncFromTimelineEvents(order.id),
      );
    }
    return this.syncFromDispatchId(order.dispatch.id);
  }

  /**
   * Called whenever an order's timeline gains events. Dispatched orders are
   * already driven by the courier services, so only undispatched orders
   * (platform plugin or manual shipping) are evaluated here.
   */
  async syncUndispatchedOrder(orderId: string): Promise<void> {
    return withOrderTransaction(this.prisma, orderId, (tx) =>
      this.forTransaction(tx).syncUndispatchedOrderLocked(orderId),
    );
  }

  private async syncUndispatchedOrderLocked(orderId: string): Promise<void> {
    const order = await this.prisma.ecommerceOrder.findUnique({
      where: { id: orderId },
      select: { dispatch: { select: { id: true } } },
    });
    if (!order || order.dispatch) return;
    await this.syncFromTimelineEvents(orderId);
  }

  /**
   * Fallback revenue-recognition path for orders with no Zomaal dispatch.
   * Reads whichever OrderEventType events are already stored for this order
   * (populated by the Order Timeline feature — see
   * ecommerce-order-timeline.service.ts) and applies the exact same
   * revenue/reversal math as the dispatch-based path via
   * applyRevenueRecognition/applyRevenueReversal below, with one honest
   * substitution: we have no visibility into what a 3rd-party carrier
   * actually charged the merchant, so shippingCost falls back to
   * order.shipping (what the CUSTOMER was charged for shipping) exactly the
   * same way applyRevenueRecognition already falls back when shipmentFee is
   * null — this is a proxy, not necessarily the merchant's real cost, and
   * is documented as such on OrderFinancialSummaryDto.shippingCost.
   *
   * Runs from POST .../financials/sync and automatically whenever the
   * timeline stores events (syncUndispatchedOrder).
   */
  private async syncFromTimelineEvents(orderId: string) {
    const events = await this.prisma.ecommerceOrderEvent.findMany({
      where: { orderId },
      select: { type: true, occurredAt: true, metadata: true },
    });
    if (events.length === 0) {
      return { applied: false, reason: 'NOT_DISPATCHED' as SyncReason };
    }

    // deriveTerminalOutcome, not deriveCurrentStatus — the latter's
    // severity-ranked priority list puts DELIVERED ahead of RETURNED
    // unconditionally, which would leave a delivered-then-returned order's
    // revenue permanently recognized and never reversed. This picks
    // whichever of DELIVERED/terminal-failure actually happened last.
    const currentStatus = deriveTerminalOutcome(events);

    if (currentStatus === OrderEventType.DELIVERED) {
      const order = await this.prisma.ecommerceOrder.findUniqueOrThrow({
        where: { id: orderId },
        select: {
          id: true,
          currency: true,
          totalCollected: true,
          shipping: true,
          connection: { select: { store: { select: { baseCurrency: true } } } },
          lines: { include: ORDER_LINE_STOCK_INCLUDE },
        },
      });
      const latest = [...events]
        .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime())
        .find(
          (e) =>
            (e.metadata as { carrier?: string } | null)?.carrier === 'AMEEX',
        );
      const meta = latest?.metadata as
        | { fee?: string | null; currency?: string }
        | null
        | undefined;
      const event = await this.applyRevenueRecognition(order, meta);
      const deliveredAt = events
        .filter((e) => e.type === OrderEventType.DELIVERED)
        .reduce(
          (latest, e) => (e.occurredAt > latest ? e.occurredAt : latest),
          new Date(0),
        );
      await this.syncStock(order.id, 'DELIVERED', deliveredAt);
      return {
        applied: event !== null,
        reason: 'DELIVERED' as SyncReason,
        shipmentStatus: currentStatus ?? undefined,
      };
    }

    if (currentStatus && TERMINAL_FAILURE_EVENT_TYPES.has(currentStatus)) {
      const order = await this.prisma.ecommerceOrder.findUniqueOrThrow({
        where: { id: orderId },
        select: { id: true, currency: true, shipping: true },
      });
      const event = await this.applyRevenueReversal(order.id, order.currency);
      if (SHIPPED_FAILURE_EVENT_TYPES.has(currentStatus)) {
        const latest = [...events]
          .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime())
          .find(
            (e) =>
              (e.metadata as { carrier?: string } | null)?.carrier === 'AMEEX',
          );
        const meta = latest?.metadata as
          | { fee?: string | null; currency?: string }
          | null
          | undefined;
        await this.applyShippingLoss(
          order.id,
          order.currency,
          order.shipping,
          meta,
        );
      }
      await this.syncStock(order.id, 'CANCELLED');
      return {
        applied: event !== null,
        reason: 'CANCELLED' as SyncReason,
        shipmentStatus: currentStatus ?? undefined,
      };
    }

    return {
      applied: false,
      reason: 'IN_PROGRESS' as SyncReason,
      shipmentStatus: currentStatus ?? undefined,
    };
  }

  /**
   * Core engine, keyed by dispatchId (no userId needed — a dispatch already
   * implies its store). This is what courier sync/webhook handlers call
   * directly right after persisting a shipment's normalizedStatus: reads
   * whichever courier shipment is linked and applies the matching financial
   * event. Idempotent — safe to call repeatedly without double counting.
   * Never throws for "nothing to do yet" states — those are expected, not
   * errors — only NOT_DISPATCHED/NO_CARRIER_STATUS_YET/IN_PROGRESS can occur
   * here since dispatchId is presumed to already exist.
   */
  /**
   * The real courier fee if dispatched via one of Zomaal's own couriers,
   * else the amount charged to the customer for shipping (order.shipping)
   * as a proxy — same fallback rule syncFromDispatchId/
   * applyRevenueRecognition use internally. Public so other features
   * needing "what did shipping actually cost this order" (currently
   * ReturnRequestService's Loss Summary preview) read the exact same
   * number the financial ledger does, rather than re-implementing the
   * courier-fee fallback chain a second time.
   */
  private async convertShipmentFee(
    shipment:
      | { fee?: Prisma.Decimal | string | null; currency?: string }
      | null
      | undefined,
    orderCurrency: string,
  ): Promise<Prisma.Decimal | null> {
    if (shipment?.fee == null) return null;
    return requiredCurrencyConverter(this.currency)(
      new Prisma.Decimal(shipment.fee),
      shipment.currency!,
      orderCurrency,
    );
  }

  async resolveEffectiveShippingCost(orderId: string): Promise<Prisma.Decimal> {
    const order = await this.prisma.ecommerceOrder.findUniqueOrThrow({
      where: { id: orderId },
      select: {
        shipping: true,
        currency: true,
        events: {
          where: { metadata: { path: ['carrier'], equals: 'AMEEX' } },
          orderBy: { occurredAt: 'desc' },
          take: 1,
          select: { metadata: true },
        },
        dispatch: {
          select: {
            senditShipment: { select: { fee: true, currency: true } },
            quickLivraisonShipment: { select: { fee: true, currency: true } },
            forceLogShipment: { select: { fee: true, currency: true } },
            ozoneExpressShipment: { select: { fee: true, currency: true } },
            olivraisonShipment: { select: { fee: true, currency: true } },
            cathedisShipment: { select: { fee: true, currency: true } },
            digylogShipment: { select: { fee: true, currency: true } },
          },
        },
      },
    });
    const fee = await this.convertShipmentFee(
      order.dispatch ? pickCourierShipment(order.dispatch) : null,
      order.currency,
    );
    const meta = order.events?.[0]?.metadata as
      | { fee?: string | null; currency?: string }
      | null
      | undefined;
    const ameexFee =
      fee === null ? await this.convertShipmentFee(meta, order.currency) : null;
    return fee ?? ameexFee ?? order.shipping;
  }

  async syncFromDispatchId(dispatchId: string) {
    if (isOrderTransaction(this.prisma))
      return this.syncFromDispatchIdLocked(dispatchId);
    const dispatch = await this.prisma.ecommerceOrderDispatch.findUnique({
      where: { id: dispatchId },
      select: { orderId: true },
    });
    if (!dispatch)
      return { applied: false, reason: 'NOT_DISPATCHED' as SyncReason };
    const result = await withOrderTransaction(
      this.prisma,
      dispatch.orderId,
      (tx) => this.forTransaction(tx).syncFromDispatchIdLocked(dispatchId),
    );
    // Notification writes/network calls run after the order transaction commits.
    const current = await this.prisma.ecommerceOrderDispatch.findUnique({
      where: { id: dispatchId },
      include: {
        senditShipment: { select: SHIPMENT_SYNC_SELECT },
        quickLivraisonShipment: { select: SHIPMENT_SYNC_SELECT },
        forceLogShipment: { select: SHIPMENT_SYNC_SELECT },
        ozoneExpressShipment: { select: SHIPMENT_SYNC_SELECT },
        olivraisonShipment: { select: SHIPMENT_SYNC_SELECT },
        cathedisShipment: { select: SHIPMENT_SYNC_SELECT },
        digylogShipment: { select: SHIPMENT_SYNC_SELECT },
      },
    });
    const shipment = current ? pickCourierShipment(current) : null;
    if (shipment) await this.queueWhatsApp(dispatch.orderId, shipment);
    return result;
  }

  /**
   * A courier status is saved before the order's ledger, stock and COD status.
   * If the process dies in between, the parcel is already final, so no later
   * status sync looks at it again. Finds those parcels and finishes them.
   */
  async repairInterruptedOutcomes(since: Date, limit = 200) {
    const failed = [...TERMINAL_FAILURE_STATUSES];
    const changedTo = (statuses: ShippingShipmentStatus[]) => {
      const is = {
        normalizedStatus: { in: statuses },
        updatedAt: { gte: since },
      };
      return {
        OR: [
          { senditShipment: { is } },
          { quickLivraisonShipment: { is } },
          { forceLogShipment: { is } },
          { ozoneExpressShipment: { is } },
          { olivraisonShipment: { is } },
          { cathedisShipment: { is } },
          { digylogShipment: { is } },
        ],
      };
    };
    const dispatches = await this.prisma.ecommerceOrderDispatch.findMany({
      where: {
        OR: [
          {
            ...changedTo([ShippingShipmentStatus.DELIVERED]),
            order: {
              financialEvents: {
                none: {
                  type: { in: ['REVENUE_RECOGNIZED', PARTIAL_SALE_TYPE] },
                },
              },
            },
          },
          {
            ...changedTo(failed),
            order: {
              OR: [
                { codStatus: 'PENDING' },
                { lines: { some: { stockStatus: 'RESERVED' } } },
              ],
            },
          },
        ],
      },
      select: { id: true },
      take: limit,
    });
    // Ameex parcels have no dispatch; they are matched by order reference.
    const ameex = await this.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT am."id" FROM "AmeexShipment" am
      WHERE am."updatedAt" >= ${since} AND am."reference" IS NOT NULL
        AND am."normalizedStatus" IN ('DELIVERED', ${Prisma.join(
          failed.map(
            (status) => Prisma.sql`${status}::"ShippingShipmentStatus"`,
          ),
        )})
        AND EXISTS (
          SELECT 1 FROM "EcommerceOrder" o
          INNER JOIN "EcommerceConnection" c ON c."id" = o."connectionId"
          WHERE c."storeId" = am."storeId"
            AND (o."id" = am."reference" OR o."orderName" = am."reference")
            AND NOT EXISTS (
              SELECT 1 FROM "EcommerceOrderDispatch" d WHERE d."orderId" = o."id"
            )
            AND CASE WHEN am."normalizedStatus" = 'DELIVERED' THEN NOT EXISTS (
              SELECT 1 FROM "EcommerceOrderFinancialEvent" f
              WHERE f."orderId" = o."id"
                AND f."type" IN ('REVENUE_RECOGNIZED', ${PARTIAL_SALE_TYPE})
            ) ELSE EXISTS (
              SELECT 1 FROM "EcommerceOrderLine" l
              WHERE l."orderId" = o."id" AND l."stockStatus" = 'RESERVED'
            ) END
        )
      LIMIT ${limit}`;
    const result = { repaired: 0, failed: 0 };
    const repair = async (parcel: string, run: () => Promise<unknown>) => {
      try {
        await run();
        result.repaired += 1;
      } catch (error) {
        result.failed += 1;
        this.logger.warn(
          `Could not finish ${parcel}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    };
    for (const { id } of dispatches)
      await repair(`dispatch ${id}`, () => this.syncFromDispatchId(id));
    for (const { id } of ameex)
      await repair(`Ameex parcel ${id}`, () =>
        this.syncFromAmeexShipmentId(id),
      );
    return result;
  }

  private async syncFromDispatchIdLocked(dispatchId: string) {
    const dispatch = await this.prisma.ecommerceOrderDispatch.findUnique({
      where: { id: dispatchId },
      include: {
        order: {
          include: {
            connection: {
              select: { store: { select: { baseCurrency: true } } },
            },
            lines: { include: ORDER_LINE_STOCK_INCLUDE },
          },
        },
        senditShipment: { select: SHIPMENT_SYNC_SELECT },
        quickLivraisonShipment: { select: SHIPMENT_SYNC_SELECT },
        forceLogShipment: { select: SHIPMENT_SYNC_SELECT },
        ozoneExpressShipment: { select: SHIPMENT_SYNC_SELECT },
        olivraisonShipment: { select: SHIPMENT_SYNC_SELECT },
        cathedisShipment: { select: SHIPMENT_SYNC_SELECT },
        digylogShipment: { select: SHIPMENT_SYNC_SELECT },
      },
    });
    if (!dispatch) {
      return { applied: false, reason: 'NOT_DISPATCHED' as SyncReason };
    }

    const shipment = pickCourierShipment(dispatch);
    if (!shipment) {
      return { applied: false, reason: 'NO_CARRIER_STATUS_YET' as SyncReason };
    }
    await this.syncCodStatus(dispatch.order.id);

    if (shipment.normalizedStatus === ShippingShipmentStatus.DELIVERED) {
      const event = await this.applyRevenueRecognition(
        dispatch.order,
        shipment,
      );
      await this.syncStock(dispatch.order.id, 'DELIVERED');
      return {
        applied: event !== null,
        reason: 'DELIVERED' as SyncReason,
        shipmentStatus: shipment.normalizedStatus,
      };
    }
    if (TERMINAL_FAILURE_STATUSES.has(shipment.normalizedStatus)) {
      const event = await this.applyRevenueReversal(
        dispatch.order.id,
        dispatch.order.currency,
      );
      if (SHIPPED_FAILURE_STATUSES.has(shipment.normalizedStatus)) {
        await this.applyShippingLoss(
          dispatch.order.id,
          dispatch.order.currency,
          dispatch.order.shipping,
          shipment,
        );
      }
      await this.syncStock(dispatch.order.id, 'CANCELLED');
      return {
        applied: event !== null,
        reason: 'CANCELLED' as SyncReason,
        shipmentStatus: shipment.normalizedStatus,
      };
    }
    return {
      applied: false,
      reason: 'IN_PROGRESS' as SyncReason,
      shipmentStatus: shipment.normalizedStatus,
    };
  }

  /**
   * Called by EcommerceService.recordProductCondition() when a line is
   * marked DAMAGED with a cost. Immutable once stored: re-recording the same
   * line with the same condition is a no-op (upsert keyed on lineId).
   */
  /**
   * Brings the booked loss for one order line to `targetLoss`. Events stay
   * immutable: only the difference from what is already booked is appended,
   * so a correction (e.g. Lost → Good) undoes the earlier loss instead of
   * stacking a second one, and an exact repeat writes nothing.
   */
  async setLineLoss(
    orderId: string,
    lineId: string,
    currency: string,
    targetLoss: Prisma.Decimal,
    reason: string,
    recordedAt: Date,
  ) {
    const lineKey = `damage-loss:${lineId}`;
    const booked = await this.prisma.ecommerceOrderFinancialEvent.aggregate({
      where: {
        orderId,
        type: 'DAMAGE_LOSS',
        OR: [
          { idempotencyKey: lineKey },
          { idempotencyKey: { startsWith: `${lineKey}:` } },
        ],
      },
      _sum: { damageCost: true },
    });
    const delta = targetLoss.minus(
      booked._sum.damageCost ?? new Prisma.Decimal(0),
    );
    if (delta.isZero()) return null;

    const idempotencyKey = booked._sum.damageCost
      ? `${lineKey}:${randomUUID()}`
      : lineKey;
    return this.prisma.ecommerceOrderFinancialEvent.upsert({
      where: {
        orderId_idempotencyKey: { orderId, idempotencyKey },
      },
      create: {
        orderId,
        type: 'DAMAGE_LOSS',
        createdAt: recordedAt,
        revenue: new Prisma.Decimal(0),
        productCost: new Prisma.Decimal(0),
        shippingCost: new Prisma.Decimal(0),
        damageCost: delta,
        netProfitImpact: delta.negated(),
        currency,
        reason,
        idempotencyKey,
      },
      update: {}, // events are immutable once stored — never overwrite
    });
  }

  /**
   * Partial delivery ("Mark as Sold" on a return): the customer kept
   * `quantity` units of one order line and paid for them cash on delivery.
   * Books one PARTIAL_SALE ledger event per line: the kept units' price
   * (after their share of any order-level discount; no delivery charge) as
   * revenue, minus their product and gift cost. The delivery cost stays
   * booked once by the courier outcome. Immutable and idempotent per line.
   */
  async recognizePartialSale(
    orderId: string,
    orderLineId: string,
    quantity: number,
  ) {
    return withOrderTransaction(this.prisma, orderId, (tx) =>
      this.forTransaction(tx).recognizePartialSaleLocked(
        orderId,
        orderLineId,
        quantity,
      ),
    );
  }

  private async recognizePartialSaleLocked(
    orderId: string,
    orderLineId: string,
    quantity: number,
  ) {
    const idempotencyKey = partialSaleKey(orderLineId);
    const existing = await this.prisma.ecommerceOrderFinancialEvent.findUnique({
      where: { orderId_idempotencyKey: { orderId, idempotencyKey } },
    });
    if (existing) return existing;

    const outcomes = await this.prisma.ecommerceOrderFinancialEvent.findMany({
      where: {
        orderId,
        type: {
          in: ['REVENUE_RECOGNIZED', 'REVENUE_REINSTATED', 'REVENUE_REVERSED'],
        },
      },
      select: { type: true },
    });
    const delivered = outcomes.reduce(
      (net, event) => net + (event.type === 'REVENUE_REVERSED' ? -1 : 1),
      0,
    );
    if (delivered > 0)
      throw new ConflictException(
        'This order is already counted as delivered in full',
      );

    const order = await this.prisma.ecommerceOrder.findUniqueOrThrow({
      where: { id: orderId },
      select: {
        id: true,
        currency: true,
        netSales: true,
        connection: { select: { store: { select: { baseCurrency: true } } } },
        lines: { include: ORDER_LINE_STOCK_INCLUDE },
      },
    });
    const line = order.lines.find((candidate) => candidate.id === orderLineId);
    if (!line) throw new NotFoundException('Order line not found');
    if (
      !Number.isSafeInteger(quantity) ||
      quantity < 1 ||
      quantity > line.quantity
    )
      throw new ConflictException('Kept quantity exceeds the ordered quantity');

    const zero = new Prisma.Decimal(0);
    const linesTotal = order.lines.reduce(
      (sum, candidate) => sum.plus(candidate.totalPrice),
      zero,
    );
    // Share of an order-level discount, never a markup.
    const discountFactor =
      linesTotal.gt(0) && order.netSales.gte(0) && order.netSales.lt(linesTotal)
        ? order.netSales.dividedBy(linesTotal)
        : new Prisma.Decimal(1);
    const revenue = line.totalPrice
      .times(quantity)
      .dividedBy(line.quantity)
      .times(discountFactor)
      .toDecimalPlaces(4);

    const convert = requiredCurrencyConverter(this.currency);
    const costs = orderLineCosts({ ...line, quantity }, new Map());
    const productCost = await convert(
      costs.productCost,
      order.connection.store.baseCurrency,
      order.currency,
    );
    const giftCost = await convert(
      costs.giftCost,
      order.connection.store.baseCurrency,
      order.currency,
    );

    return this.prisma.ecommerceOrderFinancialEvent.upsert({
      where: { orderId_idempotencyKey: { orderId, idempotencyKey } },
      create: {
        orderId,
        type: PARTIAL_SALE_TYPE,
        revenue,
        productCost,
        shippingCost: zero,
        damageCost: zero,
        giftCost,
        packagingCost: zero,
        netProfitImpact: revenue.minus(productCost).minus(giftCost),
        currency: order.currency,
        reason: `Customer kept ${quantity} × ${line.name} (partial delivery)`,
        idempotencyKey,
      },
      update: {},
    });
  }

  private async hasPartialSale(orderId: string): Promise<boolean> {
    const partial = await this.prisma.ecommerceOrderFinancialEvent.findFirst({
      where: { orderId, type: PARTIAL_SALE_TYPE },
      select: { id: true },
    });
    return partial !== null;
  }

  /**
   * Stock side of a partial delivery: the units recorded SOLD on the line
   * leave stock as delivered. A line already delivered earlier left stock
   * then, so nothing moves. Idempotent.
   */
  async consumeSoldStock(storeId: string, orderLineId: string) {
    const line = await this.prisma.ecommerceOrderLine.findUniqueOrThrow({
      where: { id: orderLineId },
      select: {
        id: true,
        stockStatus: true,
        conditionAllocations: true,
        order: { select: { id: true, orderName: true } },
      },
    });
    const sold = conditionSnapshot(line.conditionAllocations)?.entries.find(
      (entry) => entry.condition === ProductCondition.SOLD,
    );
    if (!sold || line.stockStatus === 'DELIVERED') return;
    await this.orderStock.consumeSoldUnits({
      storeId,
      orderLabel: line.order.orderName ?? line.order.id,
      lineId: line.id,
      units: sold.units.map((unit) => ({
        inventoryItemId: unit.inventoryItemId,
        quantity: unit.quantity,
        role: 'PRODUCT' as const,
      })),
    });
  }

  private async applyRevenueRecognition(
    order: {
      id: string;
      currency: string;
      connection: { store: { baseCurrency: string } };
      totalCollected: Prisma.Decimal;
      shipping: Prisma.Decimal;
      lines: OrderLineWithStock[];
    },
    shipment:
      | { fee?: Prisma.Decimal | string | null; currency?: string }
      | null
      | undefined,
  ) {
    // A partial delivery already booked what the customer kept; a later
    // courier "delivered" must not book the whole order on top of it.
    if (await this.hasPartialSale(order.id)) {
      this.logger.warn(
        `Order ${order.id} has a partial sale; full revenue recognition skipped`,
      );
      return null;
    }
    const existing = await this.prisma.ecommerceOrderFinancialEvent.findUnique({
      where: {
        orderId_idempotencyKey: {
          orderId: order.id,
          idempotencyKey: REVENUE_RECOGNIZED_KEY,
        },
      },
    });
    if (existing) {
      const reversal = await this.prisma.ecommerceOrderFinancialEvent.findFirst(
        {
          where: { orderId: order.id, type: 'REVENUE_REVERSED' },
          orderBy: { createdAt: 'desc' },
        },
      );
      if (!reversal) return existing;
      const idempotencyKey = `revenue-reinstated:${reversal.id}`;
      return this.prisma.ecommerceOrderFinancialEvent.upsert({
        where: {
          orderId_idempotencyKey: { orderId: order.id, idempotencyKey },
        },
        create: {
          orderId: order.id,
          type: 'REVENUE_REINSTATED',
          revenue: existing.revenue,
          productCost: existing.productCost,
          shippingCost: new Prisma.Decimal(0),
          giftCost: new Prisma.Decimal(0),
          packagingCost: new Prisma.Decimal(0),
          damageCost: new Prisma.Decimal(0),
          netProfitImpact: existing.revenue.minus(existing.productCost),
          currency: order.currency,
          reason:
            'Later courier delivery corrects a previous reversal; incurred costs retained',
          idempotencyKey,
        },
        update: {},
      });
    }

    // COGS from lines matched to a warehouse product: product, gift and
    // packaging. Unmatched lines contribute 0 — profit is understated, not
    // overstated, when the catalog link is missing.
    const convert = requiredCurrencyConverter(this.currency);
    const packagingUnitCosts = await resolvePackagingUnitCosts(
      this.prisma,
      packagingMaterialIds(order.lines),
      { targetCurrency: order.currency, convert },
    );
    const zero = new Prisma.Decimal(0);
    const costs = order.lines
      .map((line) => orderLineCosts(line, packagingUnitCosts))
      .reduce(
        (total, line) => ({
          productCost: total.productCost.plus(line.productCost),
          giftCost: total.giftCost.plus(line.giftCost),
          packagingCost: total.packagingCost.plus(line.packagingCost),
        }),
        { productCost: zero, giftCost: zero, packagingCost: zero },
      );
    for (const key of ['productCost', 'giftCost'] as const) {
      costs[key] = await convert(
        costs[key],
        order.connection.store.baseCurrency,
        order.currency,
      );
    }
    // Prefer the actual courier fee (merchant's real cost) over the shipping
    // amount charged to the customer, when known. Already booked as a
    // shipping loss (courier reported a failure first) → not charged twice.
    const shippingLoss =
      await this.prisma.ecommerceOrderFinancialEvent.findUnique({
        where: {
          orderId_idempotencyKey: {
            orderId: order.id,
            idempotencyKey: SHIPPING_LOSS_KEY,
          },
        },
        select: { id: true },
      });
    const shippingCost = shippingLoss
      ? new Prisma.Decimal(0)
      : ((await this.convertShipmentFee(shipment, order.currency)) ??
        order.shipping);
    const revenue = order.totalCollected;
    const netProfitImpact = revenue
      .minus(costs.productCost)
      .minus(shippingCost)
      .minus(costs.giftCost)
      .minus(costs.packagingCost);

    return this.prisma.ecommerceOrderFinancialEvent.create({
      data: {
        orderId: order.id,
        type: 'REVENUE_RECOGNIZED',
        revenue,
        productCost: costs.productCost,
        shippingCost,
        damageCost: zero,
        giftCost: costs.giftCost,
        packagingCost: costs.packagingCost,
        netProfitImpact,
        currency: order.currency,
        reason: 'Carrier marked shipment as delivered',
        idempotencyKey: REVENUE_RECOGNIZED_KEY,
      },
    });
  }

  private async applyRevenueReversal(orderId: string, currency: string) {
    const existing = await this.prisma.ecommerceOrderFinancialEvent.findUnique({
      where: {
        orderId_idempotencyKey: {
          orderId,
          idempotencyKey: REVENUE_REVERSED_KEY,
        },
      },
    });
    let reversalKey = REVENUE_REVERSED_KEY;
    if (existing) {
      const reinstated =
        await this.prisma.ecommerceOrderFinancialEvent.findFirst({
          where: { orderId, type: 'REVENUE_REINSTATED' },
          orderBy: { createdAt: 'desc' },
        });
      if (!reinstated) return existing;
      reversalKey = `revenue-reversed:${reinstated.id}`;
      const correction =
        await this.prisma.ecommerceOrderFinancialEvent.findUnique({
          where: {
            orderId_idempotencyKey: { orderId, idempotencyKey: reversalKey },
          },
        });
      if (correction) return correction;
    }

    const recognized =
      await this.prisma.ecommerceOrderFinancialEvent.findUnique({
        where: {
          orderId_idempotencyKey: {
            orderId,
            idempotencyKey: REVENUE_RECOGNIZED_KEY,
          },
        },
      });
    // Never recognized -> nothing to reverse. A cancellation before delivery
    // never had a financial impact, so no event is needed.
    if (!recognized) {
      return null;
    }

    // Shipping was paid to the courier and gift / packaging were consumed,
    // so those costs stay; revenue and product cost are undone.
    return this.prisma.ecommerceOrderFinancialEvent.create({
      data: {
        orderId,
        type: 'REVENUE_REVERSED',
        revenue: recognized.revenue,
        productCost: recognized.productCost,
        shippingCost: new Prisma.Decimal(0),
        damageCost: new Prisma.Decimal(0),
        netProfitImpact: recognized.netProfitImpact
          .plus(recognized.shippingCost)
          .plus(recognized.giftCost)
          .plus(recognized.packagingCost)
          .negated(),
        currency,
        reason:
          'Carrier marked shipment as cancelled/refused/returned after being delivered',
        idempotencyKey: reversalKey,
      },
    });
  }

  /**
   * A refused or returned parcel that was never delivered still cost its
   * shipping. Delivered-then-returned orders already carry the shipping
   * cost in their recognition event, which the reversal keeps.
   */
  private async applyShippingLoss(
    orderId: string,
    currency: string,
    fallbackShipping: Prisma.Decimal,
    shipment?: {
      fee?: Prisma.Decimal | string | null;
      currency?: string;
    } | null,
  ) {
    const recognized =
      await this.prisma.ecommerceOrderFinancialEvent.findUnique({
        where: {
          orderId_idempotencyKey: {
            orderId,
            idempotencyKey: REVENUE_RECOGNIZED_KEY,
          },
        },
        select: { id: true },
      });
    if (recognized) return null;
    const existing = await this.prisma.ecommerceOrderFinancialEvent.findUnique({
      where: {
        orderId_idempotencyKey: { orderId, idempotencyKey: SHIPPING_LOSS_KEY },
      },
    });
    if (existing) return existing;
    const shippingCost =
      (await this.convertShipmentFee(shipment, currency)) ?? fallbackShipping;
    if (shippingCost.lte(0)) return null;
    const zero = new Prisma.Decimal(0);
    return this.prisma.ecommerceOrderFinancialEvent.upsert({
      where: {
        orderId_idempotencyKey: { orderId, idempotencyKey: SHIPPING_LOSS_KEY },
      },
      create: {
        orderId,
        type: 'SHIPPING_LOSS',
        revenue: zero,
        productCost: zero,
        shippingCost,
        damageCost: zero,
        netProfitImpact: shippingCost.negated(),
        currency,
        reason:
          'Parcel refused or returned before delivery; shipping still paid',
        idempotencyKey: SHIPPING_LOSS_KEY,
      },
      update: {}, // events are immutable once stored — never overwrite
    });
  }
}

// The single "which courier actually shipped this" rule, shared by
// syncFromDispatchId (needs the shipment's normalizedStatus too) and
// resolveEffectiveShippingCost (only needs the fee) — never duplicated.
type CourierShipmentFields<T> = {
  senditShipment: T | null;
  quickLivraisonShipment: T | null;
  forceLogShipment: T | null;
  ozoneExpressShipment: T | null;
  olivraisonShipment?: T | null;
  cathedisShipment?: T | null;
  digylogShipment?: T | null;
};

function pickCourierShipment<T>(dispatch: CourierShipmentFields<T>): T | null {
  return (
    dispatch.senditShipment ??
    dispatch.quickLivraisonShipment ??
    dispatch.forceLogShipment ??
    dispatch.ozoneExpressShipment ??
    dispatch.olivraisonShipment ??
    dispatch.cathedisShipment ??
    dispatch.digylogShipment ??
    null
  );
}
