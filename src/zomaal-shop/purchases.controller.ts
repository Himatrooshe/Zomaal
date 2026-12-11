import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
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
import { PurchasesService } from './purchases.service';
import {
  CreatePurchaseDto,
  ListPurchasesDto,
  PurchaseProductOptionsDto,
  UpdatePurchaseDto,
} from './dto/shop.dto';

const OBJ = { schema: { type: 'object' } } as const;

/**
 * Merchant Purchases — one ledger, two ways in:
 *
 * 1. From Shop (source=SHOP) — merchant buys packaging/products in the
 *    Zomaal Shop; when admin marks the order DELIVERED, rows appear here
 *    automatically and are read-only. Also credits packaging stock for
 *    Add Product → Select packaging.
 *
 * 2. Manual / Add Purchase (source=MANUAL) — merchant bought outside the
 *    app (supplier, market, etc.) and records qty + unit price + date
 *    against one of their own products or packaging items (Select Product
 *    sheet). Adds to stock unless turned off.
 *
 * Every purchase owns a "Purchase costs" expense (Expenses module).
 *
 * Figma: Purchases List (All / Manual / From Shop), Purchases Details
 * history, Add Purchase, Select Product.
 */
@ApiTags('Purchases')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionGuard)
@ApiUnauthorizedResponse({
  description: 'Missing or invalid Zomaal access token.',
  type: ApiErrorDto,
})
@ApiForbiddenResponse({ description: 'Missing permission.', type: ApiErrorDto })
@Controller('purchases')
export class PurchasesController {
  constructor(private readonly purchases: PurchasesService) {}

  @Get()
  @RequirePermission(PERMISSIONS.PURCHASES_VIEW)
  @ApiOperation({
    summary:
      'Purchases List: totals + one row per product (All / Manual / From Shop)',
    description:
      'Use tab=ALL|MANUAL|FROM_SHOP (Figma). Each item has source + sourceLabel. Group keys are opaque and include currency; the same item purchased in two currencies has two groups.',
  })
  @ApiOkResponse(OBJ)
  list(
    @CurrentStoreAccess() access: StoreAccess,
    @Query() query: ListPurchasesDto,
  ) {
    return this.purchases.list(access.storeId, query);
  }

  // Declared before :key so "product-options" is never read as a group key.
  @Get('product-options')
  @RequirePermission(PERMISSIONS.PURCHASES_MANAGE, PERMISSIONS.PRODUCTS_VIEW)
  @ApiOperation({
    summary:
      'Add Purchase → Select Product: your products and packaging (not the Zomaal Shop catalog)',
    description:
      'Each option has itemType PRODUCT or PACKAGING and supplierNames configured on that item. Products list their variants (send warehouseVariantId when there is more than one); packaging has a unit and its last price paid as costPrice. To buy from Zomaal, use /shop instead — delivery creates From Shop rows automatically.',
  })
  @ApiOkResponse({ schema: { type: 'array', items: { type: 'object' } } })
  productOptions(
    @CurrentStoreAccess() access: StoreAccess,
    @Query() query: PurchaseProductOptionsDto,
  ) {
    return this.purchases.productOptions(
      access.storeId,
      query.search,
      query.type,
    );
  }

  @Get('groups/:key')
  @RequirePermission(PERMISSIONS.PURCHASES_VIEW)
  @ApiOperation({
    summary:
      'Purchases Details: product card + history (date, qty, box price, total, supplier and invoice)',
    description:
      'Use the exact key from the list. Legacy keys without a currency suffix remain accepted; mixed-currency history returns null totalCost/currency and separate totalCostByCurrency amounts.',
  })
  @ApiOkResponse(OBJ)
  @ApiNotFoundResponse({ type: ApiErrorDto })
  group(@CurrentStoreAccess() access: StoreAccess, @Param('key') key: string) {
    return this.purchases.group(access.storeId, key);
  }

  @Post()
  @RequirePermission(PERMISSIONS.PURCHASES_MANAGE)
  @ApiOperation({
    summary: 'Add Purchase (manual / personal / outside the Zomaal Shop)',
    description:
      'Records qty × unit price × date against one of your products (warehouseProductId [+ warehouseVariantId]) or packaging items (packagingMaterialId). Adds the quantity to stock unless addToStock=false, and records the total as a "Purchase costs" expense (with the optional receipt). Optional supplierName must match this item supplierNames; invoiceNumber is stored with it as a historical snapshot. Rejects invalid/null inputs and money overflow with 400. Does not create a Zomaal Shop order — use POST /shop/orders for that.',
  })
  @ApiCreatedResponse(OBJ)
  @ApiBadRequestResponse({ type: ApiErrorDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  create(
    @CurrentStoreAccess() access: StoreAccess,
    @Body() dto: CreatePurchaseDto,
  ) {
    return this.purchases.create(access, dto);
  }

  @Patch(':id')
  @RequirePermission(PERMISSIONS.PURCHASES_MANAGE)
  @ApiOperation({
    summary: 'Edit a manual purchase (From Shop entries are read-only)',
    description:
      'A quantity change moves stock by the difference when the purchase added stock. Its expense follows the new total, date, notes, payment method and receipt.',
  })
  @ApiOkResponse(OBJ)
  @ApiConflictResponse({
    description: 'The stock it added is already reserved, sold or damaged.',
    type: ApiErrorDto,
  })
  update(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePurchaseDto,
  ) {
    return this.purchases.update(access.storeId, id, dto);
  }

  @Delete(':id')
  @RequirePermission(PERMISSIONS.PURCHASES_MANAGE)
  @ApiOperation({
    summary: 'Delete a manual purchase',
    description:
      'Removes the stock it added and its Purchase costs expense and receipt.',
  })
  @ApiOkResponse(OBJ)
  @ApiConflictResponse({
    description: 'The stock it added is already reserved, sold or damaged.',
    type: ApiErrorDto,
  })
  remove(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.purchases.remove(access.storeId, id);
  }
}
