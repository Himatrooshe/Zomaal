import {
  Body,
  Controller,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiExcludeEndpoint,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { CurrentStoreAccess } from '../access/current-store-access.decorator';
import { PermissionGuard } from '../access/permission.guard';
import { PERMISSIONS } from '../access/permissions';
import { RequirePermission } from '../access/require-permission.decorator';
import type { StoreAccess } from '../access/store-access.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RequirePlanFeature } from '../billing/billing.decorators';
import { PLAN_FEATURES } from '../billing/plan-features';
import { ApiErrorDto } from '../common/dto/api-error.dto';
import { UpdatePackagingAutoOrderDto } from '../warehouse/dto/packaging.dto';
import { PackagingMaterialDetailResponseDto } from '../warehouse/dto/packaging-response.dto';
import { PackagingAutoOrderSchedulerGuard } from './packaging-auto-order-scheduler.guard';
import {
  PackagingAutoOrderService,
  type AutoOrderRunSummary,
} from './packaging-auto-order.service';

/**
 * Auto Order switch on a Zomaal Shop packaging item. Lives with the Shop
 * module because turning it on lets Zomaal place Shop orders.
 */
@ApiTags('Warehouse Packaging')
@ApiBearerAuth()
@ApiUnauthorizedResponse({
  description: 'Bearer token is missing, invalid, or expired.',
  type: ApiErrorDto,
})
@ApiForbiddenResponse({
  description: 'Missing products.edit / shop.purchase, or plan without Shop.',
  type: ApiErrorDto,
})
@UseGuards(JwtAuthGuard, PermissionGuard)
@Controller('warehouse/packaging')
export class PackagingAutoOrderController {
  constructor(private readonly autoOrders: PackagingAutoOrderService) {}

  @Put(':id/auto-order')
  @RequirePermission(PERMISSIONS.PRODUCTS_EDIT, PERMISSIONS.SHOP_PURCHASE)
  @RequirePlanFeature(PLAN_FEATURES.SHOP)
  @ApiParam({
    name: 'id',
    format: 'uuid',
    description: 'Packaging material ID.',
  })
  @ApiOperation({
    summary: 'Turn Auto Order on or off for Zomaal Shop packaging',
    description:
      'When on and available stock is at or below minimumLevel, Zomaal places a Cash on Delivery Shop order for quantity to the default Shop address and notifies the merchant (who can cancel it while pending). Only one auto-order per item is open at a time; a cancelled one pauses ordering until stock recovers or this is saved again. If it can’t order (no address, Shop out of stock, COD paused…), the merchant is notified once with the reason. Turning on checks stock immediately. Response is the packaging details with autoOrderState.',
  })
  @ApiOkResponse({ type: PackagingMaterialDetailResponseDto })
  @ApiBadRequestResponse({
    description:
      'Not Zomaal Shop packaging, or quantity missing when turning on.',
    type: ApiErrorDto,
  })
  @ApiNotFoundResponse({
    description: 'Packaging not found.',
    type: ApiErrorDto,
  })
  configure(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdatePackagingAutoOrderDto,
  ): Promise<PackagingMaterialDetailResponseDto> {
    return this.autoOrders.configure(access, id, dto);
  }
}

/** Optional Cloud Scheduler safety net for Auto Order (off by default). */
@ApiTags('Warehouse Packaging')
@UseGuards(PackagingAutoOrderSchedulerGuard)
@Controller('internal/packaging/auto-orders')
export class PackagingAutoOrderSchedulerController {
  constructor(private readonly autoOrders: PackagingAutoOrderService) {}

  @Post('run')
  @ApiExcludeEndpoint()
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  run(): Promise<AutoOrderRunSummary> {
    return this.autoOrders.runAll();
  }
}
