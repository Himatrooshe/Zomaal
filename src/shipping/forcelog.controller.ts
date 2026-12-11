import {
  applyDecorators,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadGatewayResponse,
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiConsumes,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiNotFoundResponse,
  ApiParam,
  ApiProduces,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ApiErrorDto } from '../common/dto/api-error.dto';
import {
  ConnectForceLogDto,
  ForceLogConnectionStatusDto,
} from './dto/forcelog-connection.dto';
import {
  ForceLogParcelDto,
  ForceLogRelaunchDto,
  ForceLogRelaunchZoneDto,
} from './dto/forcelog-parcel.dto';
import { ForceLogPickupDto } from './dto/forcelog-pickup.dto';
import { ForceLogProductDto } from './dto/forcelog-product.dto';
import { ForceLogReturnRequestDto } from './dto/forcelog-return.dto';
import {
  ForceLogShipmentQueryDto,
  ForceLogSyncQueryDto,
} from './dto/forcelog-shipment-query.dto';
import { ForceLogOverviewQueryDto } from './dto/forcelog-overview-query.dto';
import { ForceLogOverviewResponseDto } from './dto/forcelog-overview-response.dto';
import { ShippingService } from './shipping.service';
import { PermissionGuard } from '../access/permission.guard';
import { RequirePermission } from '../access/require-permission.decorator';
import { PERMISSIONS } from '../access/permissions';
import { CurrentStoreAccess } from '../access/current-store-access.decorator';
import type { StoreAccess } from '../access/store-access.service';
import { assertCanManageCouriers } from './courier-access';

const forceLogAuthDescription =
  'Requires `Authorization: Bearer <accessToken>`. In Swagger UI, click **Authorize** and paste the Zomaal access token only.';

const providerObjectSchema = {
  type: 'object' as const,
  additionalProperties: true,
};

function ApiForceLogProviderErrors() {
  return applyDecorators(
    ApiConflictResponse({
      description: 'The active store has not connected a ForceLog account.',
      type: ApiErrorDto,
    }),
    ApiBadGatewayResponse({
      description:
        'ForceLog rejected the request or returned an invalid provider response.',
      type: ApiErrorDto,
    }),
    ApiServiceUnavailableResponse({
      description:
        'ForceLog is unreachable or the stored credential cannot be decrypted.',
      type: ApiErrorDto,
    }),
  );
}

@ApiTags('Shipping - ForceLog')
@ApiBearerAuth()
@ApiConsumes('application/json')
@ApiProduces('application/json')
@UseGuards(JwtAuthGuard, PermissionGuard)
@RequirePermission(PERMISSIONS.ORDERS_VIEW)
@Controller('shipping/forcelog')
@ApiUnauthorizedResponse({
  description: 'Missing or invalid Zomaal bearer token.',
  type: ApiErrorDto,
})
export class ForceLogController {
  constructor(private readonly shippingService: ShippingService) {}

  @Get('connection')
  @ApiOperation({
    summary: 'Check ForceLog account connection',
    operationId: 'getForceLogConnectionStatus',
    description: `${forceLogAuthDescription} Returns whether the active store has an encrypted ForceLog API key stored. The key is never returned and this check does not call ForceLog.`,
  })
  @ApiOkResponse({
    description: 'Current store ForceLog connection status.',
    type: ForceLogConnectionStatusDto,
  })
  checkConnection(@CurrentStoreAccess() access: StoreAccess) {
    return this.shippingService.checkForceLogConnection(access.storeId);
  }

  @Post('connection')
  @RequirePermission(PERMISSIONS.ORDERS_EDIT)
  @ApiOperation({
    summary: "Connect or replace the active store's ForceLog account",
    operationId: 'connectForceLogAccount',
    description: `${forceLogAuthDescription} Requires \`Content-Type: application/json\`. Validates the key with ForceLog, then encrypts and stores it. Reconnecting replaces the previous key; the plaintext key is never returned.`,
  })
  @ApiBody({
    type: ConnectForceLogDto,
    required: true,
    examples: {
      apiKey: {
        summary: 'ForceLog customer API key',
        value: { apiKey: 'your-forcelog-api-key' },
      },
    },
  })
  @ApiCreatedResponse({
    description: 'API key verified and ForceLog account connected.',
    type: ForceLogConnectionStatusDto,
  })
  @ApiBadRequestResponse({
    description: 'Missing, empty, or unexpected request field.',
    type: ApiErrorDto,
  })
  @ApiBadGatewayResponse({
    description:
      'ForceLog rejected the API key or returned an invalid response.',
    type: ApiErrorDto,
  })
  @ApiServiceUnavailableResponse({
    description:
      'ForceLog is unreachable or credential encryption is unavailable.',
    type: ApiErrorDto,
  })
  connect(
    @CurrentStoreAccess() access: StoreAccess,
    @Body() payload: ConnectForceLogDto,
  ) {
    assertCanManageCouriers(access);
    return this.shippingService.connectForceLog(access.storeId, payload);
  }

