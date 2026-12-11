import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseEnumPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import {
  SharedConnectionStatusDto,
  SharedOverviewQueryDto,
  SharedOverviewResponseDto,
  SharedShipmentDetailDto,
  SharedShipmentListDto,
  SharedShipmentQueryDto,
  SharedSyncResultDto,
  SharedSyncQueryDto,
  SharedTimelineDto,
  ShippingProvider,
} from './dto/shipping-provider.dto';
import { ShippingProviderService } from './shipping-provider.service';
import { PermissionGuard } from '../access/permission.guard';
import { RequirePermission } from '../access/require-permission.decorator';
import { PERMISSIONS } from '../access/permissions';
import { CurrentStoreAccess } from '../access/current-store-access.decorator';
import type { StoreAccess } from '../access/store-access.service';

@ApiTags('Shipping - Shared Providers')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionGuard)
@RequirePermission(PERMISSIONS.ORDERS_VIEW)
@Controller('shipping/providers/:provider')
@ApiParam({ name: 'provider', enum: ShippingProvider })
export class ShippingProviderController {
  constructor(private readonly providers: ShippingProviderService) {}

  @Get('connection')
  @ApiOperation({ summary: 'Get normalized courier connection status' })
  @ApiOkResponse({ type: SharedConnectionStatusDto })
  connection(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('provider', new ParseEnumPipe(ShippingProvider))
    provider: ShippingProvider,
  ) {
    return this.providers.connection(access.storeId, provider);
  }

  @Get('shipments')
  @ApiOperation({ summary: 'List normalized courier shipments' })
  @ApiOkResponse({ type: SharedShipmentListDto })
  list(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('provider', new ParseEnumPipe(ShippingProvider))
    provider: ShippingProvider,
    @Query() query: SharedShipmentQueryDto,
  ) {
    return this.providers.list(access.storeId, provider, query);
  }

  @Post('sync')
  @RequirePermission(PERMISSIONS.ORDERS_EDIT)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Run normalized manual courier synchronization' })
  @ApiOkResponse({ type: SharedSyncResultDto })
  sync(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('provider', new ParseEnumPipe(ShippingProvider))
    provider: ShippingProvider,
    @Query() query: SharedSyncQueryDto,
  ) {
    return this.providers.sync(access.storeId, provider, query);
  }

  @Get('overview')
  @ApiOperation({ summary: 'Get normalized courier analytics' })
  @ApiOkResponse({ type: SharedOverviewResponseDto })
  overview(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('provider', new ParseEnumPipe(ShippingProvider))
    provider: ShippingProvider,
    @Query() query: SharedOverviewQueryDto,
  ) {
    return this.providers.overview(access.storeId, provider, query);
  }

  @Get('shipments/:code/timeline')
  @ApiOperation({ summary: 'Get a normalized shipment timeline' })
  @ApiOkResponse({ type: SharedTimelineDto })
  timeline(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('provider', new ParseEnumPipe(ShippingProvider))
    provider: ShippingProvider,
    @Param('code') code: string,
  ) {
    return this.providers.timeline(access.storeId, provider, code);
  }

  @Get('shipments/:code')
  @ApiOperation({ summary: 'Get normalized shipment details' })
  @ApiOkResponse({ type: SharedShipmentDetailDto })
  detail(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('provider', new ParseEnumPipe(ShippingProvider))
    provider: ShippingProvider,
    @Param('code') code: string,
  ) {
    return this.providers.detail(access.storeId, provider, code);
  }
}
