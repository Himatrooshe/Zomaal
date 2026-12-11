import {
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
  ApiBearerAuth,
  ApiConsumes,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AmeexClient } from './ameex.client';
import { AmeexConnectionService } from './ameex-connection.service';
import { AmeexShipmentService } from './ameex-shipment.service';
import { AmeexOverviewService } from './ameex-overview.service';
import {
  AmeexConnectionStatusDto,
  ConnectAmeexDto,
} from './dto/ameex-connection.dto';
import { AmeexParcelDto } from './dto/ameex-parcel.dto';
import {
  AmeexShipmentQueryDto,
  AmeexSyncQueryDto,
} from './dto/ameex-shipment-query.dto';
import { AmeexOverviewQueryDto } from './dto/ameex-overview-query.dto';
import { PermissionGuard } from '../access/permission.guard';
import { RequirePermission } from '../access/require-permission.decorator';
import { PERMISSIONS } from '../access/permissions';
import { CurrentStoreAccess } from '../access/current-store-access.decorator';
import type { StoreAccess } from '../access/store-access.service';
import { assertCanManageCouriers } from './courier-access';

@ApiTags('Shipping - Ameex')
@ApiBearerAuth()
@ApiConsumes('application/json')
@ApiProduces('application/json')
@UseGuards(JwtAuthGuard, PermissionGuard)
@RequirePermission(PERMISSIONS.ORDERS_VIEW)
@Controller('shipping/ameex')
export class AmeexController {
  constructor(
    private readonly connection: AmeexConnectionService,
    private readonly client: AmeexClient,
    private readonly shipments: AmeexShipmentService,
    private readonly overview: AmeexOverviewService,
  ) {}

  @Get('connection')
  @ApiOperation({ summary: 'Check Ameex connection' })
  @ApiOkResponse({ type: AmeexConnectionStatusDto })
  getConnection(@CurrentStoreAccess() access: StoreAccess) {
    return this.connection.getStatus(access.storeId);
  }

  @Post('connection')
  @RequirePermission(PERMISSIONS.ORDERS_EDIT)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Validate and connect an Ameex account' })
  @ApiOkResponse({ type: AmeexConnectionStatusDto })
  connect(
    @CurrentStoreAccess() access: StoreAccess,
    @Body() payload: ConnectAmeexDto,
  ) {
    assertCanManageCouriers(access);
    return this.connection.connect(access.storeId, payload);
  }

  @Delete('connection')
  @RequirePermission(PERMISSIONS.ORDERS_EDIT)
  @ApiOperation({ summary: 'Disconnect Ameex' })
  disconnect(@CurrentStoreAccess() access: StoreAccess) {
    assertCanManageCouriers(access);
    return this.connection.disconnect(access.storeId);
  }

  @Get('statuses')
  @ApiOperation({ summary: 'Get Ameex parcel statuses' })
  async statuses(@CurrentStoreAccess() access: StoreAccess) {
    return this.client.getStatuses(
      await this.connection.getCredentials(access.storeId),
    );
  }

  @Post('parcels')
  @RequirePermission(PERMISSIONS.ORDERS_EDIT)
  @ApiOperation({ summary: 'Create and locally store an Ameex parcel' })
  @ApiCreatedResponse({
    schema: { type: 'object', additionalProperties: true },
  })
  async addParcel(
    @CurrentStoreAccess() access: StoreAccess,
    @Body() payload: AmeexParcelDto,
  ) {
    const response = await this.client.addParcel(
      await this.connection.getCredentials(access.storeId),
      payload,
    );
    await this.shipments.persistCreatedParcel(
      access.storeId,
      payload,
      response,
    );
    return response;
  }

  @Get('provider/parcels/:code')
  @ApiOperation({ summary: 'Get raw Ameex parcel information' })
  async providerInfo(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('code') code: string,
  ) {
    const response = await this.client.getParcelInfo(
      await this.connection.getCredentials(access.storeId),
      code,
    );
    await this.shipments.reconcileInfo(access.storeId, code, response);
    return response;
  }

  @Get('provider/parcels/:code/tracking')
  @ApiOperation({ summary: 'Get raw Ameex tracking history' })
  async providerTracking(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('code') code: string,
  ) {
    const response = await this.client.getTracking(
      await this.connection.getCredentials(access.storeId),
      code,
    );
    await this.shipments.reconcileTracking(access.storeId, code, response);
    return response;
  }

  @Get('shipments')
  @ApiOperation({ summary: 'List locally stored Ameex shipments' })
  list(
    @CurrentStoreAccess() access: StoreAccess,
    @Query() query: AmeexShipmentQueryDto,
  ) {
    return this.shipments.list(access.storeId, query);
  }

  @Get('overview')
  @ApiOperation({ summary: 'Get Ameex overview analytics' })
  getOverview(
    @CurrentStoreAccess() access: StoreAccess,
    @Query() query: AmeexOverviewQueryDto,
  ) {
    return this.overview.getOverview(access.storeId, query);
  }

  @Post('shipments/sync')
  @RequirePermission(PERMISSIONS.ORDERS_EDIT)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Import and synchronize Ameex shipments',
    description:
      'Imports remote Ameex parcel-list pages, then mass-tracks up to 25 active local shipments. This endpoint is intended for the frontend Sync Now action and does not require a cron job.',
  })
  sync(
    @CurrentStoreAccess() access: StoreAccess,
    @Query() query: AmeexSyncQueryDto,
  ) {
    return this.shipments.sync(access.storeId, query);
  }

  @Post('shipments/:code/refresh')
  @RequirePermission(PERMISSIONS.ORDERS_EDIT)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Refresh or import one Ameex shipment' })
  refresh(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('code') code: string,
  ) {
    return this.shipments.refresh(access.storeId, code);
  }

  @Get('shipments/:code/timeline')
  @ApiOperation({ summary: 'Get an Ameex shipment timeline' })
  timeline(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('code') code: string,
  ) {
    return this.shipments.timeline(access.storeId, code);
  }

  @Get('shipments/:code')
  @ApiOperation({ summary: 'Get one locally stored Ameex shipment' })
  shipment(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('code') code: string,
  ) {
    return this.shipments.get(access.storeId, code);
  }
}
