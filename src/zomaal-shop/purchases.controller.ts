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
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiConsumes,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProduces,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionGuard } from '../access/permission.guard';
import { RequirePermission } from '../access/require-permission.decorator';
import { CurrentStoreAccess } from '../access/current-store-access.decorator';
import type { StoreAccess } from '../access/store-access.service';
import { PERMISSIONS } from '../access/permissions';
import { ApiErrorDto } from '../common/dto/api-error.dto';
import type { WarehouseMediaUploadFile } from '../warehouse/media.service';
import { PurchasesService } from './purchases.service';
import {
  CreatePurchaseDto,
  ListPurchasesDto,
  PurchaseDeletedResponseDto,
  PurchaseListResponseDto,
  PurchaseProductOptionsDto,
  PurchaseResponseDto,
  PurchaseUploadResponseDto,
  UpdatePurchaseDto,
} from './dto/purchases.dto';

const OBJ = { schema: { type: 'object' } } as const;
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

function uploadBody(field: string, description: string) {
  return ApiBody({
    schema: {
      type: 'object',
      required: [field],
      properties: {
        [field]: { type: 'string', format: 'binary', description },
      },
    },
  });
}

/**
 * Merchant Purchases — one ledger, two ways in:
 *
 * 1. In App (source=SHOP) — merchant buys in the Zomaal Shop; when the order
 *    is DELIVERED, rows appear here automatically and are read-only. The
 *    delivery itself credits packaging stock.
 *
 * 2. External (source=MANUAL) — Add Purchase: something bought outside the
 *    app, recorded by name with an optional photo and receipt. It is a cost
 *    record and does not change stock. Older app builds may still link a
 *    product/packaging item (legacy fields), which adds stock as before.
 *
 * Every purchase owns a "Purchase costs" expense (Expenses module).
 *
 * Figma: Purchases List (All / External Purchases / In App Purchases, date
 * filter, Total Purchase Cost), Purchases Details, Add Purchase.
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
      'Purchases List: one card per purchase, Total Purchase Cost and tab counts',
    description:
      'tab=ALL|EXTERNAL|IN_APP (MANUAL/FROM_SHOP still accepted). from/to are inclusive calendar days in timezone; omit both for all time. summary.totalPurchaseCost is in store currency for the selected tab; summary.counts gives every tab count for the same dates and search. An empty store returns 200 with no items.',
  })
  @ApiOkResponse({ type: PurchaseListResponseDto })
  @ApiBadRequestResponse({ type: ApiErrorDto })
  list(
    @CurrentStoreAccess() access: StoreAccess,
    @Query() query: ListPurchasesDto,
  ): Promise<PurchaseListResponseDto> {
    return this.purchases.list(access, query);
  }

  // Declared before :key so "product-options" is never read as a group key.
  @Get('product-options')
  @RequirePermission(PERMISSIONS.PURCHASES_MANAGE, PERMISSIONS.PRODUCTS_VIEW)
  @ApiOperation({
    summary:
      'Legacy Select Product sheet: your products and packaging (not the Zomaal Shop catalog)',
    description:
      'Used by older app builds only; the current Add Purchase form records a purchase by name. Each option has itemType PRODUCT or PACKAGING and supplierNames configured on that item. Products list their variants (send warehouseVariantId when there is more than one); packaging has a unit and its last price paid as costPrice. To buy from Zomaal, use /shop instead — delivery creates From Shop rows automatically.',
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
    summary: 'Legacy grouped history for one item (older app builds)',
    description:
      'Use the exact key from the list. Legacy keys without a currency suffix remain accepted; mixed-currency history returns null totalCost/currency and separate totalCostByCurrency amounts.',
  })
  @ApiOkResponse(OBJ)
  @ApiNotFoundResponse({ type: ApiErrorDto })
  group(@CurrentStoreAccess() access: StoreAccess, @Param('key') key: string) {
    return this.purchases.group(access.storeId, key);
  }

  @Post('images')
  @RequirePermission(PERMISSIONS.PURCHASES_MANAGE)
  @UseInterceptors(
    FileInterceptor('image', {
      limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @uploadBody('image', 'Real JPEG, PNG, or WebP bytes, maximum 5 MiB.')
  @ApiOperation({
    summary: 'Upload the Add Purchase product image',
    description:
      'Stored privately; the id is valid for 24 hours. Send it as imageAssetId on POST/PATCH /purchases.',
  })
  @ApiCreatedResponse({ type: PurchaseUploadResponseDto })
  @ApiBadRequestResponse({ type: ApiErrorDto })
  @ApiServiceUnavailableResponse({ type: ApiErrorDto })
  uploadImage(
    @CurrentStoreAccess() access: StoreAccess,
    @UploadedFile() file?: WarehouseMediaUploadFile,
  ): Promise<PurchaseUploadResponseDto> {
    return this.purchases.uploadImage(access.storeId, file);
  }

  @Post('receipts')
  @RequirePermission(PERMISSIONS.PURCHASES_MANAGE)
  @UseInterceptors(
    FileInterceptor('receipt', {
      limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @uploadBody('receipt', 'Real JPEG, PNG, or WebP bytes, maximum 5 MiB.')
  @ApiOperation({
    summary: 'Upload the Add Purchase receipt photo',
    description:
      'Stored privately; the id is valid for 24 hours. Send it as receiptAssetId on POST/PATCH /purchases.',
  })
  @ApiCreatedResponse({ type: PurchaseUploadResponseDto })
  @ApiBadRequestResponse({ type: ApiErrorDto })
  @ApiServiceUnavailableResponse({ type: ApiErrorDto })
  uploadReceipt(
    @CurrentStoreAccess() access: StoreAccess,
    @UploadedFile() file?: WarehouseMediaUploadFile,
  ): Promise<PurchaseUploadResponseDto> {
    return this.purchases.uploadReceipt(access.storeId, file);
  }

  @Get(':id')
  @RequirePermission(PERMISSIONS.PURCHASES_VIEW)
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary: 'Purchase Details: date, quantity, price and receipt',
  })
  @ApiOkResponse({ type: PurchaseResponseDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  get(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<PurchaseResponseDto> {
    return this.purchases.get(access.storeId, id);
  }

  @Get(':id/image')
  @RequirePermission(PERMISSIONS.PURCHASES_VIEW)
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiProduces('image/jpeg', 'image/png', 'image/webp')
  @ApiOperation({ summary: 'Read the photo added on Add Purchase' })
  @ApiOkResponse({ schema: { type: 'string', format: 'binary' } })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  streamImage(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('id', ParseUUIDPipe) id: string,
    @Res() response: Response,
  ): Promise<void> {
    return this.purchases.streamImage(access.storeId, id, response);
  }

  @Get(':id/receipt')
  @RequirePermission(PERMISSIONS.PURCHASES_VIEW)
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiProduces('image/jpeg', 'image/png', 'image/webp')
  @ApiOperation({ summary: 'Read the purchase Receipt Attachment' })
  @ApiOkResponse({ schema: { type: 'string', format: 'binary' } })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  streamReceipt(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('id', ParseUUIDPipe) id: string,
    @Res() response: Response,
  ): Promise<void> {
    return this.purchases.streamReceipt(access.storeId, id, response);
  }

  @Post()
  @RequirePermission(PERMISSIONS.PURCHASES_MANAGE)
  @ApiOperation({
    summary: 'Add Purchase (External: bought outside the Zomaal Shop)',
    description:
      'Records Purchase Name, Quantity Purchased, Unit Purchase Price and Purchase Date, with optional imageAssetId (POST /purchases/images) and receiptAssetId (POST /purchases/receipts). Total = quantity × unit price, saved as a "Purchase costs" expense in store currency. A named purchase does not change stock. Optional supplierName / invoiceNumber / paymentMethod are kept. Legacy item links (warehouseProductId or packagingMaterialId) still add stock unless addToStock=false. Rejects invalid inputs and money overflow with 400.',
  })
  @ApiCreatedResponse({ type: PurchaseResponseDto })
  @ApiBadRequestResponse({ type: ApiErrorDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  create(
    @CurrentStoreAccess() access: StoreAccess,
    @Body() dto: CreatePurchaseDto,
  ): Promise<PurchaseResponseDto> {
    return this.purchases.create(access, dto);
  }

  @Patch(':id')
  @RequirePermission(PERMISSIONS.PURCHASES_MANAGE)
  @ApiOperation({
    summary: 'Edit an External purchase (In App entries are read-only)',
    description:
      'Name can be changed on purchases recorded by name. A quantity change moves stock by the difference only when the purchase added stock (legacy item links). Its expense follows the new name, total, date, notes, payment method and receipt; imageAssetId / receiptAssetId null removes the photo.',
  })
  @ApiOkResponse({ type: PurchaseResponseDto })
  @ApiBadRequestResponse({ type: ApiErrorDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  @ApiConflictResponse({
    description: 'The stock it added is already reserved, sold or damaged.',
    type: ApiErrorDto,
  })
  update(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePurchaseDto,
  ): Promise<PurchaseResponseDto> {
    return this.purchases.update(access.storeId, id, dto);
  }

  @Delete(':id')
  @RequirePermission(PERMISSIONS.PURCHASES_MANAGE)
  @ApiOperation({
    summary: 'Delete an External purchase',
    description:
      'Removes its Purchase costs expense, receipt and photo, and any stock it added.',
  })
  @ApiOkResponse({ type: PurchaseDeletedResponseDto })
  @ApiNotFoundResponse({ type: ApiErrorDto })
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
