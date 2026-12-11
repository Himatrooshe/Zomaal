import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { Readable } from 'node:stream';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionGuard } from '../access/permission.guard';
import { RequirePermission } from '../access/require-permission.decorator';
import { CurrentStoreAccess } from '../access/current-store-access.decorator';
import type { StoreAccess } from '../access/store-access.service';
import { PERMISSIONS } from '../access/permissions';
import { ApiErrorDto } from '../common/dto/api-error.dto';
import { CustomersService } from './customers.service';
import { CustomerRiskService } from './customer-risk.service';
import { CustomerListQueryDto } from './dto/customer-list-query.dto';
import {
  CustomerDetailResponseDto,
  CustomerListResponseDto,
} from './dto/customer-response.dto';
import { BlacklistProtectionService } from './blacklist-protection.service';
import { CustomerExportService } from './customer-export.service';
import {
  BlacklistDecisionDto,
  BlacklistedOrderDto,
  BlacklistedOrdersQueryDto,
  BlacklistedOrdersResponseDto,
} from './dto/blacklist-orders.dto';
import {
  AddPhoneToBlacklistDto,
  AddToBlacklistDto,
  BlacklistScreenResponseDto,
  BlacklistSettingsDto,
  UpdateBlacklistSettingsDto,
} from './dto/blacklist.dto';

@ApiTags('Customers')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionGuard)
@ApiUnauthorizedResponse({
  description: 'Missing or invalid Zomaal access token.',
  type: ApiErrorDto,
})
@Controller('customers')
export class CustomersController {
  constructor(
    private readonly customers: CustomersService,
    private readonly risk: CustomerRiskService,
    private readonly protection: BlacklistProtectionService,
    private readonly exporter: CustomerExportService,
  ) {}

  @Get()
  @RequirePermission(PERMISSIONS.CUSTOMERS_VIEW)
  @ApiOperation({ summary: 'Customers list — search, totals, high-risk flag' })
  @ApiOkResponse({ type: CustomerListResponseDto })
  @ApiForbiddenResponse({
    description: 'Missing customers.view permission.',
    type: ApiErrorDto,
  })
  list(
    @CurrentStoreAccess() access: StoreAccess,
    @Query() query: CustomerListQueryDto,
  ): Promise<CustomerListResponseDto> {
    return this.customers.list(access.storeId, query);
  }

