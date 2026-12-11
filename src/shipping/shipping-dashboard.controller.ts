import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionGuard } from '../access/permission.guard';
import { RequirePermission } from '../access/require-permission.decorator';
import { PERMISSIONS } from '../access/permissions';
import { ApiErrorDto } from '../common/dto/api-error.dto';
import {
  ShippingHomeQueryDto,
  ShippingHomeResponseDto,
} from './dto/shipping-home.dto';
import { ShippingDashboardService } from './shipping-dashboard.service';
import { CurrentStoreAccess } from '../access/current-store-access.decorator';
import type { StoreAccess } from '../access/store-access.service';

@ApiTags('Shipping Overview')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionGuard)
@Controller('shipping')
export class ShippingDashboardController {
  constructor(private readonly dashboard: ShippingDashboardService) {}

  @Get('home')
  @RequirePermission(PERMISSIONS.ORDERS_VIEW)
  @ApiOperation({
    summary: 'Get unified shipping home metrics',
    description:
      'Combines locally tracked Sendit and QuickLivraison shipments for Today, 7, 30, or 90 days. Costs use stored courier fees only. The response reports priced-shipment coverage so the frontend can identify partial provider fee data.',
  })
  @ApiOkResponse({
    description: 'Unified shipping costs and shipment counts in MAD.',
    type: ShippingHomeResponseDto,
  })
  @ApiUnauthorizedResponse({
    description: 'Missing, invalid, expired, or non-access bearer token.',
    type: ApiErrorDto,
  })
  getHome(
    @CurrentStoreAccess() access: StoreAccess,
    @Query() query: ShippingHomeQueryDto,
  ) {
    return this.dashboard.getHome(access.storeId, query);
  }
}
