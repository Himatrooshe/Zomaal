import { CurrentStoreAccess } from '../access/current-store-access.decorator';
import type { StoreAccess } from '../access/store-access.service';
import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  StreamableFile,
  UseGuards,
  applyDecorators,
} from '@nestjs/common';
import {
  ApiBadGatewayResponse,
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiPayloadTooLargeResponse,
  ApiProduces,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
  getSchemaPath,
} from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { PermissionGuard } from '../access/permission.guard';
import { RequirePermission } from '../access/require-permission.decorator';
import { PERMISSIONS } from '../access/permissions';
import { ApiErrorDto } from '../common/dto/api-error.dto';
import {
  EcommerceConnectionListDto,
  EcommerceMetricsRefreshDto,
  EcommerceSyncResponseDto,
  RevenueSummaryDto,
  RevenueTimeseriesDto,
} from './dto/ecommerce-response.dto';
import { RevenueRangeQueryDto } from './dto/revenue-query.dto';
import { EcommerceOrderQueryDto } from './dto/ecommerce-order-query.dto';
import { EcommerceOrderExportQueryDto } from './dto/ecommerce-order-export-query.dto';
import {
  EcommerceOrderExportService,
  ORDERS_XLSX_MIME,
} from './ecommerce-order-export.service';
import {
  EcommerceOrderDto,
  EcommerceOrderListDto,
  EcommerceFulfillmentPreviewDto,
  EcommerceOrderProductsDto,
  ScannedShipmentResponseDto,
  RecordedProductConditionResponseDto,
  OrderFinancialSummaryDto,
  FinancialSyncResultDto,
} from './dto/ecommerce-order-response.dto';
import { RecordProductConditionDto } from './dto/record-product-condition.dto';
import { CreateManualOrderDto } from './dto/create-manual-order.dto';
import { EcommerceOrderFinancialService } from './ecommerce-order-financial.service';
import {
  EcommerceDispatchDto,
  EcommerceDispatchResponseDto,
} from './dto/ecommerce-dispatch.dto';
import { EcommerceSyncService } from './ecommerce-sync.service';
import { EcommerceService } from './ecommerce.service';
import { EcommerceMetricsService } from './ecommerce-metrics.service';
import { EcommerceHomeResponseDto } from './dto/ecommerce-home-response.dto';
import { OrderStatusSummaryResponseDto } from './dto/order-status-summary.dto';
import { ReturnsSummaryResponseDto } from './dto/returns-summary.dto';
import { EcommerceOrderTimelineService } from './ecommerce-order-timeline.service';
import { OrderTimelineDto } from './dto/order-timeline.dto';
import { ScanShipmentQueryDto } from './dto/scan-shipment-query.dto';
import { BarcodeLabelService } from '../warehouse/barcode-label.service';
import {
  BarcodeLabelFormat,
  BarcodeLabelQueryDto,
  BarcodeLabelTemplate,
} from '../warehouse/dto/barcode.dto';
import type { Response } from 'express';

const PRIVATE_NO_STORE_HEADERS = {
  'Cache-Control': {
    description:
      'Revenue and connection data is private to the authenticated store and must not be cached.',
    schema: { type: 'string', example: 'private, no-store' },
  },
};

const JSON_ERROR_CONTENT = {
  'application/json': { schema: { $ref: getSchemaPath(ApiErrorDto) } },
};

@ApiTags('E-commerce Revenue')
@ApiProduces('application/json')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionGuard)
@Controller('ecommerce')
export class EcommerceController {
  constructor(
    private readonly ecommerceService: EcommerceService,
    private readonly syncService: EcommerceSyncService,
    private readonly metricsService: EcommerceMetricsService,
    private readonly timelineService: EcommerceOrderTimelineService,
    private readonly labels: BarcodeLabelService,
    private readonly financialService: EcommerceOrderFinancialService,
    private readonly orderExport: EcommerceOrderExportService,
  ) {}