  @Delete('connection')
  @RequirePermission(PERMISSIONS.ORDERS_EDIT)
  @ApiOperation({
    summary: "Disconnect the active store's ForceLog account",
    operationId: 'disconnectForceLogAccount',
    description: `${forceLogAuthDescription} Deletes the encrypted API key. The operation is idempotent and does not delete anything in ForceLog.`,
  })
  @ApiOkResponse({
    description: 'ForceLog account disconnected.',
    type: ForceLogConnectionStatusDto,
  })
  disconnect(@CurrentStoreAccess() access: StoreAccess) {
    assertCanManageCouriers(access);
    return this.shippingService.disconnectForceLog(access.storeId);
  }

  @Post('parcels')
  @RequirePermission(PERMISSIONS.ORDERS_EDIT)
  @ApiOperation({
    summary: 'Add a ForceLog parcel',
    operationId: 'createForceLogParcel',
    description: `${forceLogAuthDescription} Requires \`Content-Type: application/json\`. Creates a parcel using the connected ForceLog account. The provider response is returned unchanged.`,
  })
  @ApiBody({ type: ForceLogParcelDto, required: true })
  @ApiCreatedResponse({
    description: 'Parcel accepted by ForceLog.',
    schema: {
      ...providerObjectSchema,
      example: {
        success: true,
        code: 'FL000123456',
        message: 'Parcel added successfully',
      },
    },
  })
  @ApiBadRequestResponse({
    description: 'The parcel payload is invalid or contains unknown fields.',
    type: ApiErrorDto,
  })
  @ApiForceLogProviderErrors()
  addParcel(
    @CurrentStoreAccess() access: StoreAccess,
    @Body() payload: ForceLogParcelDto,
  ) {
    return this.shippingService.addForceLogParcel(access.storeId, payload);
  }

  @Get('shipments')
  @ApiOperation({
    summary: 'List locally stored ForceLog shipments',
    operationId: 'listStoredForceLogShipments',
    description:
      'Returns store-scoped ForceLog parcels with backend pagination, search, and normalized-status filtering. This endpoint does not contact ForceLog.',
  })
  @ApiOkResponse({
    description: 'Paginated normalized ForceLog shipments.',
    schema: {
      example: {
        data: [],
        pagination: { total: 0, page: 1, limit: 20, totalPages: 0 },
      },
    },
  })
  listStoredShipments(
    @CurrentStoreAccess() access: StoreAccess,
    @Query() query: ForceLogShipmentQueryDto,
  ) {
    return this.shippingService.listForceLogShipments(access.storeId, query);
  }