  @Get('export')
  @RequirePermission(PERMISSIONS.CUSTOMERS_VIEW)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Customers list — Export as CSV',
    description:
      'Every customer matching the same `search` as GET /customers (page/limit are ignored), newest first. Streamed, so there is no row limit. Columns: Phone, Name, Address, City, Total orders, Returns, Cancellations, Refusals, No answer, Total risk actions, High risk, Blacklisted, Blacklisted at (UTC), Blacklist reason, Customer since (UTC). UTF-8 with BOM; cells that would run as spreadsheet formulas are prefixed with an apostrophe.',
  })
  @ApiOkResponse({
    description: 'CSV file, with the header row even when no customer matches.',
    content: { 'text/csv': { schema: { type: 'string', format: 'binary' } } },
  })
  @ApiBadRequestResponse({ description: 'Invalid query.', type: ApiErrorDto })
  @ApiForbiddenResponse({
    description: 'Missing customers.view permission.',
    type: ApiErrorDto,
  })
  export(
    @CurrentStoreAccess() access: StoreAccess,
    @Query() query: CustomerListQueryDto,
  ): StreamableFile {
    return new StreamableFile(
      Readable.from(this.exporter.csvLines(access.storeId, query.search)),
      {
        type: 'text/csv; charset=utf-8',
        disposition: `attachment; filename="zomaal-customers-${new Date().toISOString().slice(0, 10)}.csv"`,
      },
    );
  }

  @Get('blacklist/settings')
  @RequirePermission(PERMISSIONS.CUSTOMERS_BLACKLIST)
  @ApiOperation({ summary: 'Blacklist Settings screen — current risk limits' })
  @ApiOkResponse({ type: BlacklistSettingsDto })
  @ApiForbiddenResponse({
    description: 'Missing customers.blacklist permission.',
    type: ApiErrorDto,
  })
  getBlacklistSettings(
    @CurrentStoreAccess() access: StoreAccess,
  ): Promise<BlacklistSettingsDto> {
    return this.risk.getSettings(access.storeId);
  }

  @Put('blacklist/settings')
  @RequirePermission(PERMISSIONS.CUSTOMERS_BLACKLIST)
  @ApiOperation({ summary: 'Blacklist Settings screen — Save Settings' })
  @ApiOkResponse({ type: BlacklistSettingsDto })
  @ApiForbiddenResponse({
    description: 'Missing customers.blacklist permission.',
    type: ApiErrorDto,
  })
  updateBlacklistSettings(
    @CurrentStoreAccess() access: StoreAccess,
    @Body() dto: UpdateBlacklistSettingsDto,
  ): Promise<BlacklistSettingsDto> {
    return this.risk.updateSettings(access.storeId, dto);
  }

  @Get('blacklist')
  @RequirePermission(PERMISSIONS.CUSTOMERS_BLACKLIST)
  @ApiOperation({
    summary:
      'Blacklist screen — total, At Risk Customers, Blacklisted Customers',
    description:
      'page/limit paginate blacklistedCustomers only. atRiskCustomers is a bounded watchlist (not offset-paginated — "is this customer near a limit" is computed against BlacklistSettings, not a database filter).',
  })
  @ApiOkResponse({ type: BlacklistScreenResponseDto })
  @ApiForbiddenResponse({
    description: 'Missing customers.blacklist permission.',
    type: ApiErrorDto,
  })
  getBlacklistScreen(
    @CurrentStoreAccess() access: StoreAccess,
    @Query() query: CustomerListQueryDto,
  ): Promise<BlacklistScreenResponseDto> {
    return this.customers.getBlacklistScreen(access.storeId, query);
  }

  @Post('blacklist')
  @RequirePermission(PERMISSIONS.CUSTOMERS_BLACKLIST)
  @ApiOperation({
    summary: 'Blacklist Customers — Add to blacklist by phone number',
    description:
      'Normalizes the phone (Morocco first) and reuses the store customer with that number, or creates one so their future orders are caught. Their open orders that have not gone to a courier are flagged on the Blacklisted Orders screen (held when Blacklist Protection is on). Already blacklisted: returned unchanged.',
  })
  @ApiCreatedResponse({ type: CustomerDetailResponseDto })
  @ApiBadRequestResponse({
    description: 'Missing or invalid phone number.',
    type: ApiErrorDto,
  })
  @ApiForbiddenResponse({
    description: 'Missing customers.blacklist permission.',
    type: ApiErrorDto,
  })
  @ApiConflictResponse({
    description:
      'Several historical customer records use this phone; reconcile them first.',
    type: ApiErrorDto,
  })
  async addPhoneToBlacklist(
    @CurrentStoreAccess() access: StoreAccess,
    @Body() dto: AddPhoneToBlacklistDto,
  ): Promise<CustomerDetailResponseDto> {
    const customer = await this.risk.addPhoneToBlacklist(access.storeId, dto);
    return this.customers.getById(access.storeId, customer.id);
  }

  @Get('blacklist/orders')
  @RequirePermission(PERMISSIONS.CUSTOMERS_BLACKLIST)
  @ApiOperation({
    summary: 'Blacklisted Orders screen',
    description:
      'Orders placed by blacklisted customers, newest first, with full order details. `from`/`to` filter on the order date in `timezone`; `counts` gives every filter tab for the same dates and search.',
  })
  @ApiOkResponse({ type: BlacklistedOrdersResponseDto })
  @ApiBadRequestResponse({
    description: 'Invalid dates, timezone or filters.',
    type: ApiErrorDto,
  })
  @ApiForbiddenResponse({
    description: 'Missing customers.blacklist permission.',
    type: ApiErrorDto,
  })
  listBlacklistedOrders(
    @CurrentStoreAccess() access: StoreAccess,
    @Query() query: BlacklistedOrdersQueryDto,
  ): Promise<BlacklistedOrdersResponseDto> {
    return this.protection.listOrders(access.storeId, query);
  }

  @Get('blacklist/orders/:orderId')
  @RequirePermission(PERMISSIONS.CUSTOMERS_BLACKLIST)
  @ApiOperation({ summary: 'One blacklisted order' })
  @ApiParam({ name: 'orderId', format: 'uuid' })
  @ApiOkResponse({ type: BlacklistedOrderDto })
  @ApiForbiddenResponse({
    description: 'Missing customers.blacklist permission.',
    type: ApiErrorDto,
  })
  @ApiNotFoundResponse({
    description: 'The order is not flagged in this store.',
    type: ApiErrorDto,
  })
  getBlacklistedOrder(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ): Promise<BlacklistedOrderDto> {
    return this.protection.getOrder(access.storeId, orderId);
  }

  @Post('blacklist/orders/:orderId/decision')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(PERMISSIONS.CUSTOMERS_BLACKLIST)
  @ApiOperation({
    summary: 'Send anyway / Cancel shipment',
    description:
      'Decides a PENDING or WARNED blacklisted order once; the decision is recorded on the order timeline. Needs customers.blacklist; CANCEL also needs orders.cancel. SEND_ANYWAY releases it for courier dispatch. CANCEL cancels manual orders; Shopify / YouCan / Lightfunnels orders are cancelled in Zomaal only (dispatch blocked, `platformCancelRequired`). Repeating the same action returns the same result.',
  })
  @ApiParam({ name: 'orderId', format: 'uuid' })
  @ApiOkResponse({ type: BlacklistedOrderDto })
  @ApiBadRequestResponse({ description: 'Invalid action.', type: ApiErrorDto })
  @ApiForbiddenResponse({
    description:
      'Missing customers.blacklist, or orders.cancel for CANCEL (reason PERMISSION_DENIED).',
    type: ApiErrorDto,
  })
  @ApiNotFoundResponse({
    description: 'The order is not flagged in this store.',
    type: ApiErrorDto,
  })
  @ApiConflictResponse({
    description:
      'The other action was already taken (reason BLACKLIST_DECISION_CONFLICT), or the order was already sent to a courier.',
    type: ApiErrorDto,
  })
  decideBlacklistedOrder(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: BlacklistDecisionDto,
  ): Promise<BlacklistedOrderDto> {
    // "Cancel shipment" cancels an order, so it also needs orders.cancel.
    // Same response shape as PermissionGuard, which can't vary by body.
    if (
      dto.action === 'CANCEL' &&
      !access.permissions.includes(PERMISSIONS.ORDERS_CANCEL)
    )
      throw new ForbiddenException({
        statusCode: 403,
        error: 'Forbidden',
        message:
          "You don't have permission to access Orders. Please contact your store owner to request access.",
        reason: 'PERMISSION_DENIED',
        module: 'orders',
        missingPermissions: [PERMISSIONS.ORDERS_CANCEL],
      });
    return this.protection.decide(
      access.storeId,
      access.userId,
      orderId,
      dto.action,
    );
  }

  @Get(':customerId')
  @RequirePermission(PERMISSIONS.CUSTOMERS_VIEW)
  @ApiOperation({
    summary: 'Customer Details — risk score breakdown + order history',
  })
  @ApiParam({ name: 'customerId', format: 'uuid' })
  @ApiOkResponse({ type: CustomerDetailResponseDto })
  @ApiForbiddenResponse({
    description: 'Missing customers.view permission.',
    type: ApiErrorDto,
  })
  @ApiNotFoundResponse({
    description: 'Customer not found.',
    type: ApiErrorDto,
  })
  getById(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('customerId', ParseUUIDPipe) customerId: string,
  ): Promise<CustomerDetailResponseDto> {
    return this.customers.getById(access.storeId, customerId);
  }

  @Post(':customerId/blacklist')
  @RequirePermission(PERMISSIONS.CUSTOMERS_BLACKLIST)
  @ApiOperation({
    summary: 'Add to Blacklist',
    description:
      'Reason is auto-filled from the risk score breakdown when not supplied.',
  })
  @ApiParam({ name: 'customerId', format: 'uuid' })
  @ApiOkResponse({ type: CustomerDetailResponseDto })
  @ApiForbiddenResponse({
    description: 'Missing customers.blacklist permission.',
    type: ApiErrorDto,
  })
  @ApiNotFoundResponse({
    description: 'Customer not found.',
    type: ApiErrorDto,
  })
  async addToBlacklist(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Body() dto: AddToBlacklistDto,
  ): Promise<CustomerDetailResponseDto> {
    await this.risk.addToBlacklist(access.storeId, customerId, dto.reason);
    return this.customers.getById(access.storeId, customerId);
  }

  @Delete(':customerId/blacklist')
  @RequirePermission(PERMISSIONS.CUSTOMERS_BLACKLIST)
  @ApiOperation({
    summary: 'Remove from Blacklist',
    description:
      'Resets all four risk counters to zero — monitored again from zero.',
  })
  @ApiParam({ name: 'customerId', format: 'uuid' })
  @ApiOkResponse({ type: CustomerDetailResponseDto })
  @ApiForbiddenResponse({
    description: 'Missing customers.blacklist permission.',
    type: ApiErrorDto,
  })
  @ApiNotFoundResponse({
    description: 'Customer not found.',
    type: ApiErrorDto,
  })
  async removeFromBlacklist(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('customerId', ParseUUIDPipe) customerId: string,
  ): Promise<CustomerDetailResponseDto> {
    await this.risk.removeFromBlacklist(access.storeId, customerId);
    return this.customers.getById(access.storeId, customerId);
  }
}