  @Get('home')
  @RequirePermission(PERMISSIONS.ANALYTICS_VIEW)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Get the consolidated e-commerce home-screen payload',
    description:
      'Returns delivered revenue, net profit (order profit − ad spend − salary and other expenses), lost orders (cancelled or returned), actionable order states, cached product/customer totals, warehouse totals, shipping state, connection health, and recent orders in one request. Omit dates for all time, consistently with the expense summary and ad-spend endpoints. Send explicit dates for Today, rolling periods, or the current month.',
  })
  @ApiOkResponse({
    type: EcommerceHomeResponseDto,
    headers: PRIVATE_NO_STORE_HEADERS,
  })
  @ApiBadRequestResponse({
    description: 'Invalid date range or timezone.',
    type: ApiErrorDto,
  })
  @ApiRevenueReadErrors()
  getHome(
    @CurrentUser() user: JwtPayload,
    @Query() query: RevenueRangeQueryDto,
  ): Promise<EcommerceHomeResponseDto> {
    return this.ecommerceService.getHome(user.userId, query);
  }

  @Get('connections')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'List connected e-commerce accounts',
    description:
      'Returns provider-neutral connection and synchronization state for the current Zomaal store. Provider credentials are never exposed.',
  })
  @ApiOkResponse({
    description: 'Connected accounts, including disconnected history.',
    type: EcommerceConnectionListDto,
    headers: PRIVATE_NO_STORE_HEADERS,
  })
  @ApiRevenueReadErrors()
  listConnections(
    @CurrentUser() user: JwtPayload,
  ): Promise<EcommerceConnectionListDto> {
    return this.ecommerceService.listConnections(user.userId);
  }

  @Post('connections/:connectionId/sync')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Synchronize order revenue from one account',
    description:
      'Fetches at most five Shopify, YouCan, or Lightfunnels pages and upserts normalized, non-PII order financials. If `hasMore` is true, call this operation again; synchronization resumes from the saved provider cursor.',
  })
  @ApiParam({
    name: 'connectionId',
    description: 'ID returned by `GET /ecommerce/connections`.',
    format: 'uuid',
  })
  @ApiOkResponse({
    description: 'Synchronization chunk completed.',
    type: EcommerceSyncResponseDto,
    headers: PRIVATE_NO_STORE_HEADERS,
  })
  @ApiBadRequestResponse({
    description: '`connectionId` is not a valid UUID.',
    type: ApiErrorDto,
  })
  @ApiUnauthorizedResponse({
    description: 'Missing or invalid Zomaal access token.',
    type: ApiErrorDto,
  })
  @ApiNotFoundResponse({
    description:
      'The connection does not exist or does not belong to the current user.',
    type: ApiErrorDto,
  })
  @ApiConflictResponse({
    description: 'The provider account must be reconnected before syncing.',
    type: ApiErrorDto,
  })
  @ApiForbiddenResponse({
    description:
      'The provider token is missing a required order-read permission. Reconnect with the documented scopes.',
    type: ApiErrorDto,
  })
  @ApiBadGatewayResponse({
    description:
      'Shopify, YouCan, or Lightfunnels returned malformed order, monetary, or pagination data.',
    type: ApiErrorDto,
  })
  @ApiServiceUnavailableResponse({
    description:
      'The selected provider is throttled or temporarily unavailable.',
    type: ApiErrorDto,
  })
  syncConnection(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('connectionId', new ParseUUIDPipe()) connectionId: string,
  ): Promise<EcommerceSyncResponseDto> {
    return this.syncService.syncConnection(access.storeId, connectionId);
  }

  @Post('connections/:connectionId/metrics/refresh')
  @RequirePermission(PERMISSIONS.ANALYTICS_VIEW)
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Refresh product and customer totals for one account',
    description:
      'Reads provider counts for the home screen without persisting customer records or customer PII.',
  })
  @ApiParam({
    name: 'connectionId',
    description: 'ID returned by GET /ecommerce/connections.',
    format: 'uuid',
  })
  @ApiOkResponse({ type: EcommerceMetricsRefreshDto })
  @ApiBadRequestResponse({
    description: 'connectionId is not a valid UUID.',
    type: ApiErrorDto,
  })
  @ApiRevenueReadErrors()
  refreshMetrics(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('connectionId', new ParseUUIDPipe()) connectionId: string,
  ): Promise<EcommerceMetricsRefreshDto> {
    return this.metricsService.refreshConnectionMetrics(
      access.storeId,
      connectionId,
    );
  }

  @Get('revenue/summary')
  @RequirePermission(PERMISSIONS.ANALYTICS_VIEW)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Get combined revenue totals',
    description:
      'Dynamically combines synchronized Shopify, YouCan, and Lightfunnels accounts by platform and currency. Only delivered orders count (returned after delivery drops out again); the period filters by order date. Different currencies are never added together. Date boundaries are inclusive and evaluated in the requested timezone.',
  })
  @ApiOkResponse({
    description: 'Revenue totals and data freshness watermark.',
    type: RevenueSummaryDto,
    headers: PRIVATE_NO_STORE_HEADERS,
  })
  @ApiBadRequestResponse({
    description:
      'Invalid calendar date, date order, timezone, or unexpected query parameter.',
    type: ApiErrorDto,
  })
  @ApiRevenueReadErrors()
  getSummary(
    @CurrentUser() user: JwtPayload,
    @Query() query: RevenueRangeQueryDto,
  ): Promise<RevenueSummaryDto> {
    return this.ecommerceService.getRevenueSummary(user.userId, query);
  }

  @Get('revenue/timeseries')
  @RequirePermission(PERMISSIONS.ANALYTICS_VIEW)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Get daily combined revenue',
    description:
      'Returns daily totals of delivered orders across synchronized Shopify, YouCan, and Lightfunnels accounts, grouped by order date and currency. Defaults to the latest 30 calendar days and accepts at most 366 days per request.',
  })
  @ApiOkResponse({
    description: 'Daily revenue totals. Dates with no orders are omitted.',
    type: RevenueTimeseriesDto,
    headers: PRIVATE_NO_STORE_HEADERS,
  })
  @ApiBadRequestResponse({
    description:
      'Invalid calendar date, date order, timezone, range over 366 days, or unexpected query parameter.',
    type: ApiErrorDto,
  })
  @ApiRevenueReadErrors()
  getTimeseries(
    @CurrentUser() user: JwtPayload,
    @Query() query: RevenueRangeQueryDto,
  ): Promise<RevenueTimeseriesDto> {
    return this.ecommerceService.getRevenueTimeseries(user.userId, query);
  }

  @Get('orders/status-summary')
  @RequirePermission(PERMISSIONS.ORDERS_VIEW)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Get order counts and value by fulfillment/courier outcome',
    description:
      'Backs the Orders screen status tiles (Delivered / In Delivery / Refused / Canceled). ' +
      '"confirmed" is every non-cancelled order in the period (payment status is not used — ' +
      'COD orders stay unpaid until the courier collects on delivery); ' +
      'the other buckets read the normalized status of the courier shipment dispatched via ' +
      'Sendit/QuickLivraison/ForceLog/OzoneExpress. Orders never dispatched through one of ' +
      'our courier integrations (a 3rd-party plugin or manual fulfillment) only ever count ' +
      'toward "confirmed" or "cancelled" (via order.status). Omit dates for all time; send explicit dates to select a reporting period.',
  })
  @ApiOkResponse({
    type: OrderStatusSummaryResponseDto,
    headers: PRIVATE_NO_STORE_HEADERS,
  })
  @ApiBadRequestResponse({
    description: 'Invalid date range or timezone.',
    type: ApiErrorDto,
  })
  @ApiRevenueReadErrors()
  getOrderStatusSummary(
    @CurrentUser() user: JwtPayload,
    @Query() query: RevenueRangeQueryDto,
  ): Promise<OrderStatusSummaryResponseDto> {
    return this.ecommerceService.getOrderStatusSummary(user.userId, query);
  }

  @Get('returns/summary')
  @RequirePermission(PERMISSIONS.RETURNS_VIEW)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Get returned-item counts and value by outcome',
    description:
      'Backs the Returns screen tiles (Received / Pending / Damaged / Missing). Built from ' +
      'the per-line condition recorded via POST /ecommerce/orders/:orderId/condition — ' +
      '"pending" additionally reads the courier shipment status for orders whose return is ' +
      'in transit but not yet scanned. Omit dates for all time; explicit dates filter by ' +
      "the parent order's processedAt.",
  })
  @ApiOkResponse({
    type: ReturnsSummaryResponseDto,
    headers: PRIVATE_NO_STORE_HEADERS,
  })
  @ApiBadRequestResponse({
    description: 'Invalid date range or timezone.',
    type: ApiErrorDto,
  })
  @ApiRevenueReadErrors()
  getReturnsSummary(
    @CurrentUser() user: JwtPayload,
    @Query() query: RevenueRangeQueryDto,
  ): Promise<ReturnsSummaryResponseDto> {
    return this.ecommerceService.getReturnsSummary(user.userId, query);
  }

  @Post('orders/manual')
  @RequirePermission(PERMISSIONS.ORDERS_EDIT)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Create an order from a non-platform source',
    description:
      'For WhatsApp/phone/in-person orders — anything that never touched ' +
      'Shopify/YouCan/Lightfunnels. Products are resolved by Product ' +
      'Tracking Code (must already exist in the warehouse catalog) and ' +
      'customer info is captured directly, since there is no external ' +
      'platform to fetch it from later. Once created, this order goes ' +
      'through the exact same dispatch/timeline/financial-event pipeline as ' +
      'any synced order.',
  })
  @ApiCreatedResponse({ type: EcommerceOrderDto })
  @ApiConflictResponse({
    description:
      'The retry key was used with a different manual-order payload.',
    type: ApiErrorDto,
  })
  @ApiBadRequestResponse({
    description: 'Invalid payload, or one or more product codes do not exist.',
    type: ApiErrorDto,
  })
  @ApiRevenueReadErrors()
  createManualOrder(
    @CurrentUser() user: JwtPayload,
    @Body() payload: CreateManualOrderDto,
  ): Promise<EcommerceOrderDto> {
    return this.ecommerceService.createManualOrder(user.userId, payload);
  }

  @Get('orders')
  @RequirePermission(PERMISSIONS.ORDERS_VIEW)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'List synchronized e-commerce orders',
    description:
      'Returns orders synchronized from all connected platforms. Cancelled and refunded orders are excluded by default.',
  })
  @ApiOkResponse({ type: EcommerceOrderListDto })
  @ApiBadRequestResponse({
    description: 'Invalid query parameters.',
    type: ApiErrorDto,
  })
  @ApiRevenueReadErrors()
  listOrders(
    @CurrentUser() user: JwtPayload,
    @Query() query: EcommerceOrderQueryDto,
  ): Promise<EcommerceOrderListDto> {
    return this.ecommerceService.listOrders(user.userId, query);
  }

  @Get('orders/export')
  @RequirePermission(PERMISSIONS.ORDERS_EXPORT)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Download filtered orders as Excel',
    description:
      'Exports every matching order using the same filters and defaults as GET /ecommerce/orders, without pagination. Maximum 10,000 rows; narrow filters if exceeded. Contains order and dispatch data but no customer contact information.',
  })
  @ApiOkResponse({
    description:
      'Excel .xlsx workbook, including a header row when no orders match.',
    content: {
      [ORDERS_XLSX_MIME]: { schema: { type: 'string', format: 'binary' } },
    },
  })
  @ApiBadRequestResponse({
    description: 'Invalid filters.',
    content: JSON_ERROR_CONTENT,
  })
  @ApiUnauthorizedResponse({ content: JSON_ERROR_CONTENT })
  @ApiForbiddenResponse({ content: JSON_ERROR_CONTENT })
  @ApiNotFoundResponse({
    description: 'The caller has no store.',
    content: JSON_ERROR_CONTENT,
  })
  @ApiPayloadTooLargeResponse({
    description: 'More than 10,000 orders match the filters.',
    content: JSON_ERROR_CONTENT,
  })
  exportOrders(
    @CurrentUser() user: JwtPayload,
    @Query() query: EcommerceOrderExportQueryDto,
  ): Promise<StreamableFile> {
    return this.orderExport.exportXlsx(user.userId, query).then(
      (buffer) =>
        new StreamableFile(buffer, {
          type: ORDERS_XLSX_MIME,
          disposition: `attachment; filename="zomaal-orders-${new Date().toISOString().slice(0, 10)}.xlsx"`,
        }),
    );
  }

  @Get('scan')
  @RequirePermission(PERMISSIONS.ORDERS_VIEW)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Resolve a scanned shipping barcode/QR to its order and products',
    description:
      'Accepts either a Zomaal-generated shipment QR (JSON payload) or a raw ' +
      "courier tracking number read off the carrier's own barcode — both " +
      'resolve to the same order. Camera decoding happens on the scanning ' +
      'device; this endpoint only ever receives the already-decoded text. ' +
      '`status` is always read live from the database, never from the scanned ' +
      'payload, since status changes after the code was printed.',
  })
  @ApiOkResponse({ type: ScannedShipmentResponseDto })
  @ApiBadRequestResponse({
    description: 'Scanned value is malformed or the QR JSON is invalid.',
    type: ApiErrorDto,
  })
  @ApiRevenueReadErrors()
  scan(
    @CurrentUser() user: JwtPayload,
    @Query() query: ScanShipmentQueryDto,
  ): Promise<ScannedShipmentResponseDto> {
    return this.ecommerceService.resolveScannedCode(user.userId, query.value);
  }

  @Post('orders/:orderId/condition')
  @RequirePermission(PERMISSIONS.RETURNS_PROCESS)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Record a returned product's condition",
    description:
      'Called after a warehouse scan identifies the order (see GET /ecommerce/scan). ' +
      'Records Good/Damaged/Lost/Returned/Missing for one product line and, for ' +
      'GOOD/RETURNED/DAMAGED, applies the matching inventory movement in the same ' +
      'call — GOOD/RETURNED restock on-hand, DAMAGED moves to the damaged bucket. ' +
      'LOST/MISSING create no movement since nothing physical came back. ' +
      'Re-recording the same condition twice is a no-op; recording a different ' +
      'condition for the same line applies a new correction movement.',
  })
  @ApiParam({
    name: 'orderId',
    description: 'Zomaal internal order ID',
    format: 'uuid',
  })
  @ApiOkResponse({ type: RecordedProductConditionResponseDto })
  @ApiBadRequestResponse({
    description: 'Invalid order ID format or invalid condition payload.',
    type: ApiErrorDto,
  })
  @ApiNotFoundResponse({
    description:
      'Order not found, or no line on this order matches the given product code.',
    type: ApiErrorDto,
  })
  @ApiRevenueReadErrors()
  recordCondition(
    @CurrentUser() user: JwtPayload,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() payload: RecordProductConditionDto,
  ): Promise<RecordedProductConditionResponseDto> {
    return this.ecommerceService.recordProductCondition(
      user.userId,
      orderId,
      payload,
    );
  }

  @Get('orders/:orderId/financials')
  @RequirePermission(PERMISSIONS.ORDERS_VIEW)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: "Get an order's financial summary",
    description:
      'Sums the append-only financial event ledger for this order — revenue ' +
      'is 0 until the carrier marks the shipment DELIVERED (see ' +
      'POST .../financials/sync), and stays 0 forever if it never is. ' +
      'damageCost reflects any DAMAGED conditions recorded via ' +
      'POST .../condition. Always 200 — an order with no events yet simply ' +
      'returns all-zero totals and an empty events array.',
  })
  @ApiParam({
    name: 'orderId',
    description: 'Zomaal internal order ID',
    format: 'uuid',
  })
  @ApiOkResponse({ type: OrderFinancialSummaryDto })
  @ApiBadRequestResponse({
    description: 'Invalid order ID format.',
    type: ApiErrorDto,
  })
  @ApiRevenueReadErrors()
  getOrderFinancials(
    @CurrentUser() user: JwtPayload,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
  ): Promise<OrderFinancialSummaryDto> {
    return this.financialService.getSummary(user.userId, orderId);
  }

  @Post('orders/:orderId/financials/sync')
  @RequirePermission(PERMISSIONS.ORDERS_EDIT)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Re-check the order's shipping status and apply financial events",
    description:
      "If the order was dispatched via one of Zomaal's own couriers " +
      "(Sendit/QuickLivraison/ForceLog/OzoneExpress), reads that shipment's live status " +
      'and, if DELIVERED or a terminal failure (CANCELLED/REFUSED/RETURNED_TO_SELLER), ' +
      'applies the matching revenue event. Otherwise — fulfilled via a 3rd-party ' +
      'shipping plugin on the platform (any carrier) — falls back to the ' +
      "order's Timeline currentStatus (GET .../timeline) for the same DELIVERED/terminal-" +
      'failure check; call GET .../timeline?refresh=true first to make sure it reflects ' +
      "the platform's latest state before syncing. Idempotent — safe to call repeatedly. " +
      'Note: this is a manual/on-demand trigger; it does not yet fire automatically from ' +
      'courier sync, webhooks, or timeline refreshes — call it (or poll it) after ' +
      'dispatch/fulfillment to keep financials current.',
  })
  @ApiParam({
    name: 'orderId',
    description: 'Zomaal internal order ID',
    format: 'uuid',
  })
  @ApiOkResponse({ type: FinancialSyncResultDto })
  @ApiBadRequestResponse({
    description: 'Invalid order ID format.',
    type: ApiErrorDto,
  })
  @ApiRevenueReadErrors()
  syncOrderFinancials(
    @CurrentUser() user: JwtPayload,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
  ): Promise<FinancialSyncResultDto> {
    return this.financialService.syncFromDispatch(user.userId, orderId);
  }

  @Get('orders/:orderId')
  @RequirePermission(PERMISSIONS.ORDERS_VIEW)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Get details of a synchronized e-commerce order',
    description:
      'Returns the details of a specific order synchronized from connected platforms.',
  })
  @ApiParam({
    name: 'orderId',
    description: 'Zomaal internal order ID',
    format: 'uuid',
  })
  @ApiOkResponse({
    description: 'Order details.',
    type: EcommerceOrderDto,
    headers: PRIVATE_NO_STORE_HEADERS,
  })
  @ApiBadRequestResponse({
    description: 'Invalid order ID format.',
    type: ApiErrorDto,
  })
  @ApiRevenueReadErrors()
  getOrder(
    @CurrentUser() user: JwtPayload,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
  ): Promise<EcommerceOrderDto> {
    return this.ecommerceService.getOrder(user.userId, orderId);
  }

  @Get('orders/:orderId/products')
  @RequirePermission(PERMISSIONS.ORDERS_VIEW)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'View all product lines on a synchronized order',
    description:
      'Fetches the current order product lines directly from Shopify, YouCan, or Lightfunnels and returns one provider-neutral response.',
  })
  @ApiParam({
    name: 'orderId',
    description: 'Zomaal internal order ID returned by GET /ecommerce/orders',
    format: 'uuid',
  })
  @ApiOkResponse({
    type: EcommerceOrderProductsDto,
    headers: PRIVATE_NO_STORE_HEADERS,
  })
  @ApiBadRequestResponse({
    description: 'Invalid order ID format or unsupported platform.',
    type: ApiErrorDto,
  })
  @ApiConflictResponse({
    description: 'The source-platform connection is not active.',
    type: ApiErrorDto,
  })
  @ApiForbiddenResponse({
    description: 'The source-platform token lacks order-read access.',
    type: ApiErrorDto,
  })
  @ApiBadGatewayResponse({
    description: 'The source platform returned an invalid order response.',
    type: ApiErrorDto,
  })
  @ApiRevenueReadErrors()
  getOrderProducts(
    @CurrentUser() user: JwtPayload,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
  ): Promise<EcommerceOrderProductsDto> {
    return this.ecommerceService.getOrderProducts(user.userId, orderId);
  }

  @Get('orders/:orderId/fulfillment-preview')
  @RequirePermission(PERMISSIONS.ORDERS_VIEW)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Fetch live fulfillment details',
    description:
      'Fetches live recipient, address, and unfulfilled line item details from the source platform.',
  })
  @ApiParam({
    name: 'orderId',
    description: 'Zomaal internal order ID',
    format: 'uuid',
  })
  @ApiOkResponse({
    type: EcommerceFulfillmentPreviewDto,
    headers: PRIVATE_NO_STORE_HEADERS,
  })
  @ApiBadRequestResponse({
    description: 'Invalid order ID format.',
    type: ApiErrorDto,
  })
  @ApiRevenueReadErrors()
  getFulfillmentPreview(
    @CurrentUser() user: JwtPayload,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
  ): Promise<EcommerceFulfillmentPreviewDto> {
    return this.ecommerceService.getFulfillmentPreview(user.userId, orderId);
  }

  @Post('orders/:orderId/dispatch')
  @RequirePermission(PERMISSIONS.ORDERS_EDIT)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Dispatch an order to a courier',
    description:
      'Creates a parcel for the order using the selected shipping provider. This operation is idempotent.',
  })
  @ApiParam({
    name: 'orderId',
    description: 'Zomaal internal order ID',
    format: 'uuid',
  })
  @ApiOkResponse({ type: EcommerceDispatchResponseDto })
  @ApiBadRequestResponse({
    description: 'Invalid order ID format or invalid dispatch payload.',
    type: ApiErrorDto,
  })
  @ApiRevenueReadErrors()
  dispatchOrder(
    @CurrentUser() user: JwtPayload,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() payload: EcommerceDispatchDto,
  ): Promise<EcommerceDispatchResponseDto> {
    return this.ecommerceService.dispatchOrder(user.userId, orderId, payload);
  }

  @Get('orders/:orderId/shipping-qr')
  @RequirePermission(PERMISSIONS.ORDERS_VIEW)
  @ApiOperation({
    summary: "Render the order's shipment QR sticker",
    description:
      'Renders a QR label Zomaal prints and attaches to the parcel — separate ' +
      "from the carrier's own label. Encodes { productCode, orderId, " +
      'trackingNumber } (or a PACK/ORDER envelope for bundles and multi-line ' +
      'orders), including pack component quantities. A later scan uses the tracking ' +
      'number to resolve current order/products/status from the backend. Only available after dispatch, once a tracking ' +
      'number exists.',
  })
  @ApiParam({
    name: 'orderId',
    description: 'Zomaal internal order ID',
    format: 'uuid',
  })
  @ApiOkResponse({
    description:
      'Binary PDF or UTF-8 SVG QR label, selected by the format query.',
    content: {
      'application/pdf': { schema: { type: 'string', format: 'binary' } },
      'image/svg+xml': { schema: { type: 'string', format: 'binary' } },
    },
  })
  @ApiBadRequestResponse({
    description:
      'Order has not been dispatched yet, or has no product-code-linked lines.',
    type: ApiErrorDto,
  })
  @ApiRevenueReadErrors()
  @ApiProduces('application/pdf', 'image/svg+xml')
  async shippingQr(
    @CurrentUser() user: JwtPayload,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Query() query: BarcodeLabelQueryDto,
    @Res() response: Response,
  ) {
    const payload = await this.ecommerceService.getShipmentQrPayload(
      user.userId,
      orderId,
    );
    const template = query.template ?? BarcodeLabelTemplate.THERMAL_60X40;
    const subtitle =
      payload.type === 'PACK'
        ? `Pack · ${payload.items.length} items`
        : payload.trackingNumber;
    const title =
      payload.type === 'PRODUCT'
        ? payload.productCode
        : payload.type === 'PACK'
          ? payload.packCode
          : payload.orderId;

    if (query.format === BarcodeLabelFormat.SVG) {
      const body = this.labels.renderQrSvg(
        JSON.stringify(payload),
        title,
        subtitle,
        template,
      );
      response.set({
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'Content-Disposition': `inline; filename="shipping-qr-${orderId}.svg"`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      response.send(body);
      return;
    }
    const body = await this.labels.renderQrPdf(
      JSON.stringify(payload),
      title,
      subtitle,
      template,
    );
    response.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="shipping-qr-${orderId}.pdf"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    response.send(body);
  }

  @Get('orders/:orderId/timeline')
  @RequirePermission(PERMISSIONS.ORDERS_VIEW)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Get the event timeline for an order',
    description:
      'Returns order lifecycle and shipping events for an order in the current active store. ' +
      'Staff use their assigned store; orders outside the resolved store return 404. ' +
      'Works regardless of which shipping carrier or plugin the merchant uses, as long as the platform ' +
      'reflects the shipment updates. Pass ?refresh=true to re-fetch from the platform; otherwise cached ' +
      'events are returned. Accessible orders return 200 — check `available` to determine whether events exist.',
  })
  @ApiParam({
    name: 'orderId',
    description: 'Zomaal internal order ID',
    format: 'uuid',
  })
  @ApiOkResponse({
    description: 'Order timeline. `available: false` when no events exist yet.',
    type: OrderTimelineDto,
    headers: PRIVATE_NO_STORE_HEADERS,
  })
  @ApiBadRequestResponse({
    description: 'Invalid order ID format.',
    type: ApiErrorDto,
  })
  @ApiRevenueReadErrors()
  getOrderTimeline(
    @CurrentUser() user: JwtPayload,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Query('refresh') refresh?: string,
  ): Promise<OrderTimelineDto> {
    return this.timelineService.getTimeline(
      user.userId,
      orderId,
      refresh === 'true',
    );
  }

  @Post('orders/timeline/backfill')
  @RequirePermission(PERMISSIONS.ORDERS_EDIT)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Backfill synthetic timeline events for existing YouCan/Lightfunnels/manual orders of the current store',
    description:
      'One-time operation. Generates synthetic events from stored timestamps for the ' +
      'YouCan/Lightfunnels/manual orders of the current store that have no timeline events yet. ' +
      'The counts cover the current store only. Idempotent — safe to call multiple times.',
  })
  @ApiOkResponse({
    description: 'Backfill result.',
    schema: {
      type: 'object',
      properties: {
        processed: {
          type: 'number',
          description: 'Orders that received synthetic events',
        },
        skipped: {
          type: 'number',
          description: 'Orders that failed to backfill',
        },
      },
    },
  })
  @ApiUnauthorizedResponse({
    description: 'Missing or invalid token.',
    type: ApiErrorDto,
  })
  backfillTimelines(
    @CurrentStoreAccess() access: StoreAccess,
  ): Promise<{ processed: number; skipped: number }> {
    return this.timelineService.backfillStoreOrders(access.storeId);
  }
}

function ApiRevenueReadErrors() {
  return applyDecorators(
    ApiUnauthorizedResponse({
      description: 'Missing or invalid Zomaal access token.',
      type: ApiErrorDto,
    }),
    ApiNotFoundResponse({
      description: 'The current user has not created a Zomaal store.',
      type: ApiErrorDto,
    }),
  );
}