  @Post('shipments/sync')
  @RequirePermission(PERMISSIONS.ORDERS_EDIT)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Refresh locally known ForceLog shipments',
    operationId: 'syncForceLogShipments',
    description:
      'Refreshes a bounded set of locally known tracking codes. ForceLog does not expose an account-wide parcel-list endpoint, so parcels created outside Zomaal are not automatically discoverable.',
  })
  @ApiOkResponse({
    description: 'ForceLog refresh batch completed.',
    schema: { type: 'object', additionalProperties: true },
  })
  @ApiForceLogProviderErrors()
  syncShipments(
    @CurrentStoreAccess() access: StoreAccess,
    @Query() query: ForceLogSyncQueryDto,
  ) {
    return this.shippingService.syncForceLogShipments(access.storeId, query);
  }

  @Get('overview')
  @ApiOperation({
    summary: 'Get ForceLog overview analytics',
    operationId: 'getForceLogOverview',
    description:
      'Returns local ForceLog KPIs, status breakdown, performance trend, top cities, and synchronization health.',
  })
  @ApiOkResponse({
    description: 'ForceLog overview computed from locally tracked parcels.',
    type: ForceLogOverviewResponseDto,
  })
  getOverview(
    @CurrentStoreAccess() access: StoreAccess,
    @Query() query: ForceLogOverviewQueryDto,
  ) {
    return this.shippingService.getForceLogOverview(access.storeId, query);
  }

  @Post('shipments/:code/refresh')
  @RequirePermission(PERMISSIONS.ORDERS_EDIT)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Refresh or import one ForceLog shipment',
    operationId: 'refreshForceLogShipment',
    description:
      'Fetches one tracking code from ForceLog and upserts its normalized local shipment and status event. This can import a parcel created outside Zomaal.',
  })
  @ApiOkResponse({
    description: 'Refreshed normalized ForceLog shipment.',
    schema: { type: 'object', additionalProperties: true },
  })
  @ApiForceLogProviderErrors()
  refreshShipment(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('code') code: string,
  ) {
    return this.shippingService.refreshForceLogShipment(access.storeId, code);
  }

  @Get('shipments/:code/timeline')
  @ApiOperation({
    summary: 'Get a stored ForceLog shipment timeline',
    operationId: 'getForceLogShipmentTimeline',
  })
  @ApiOkResponse({
    description: 'Normalized ForceLog shipment timeline.',
    schema: { type: 'object', additionalProperties: true },
  })
  @ApiNotFoundResponse({
    description: 'Stored ForceLog shipment was not found.',
    type: ApiErrorDto,
  })
  getTimeline(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('code') code: string,
  ) {
    return this.shippingService.getForceLogTimeline(access.storeId, code);
  }

  @Get('shipments/:code')
  @ApiOperation({
    summary: 'Get one locally stored ForceLog shipment',
    operationId: 'getStoredForceLogShipment',
  })
  @ApiOkResponse({
    description: 'Stored normalized ForceLog shipment.',
    schema: { type: 'object', additionalProperties: true },
  })
  @ApiNotFoundResponse({
    description: 'Stored ForceLog shipment was not found.',
    type: ApiErrorDto,
  })
  getStoredShipment(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('code') code: string,
  ) {
    return this.shippingService.getForceLogShipment(access.storeId, code);
  }

  @Get('parcels/:code')
  @ApiOperation({
    summary: 'Get ForceLog parcel details',
    operationId: 'getForceLogParcel',
    description: `${forceLogAuthDescription} Looks up one parcel by its ForceLog code.`,
  })
  @ApiParam({
    name: 'code',
    description: 'ForceLog parcel code.',
    example: 'FL000123456',
  })
  @ApiOkResponse({
    description: 'ForceLog parcel details.',
    schema: {
      ...providerObjectSchema,
      example: {
        TRACKING_NUMBER: 'FL000123456',
        ORDER_NUM: 'ORDER-1001',
        STATUS: 'NEW_PARCEL',
        RECEIVER: 'Sara El Amrani',
        PHONE: '0612345678',
        CITY_NAME: 'Casablanca',
        PRICE: 250,
      },
    },
  })
  @ApiForceLogProviderErrors()
  getParcel(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('code') code: string,
  ) {
    return this.shippingService.getForceLogParcel(access.storeId, code);
  }

  @Post('parcels/relaunch')
  @RequirePermission(PERMISSIONS.ORDERS_EDIT)
  @ApiOperation({
    summary: 'Relaunch a ForceLog parcel to a new customer',
    operationId: 'relaunchForceLogParcel',
    description: `${forceLogAuthDescription} Requires \`Content-Type: application/json\`. Reuses an existing parcel code with updated recipient and COD details.`,
  })
  @ApiBody({ type: ForceLogRelaunchDto, required: true })
  @ApiCreatedResponse({
    description: 'Parcel relaunch accepted by ForceLog.',
    schema: {
      ...providerObjectSchema,
      example: { success: true, code: 'FL000123456' },
    },
  })
  @ApiBadRequestResponse({
    description: 'The relaunch payload is invalid or contains unknown fields.',
    type: ApiErrorDto,
  })
  @ApiForceLogProviderErrors()
  relaunchParcel(
    @CurrentStoreAccess() access: StoreAccess,
    @Body() payload: ForceLogRelaunchDto,
  ) {
    return this.shippingService.relaunchForceLogParcel(access.storeId, payload);
  }

  @Post('parcels/relaunch-zone')
  @RequirePermission(PERMISSIONS.ORDERS_EDIT)
  @ApiOperation({
    summary: 'Relaunch a ForceLog parcel to a new city',
    operationId: 'relaunchForceLogParcelZone',
    description: `${forceLogAuthDescription} Requires \`Content-Type: application/json\`. Relaunches an existing parcel and changes its destination city.`,
  })
  @ApiBody({ type: ForceLogRelaunchZoneDto, required: true })
  @ApiCreatedResponse({
    description: 'Zone relaunch accepted by ForceLog.',
    schema: {
      ...providerObjectSchema,
      example: { success: true, code: 'FL000123456', city: 'CASABLANCA' },
    },
  })
  @ApiBadRequestResponse({
    description: 'The zone-relaunch payload is invalid.',
    type: ApiErrorDto,
  })
  @ApiForceLogProviderErrors()
  relaunchParcelZone(
    @CurrentStoreAccess() access: StoreAccess,
    @Body() payload: ForceLogRelaunchZoneDto,
  ) {
    return this.shippingService.relaunchForceLogParcelZone(
      access.storeId,
      payload,
    );
  }

  @Delete('parcels/:code')
  @RequirePermission(PERMISSIONS.ORDERS_EDIT)
  @ApiOperation({
    summary: 'Delete a ForceLog parcel with NEW_PARCEL status',
    operationId: 'deleteForceLogParcel',
    description: `${forceLogAuthDescription} ForceLog only permits deletion while the parcel is still in NEW_PARCEL status.`,
  })
  @ApiParam({
    name: 'code',
    description: 'ForceLog parcel code.',
    example: 'FL000123456',
  })
  @ApiOkResponse({
    description: 'Parcel deleted by ForceLog.',
    schema: { ...providerObjectSchema, example: { success: true } },
  })
  @ApiForceLogProviderErrors()
  deleteParcel(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('code') code: string,
  ) {
    return this.shippingService.deleteForceLogParcel(access.storeId, code);
  }

  @Get('parcels/:code/sticker')
  @ApiOperation({
    summary: 'Get a ForceLog parcel sticker as base64 PDF',
    operationId: 'getForceLogParcelSticker',
    description: `${forceLogAuthDescription} Returns the provider PDF encoded as base64 so JSON clients can store or decode it.`,
  })
  @ApiParam({
    name: 'code',
    description: 'ForceLog parcel code.',
    example: 'FL000123456',
  })
  @ApiOkResponse({
    description: 'Base64-encoded parcel sticker.',
    schema: {
      type: 'object',
      required: ['contentType', 'encoding', 'data'],
      properties: {
        contentType: { type: 'string', example: 'application/pdf' },
        encoding: { type: 'string', enum: ['base64'], example: 'base64' },
        data: { type: 'string', format: 'byte', example: 'JVBERi0xLjQK...' },
      },
    },
  })
  @ApiForceLogProviderErrors()
  getParcelSticker(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('code') code: string,
  ) {
    return this.shippingService.getForceLogParcelSticker(access.storeId, code);
  }

  @Post('pickups')
  @RequirePermission(PERMISSIONS.ORDERS_EDIT)
  @ApiOperation({
    summary: 'Create a ForceLog pickup request',
    operationId: 'createForceLogPickup',
    description: `${forceLogAuthDescription} Requires \`Content-Type: application/json\`. Requests collection of parcels from the supplied address.`,
  })
  @ApiBody({ type: ForceLogPickupDto, required: true })
  @ApiCreatedResponse({
    description: 'Pickup request accepted by ForceLog.',
    schema: {
      ...providerObjectSchema,
      example: { success: true, pickupCode: 'PU000123456' },
    },
  })
  @ApiBadRequestResponse({
    description: 'The pickup payload is invalid or contains unknown fields.',
    type: ApiErrorDto,
  })
  @ApiForceLogProviderErrors()
  createPickup(
    @CurrentStoreAccess() access: StoreAccess,
    @Body() payload: ForceLogPickupDto,
  ) {
    return this.shippingService.createForceLogPickup(access.storeId, payload);
  }

  @Get('cities')
  @ApiOperation({
    summary: 'List ForceLog cities',
    operationId: 'listForceLogCities',
    description: `${forceLogAuthDescription} Returns the provider city identifiers required by parcel, pickup, and return payloads.`,
  })
  @ApiOkResponse({
    description: 'ForceLog city catalog.',
    schema: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: true,
        example: { ID: '1', NAME: 'Casablanca' },
      },
    },
  })
  @ApiForceLogProviderErrors()
  getCities(@CurrentStoreAccess() access: StoreAccess) {
    return this.shippingService.getForceLogCities(access.storeId);
  }

  @Get('stock')
  @ApiOperation({
    summary: 'List ForceLog stock products',
    operationId: 'listForceLogStock',
    description: `${forceLogAuthDescription} Returns products and variants currently registered in the connected ForceLog stock account.`,
  })
  @ApiOkResponse({
    description: 'ForceLog stock products.',
    schema: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: true,
        example: {
          ID: 42,
          PRODUCT_NAME: 'Running shoes',
          QUANTITY: 15,
          BARCODE: 'SKU-001',
        },
      },
    },
  })
  @ApiForceLogProviderErrors()
  getStock(@CurrentStoreAccess() access: StoreAccess) {
    return this.shippingService.getForceLogStock(access.storeId);
  }

  @Post('stock/products')
  @RequirePermission(PERMISSIONS.ORDERS_EDIT)
  @ApiOperation({
    summary: 'Add a ForceLog stock product',
    operationId: 'createForceLogStockProduct',
    description: `${forceLogAuthDescription} Requires \`Content-Type: application/json\`. Creates a product with either a direct quantity or optional variants.`,
  })
  @ApiBody({ type: ForceLogProductDto, required: true })
  @ApiCreatedResponse({
    description: 'Stock product accepted by ForceLog.',
    schema: {
      ...providerObjectSchema,
      example: { success: true, productId: 42 },
    },
  })
  @ApiBadRequestResponse({
    description: 'The stock-product payload is invalid.',
    type: ApiErrorDto,
  })
  @ApiForceLogProviderErrors()
  addProduct(
    @CurrentStoreAccess() access: StoreAccess,
    @Body() payload: ForceLogProductDto,
  ) {
    return this.shippingService.addForceLogProduct(access.storeId, payload);
  }

  @Post('returns/eligible')
  @ApiOperation({
    summary: 'Get ForceLog parcels eligible for return',
    operationId: 'listForceLogReturnEligibleParcels',
    description: `${forceLogAuthDescription} Requests the connected account's parcels that can currently be included in a return request. This endpoint has no request body.`,
  })
  @ApiCreatedResponse({
    description: 'Parcels eligible for return.',
    schema: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: true,
        example: { CODE: 'FL000123456', STATUS: 'RETURN_ELIGIBLE' },
      },
    },
  })
  @ApiForceLogProviderErrors()
  getReturnEligibleParcels(@CurrentStoreAccess() access: StoreAccess) {
    return this.shippingService.getForceLogReturnEligibleParcels(
      access.storeId,
    );
  }

  @Post('returns')
  @RequirePermission(PERMISSIONS.ORDERS_EDIT)
  @ApiOperation({
    summary: 'Request a ForceLog parcel return',
    operationId: 'createForceLogReturn',
    description: `${forceLogAuthDescription} Requires \`Content-Type: application/json\`. Creates one return request for one or more eligible parcel codes.`,
  })
  @ApiBody({ type: ForceLogReturnRequestDto, required: true })
  @ApiCreatedResponse({
    description: 'Return request accepted by ForceLog.',
    schema: {
      ...providerObjectSchema,
      example: { success: true, returnCode: 'RT000123456' },
    },
  })
  @ApiBadRequestResponse({
    description: 'The return payload is invalid or contains no parcel codes.',
    type: ApiErrorDto,
  })
  @ApiForceLogProviderErrors()
  requestReturn(
    @CurrentStoreAccess() access: StoreAccess,
    @Body() payload: ForceLogReturnRequestDto,
  ) {
    return this.shippingService.requestForceLogReturn(access.storeId, payload);
  }
}
