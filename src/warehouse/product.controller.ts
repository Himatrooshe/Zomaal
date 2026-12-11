import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiConsumes,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProduces,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionGuard } from '../access/permission.guard';
import { RequirePermission } from '../access/require-permission.decorator';
import { PERMISSIONS } from '../access/permissions';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { ApiErrorDto } from '../common/dto/api-error.dto';
import {
  CompareCatalogQueryDto,
  CompareProductsQueryDto,
  CreateProductBundleDto,
  CreateWarehouseProductDto,
  ProductFilterCountsQueryDto,
  ProductPerformanceQueryDto,
  ProductStockListQueryDto,
  ProductStockView,
  UpdateProductStockDto,
  UpdateWarehouseProductDto,
  WarehouseProductQueryDto,
} from './dto/product.dto';
import {
  DeleteWarehouseProductResponseDto,
  ProductFilterCountsResponseDto,
  ProductLinkedCampaignsResponseDto,
  ProductStockDetailResponseDto,
  ProductStockListResponseDto,
  ProductStockSummaryResponseDto,
} from './dto/product-stock-response.dto';
import {
  CompareCatalogResponseDto,
  ComparePlatformsResponseDto,
  ProductComparisonResponseDto,
  ProductPerformanceResponseDto,
  WarehouseProductListResponseDto,
  WarehouseProductResponseDto,
} from './dto/product-response.dto';
import {
  ImportPlatformProductsDto,
  ProductImportResponseDto,
} from './dto/product-import.dto';
import { ProductComparisonPdfService } from './product-comparison-pdf.service';
import { ProductService } from './product.service';
import { ProductStockService } from './product-stock.service';

@ApiTags('Warehouse Products')
@ApiBearerAuth()
@ApiConsumes('application/json')
@ApiProduces('application/json')
@ApiUnauthorizedResponse({
  description: 'Bearer token is missing, invalid, or expired.',
  type: ApiErrorDto,
})
@UseGuards(JwtAuthGuard, PermissionGuard)
@Controller('warehouse/products')
export class ProductController {
  constructor(
    private readonly products: ProductService,
    private readonly comparisonPdf: ProductComparisonPdfService,
    private readonly stock: ProductStockService,
  ) {}

  @Get('stock-summary')
  @RequirePermission(PERMISSIONS.PRODUCTS_VIEW)
  @ApiOperation({
    summary: 'Products overview cards: total, wasted, incoming, returned stock',
    description:
      'Units and value (units × cost price, store currency) for the four Products cards, plus the product count for the page header. Total = on-hand. Wasted = damaged bucket + units recorded LOST/MISSING on verified returns. Incoming = incoming bucket. Returned = units verified back as GOOD/RETURNED/DAMAGED. Pack products are skipped (their stock is their components). Units with cost 0 are counted but not valued, as in Item Value. A store without products gets zeros.',
  })
  @ApiOkResponse({ type: ProductStockSummaryResponseDto })
  @ApiNotFoundResponse({
    description: 'The authenticated user has no store.',
    type: ApiErrorDto,
  })
  stockSummary(@CurrentUser() user: JwtPayload) {
    return this.stock.summary(user.userId);
  }

  @Get('filter-counts')
  @RequirePermission(PERMISSIONS.PRODUCTS_VIEW)
  @ApiOperation({
    summary: 'Counts for each Products filter option',
    description:
      'Count shown next to each filter chip. Each group applies the search and the other groups’ selections but not its own, so a count is what the list shows after tapping that option.',
  })
  @ApiOkResponse({ type: ProductFilterCountsResponseDto })
  @ApiNotFoundResponse({
    description: 'The authenticated user has no store.',
    type: ApiErrorDto,
  })
  filterCounts(
    @CurrentUser() user: JwtPayload,
    @Query() query: ProductFilterCountsQueryDto,
  ) {
    return this.products.filterCounts(user.userId, query);
  }

  @Get('stock/:view')
  @RequirePermission(PERMISSIONS.PRODUCTS_VIEW)
  @ApiParam({ name: 'view', enum: ProductStockView })
  @ApiOperation({
    summary: 'Wasted, Incoming or Returned stock list',
    description:
      'Products with at least one unit in the selected view, most units first, with the overall total. Returns an empty data array (200) when there are none.',
  })
  @ApiOkResponse({ type: ProductStockListResponseDto })
  @ApiBadRequestResponse({
    description: 'Unknown view or invalid query.',
    type: ApiErrorDto,
  })
  stockList(
    @CurrentUser() user: JwtPayload,
    @Param('view', new ParseEnumPipe(ProductStockView)) view: ProductStockView,
    @Query() query: ProductStockListQueryDto,
  ) {
    return this.stock.list(user.userId, view, query);
  }

  @Post()
  @RequirePermission(PERMISSIONS.PRODUCTS_ADD)
  @ApiOperation({
    summary: 'Create a complete merchant warehouse product',
    description:
      'Atomic Add Product operation used by the Figma flow. Creates the product, option/value definitions, all variants, one inventory item and barcode per variant, opening balances and movement history, the product image (one image per product), and optional packaging requirements. Tracking codes (productCode) and barcodes are generated automatically for every variant. The gift field is deprecated. Upload media first. Product status toggle maps to ACTIVE/DRAFT. The client must create and retain a unique idempotencyKey until the request succeeds.',
  })
  @ApiBody({
    type: CreateWarehouseProductDto,
    examples: {
      simpleProduct: {
        summary: 'Simple product; backend generates the barcode',
        value: {
          idempotencyKey: 'mobile-create-product-001',
          name: 'Wireless Headphones',
          description: 'Wireless noise-cancelling headphones.',
          categoryId: '48147007-8231-4702-a15c-62f423992583',
          status: 'ACTIVE',
          mainImageUploadId: '4b0c7fa2-4750-417d-802b-359afad4804c',
          basePrice: 249.99,
          costPrice: 120,
          stockQuantity: 50,
          lowStockAlertThreshold: 5,
          sku: 'HEADPHONE-001',
        },
      },
      variantsAndPackaging: {
        summary: 'Variant product with packaging tracking',
        value: {
          idempotencyKey: 'mobile-create-product-002',
          name: 'Premium Cotton T-Shirt',
          description: 'Cotton T-shirt available in multiple sizes.',
          categoryId: '48147007-8231-4702-a15c-62f423992583',
          status: 'ACTIVE',
          mainImageUploadId: '4b0c7fa2-4750-417d-802b-359afad4804c',
          basePrice: 50,
          costPrice: 20,
          stockQuantity: 0,
          lowStockAlertThreshold: 5,
          options: [{ name: 'Size', values: ['M', 'L', 'XL'] }],
          variants: [
            {
              optionValues: ['M'],
              sku: 'TSHIRT-M',
              price: 50,
              stockQuantity: 10,
            },
            {
              optionValues: ['L'],
              sku: 'TSHIRT-L',
              price: 50,
              stockQuantity: 10,
            },
            {
              optionValues: ['XL'],
              sku: 'TSHIRT-XL',
              price: 55,
              stockQuantity: 10,
            },
          ],
          packaging: [
            {
              packagingMaterialId: '2d5e2688-0818-429a-bb03-8351130c60ea',
              quantityPerUnit: 1,
            },
          ],
        },
      },
    },
  })
  @ApiCreatedResponse({
    description:
      'Complete created product. An identical idempotent retry returns this same resource.',
    type: WarehouseProductResponseDto,
  })
  @ApiBadRequestResponse({
    description:
      'Invalid/expired/reused media, inactive category, invalid gift or packaging reference, invalid barcode, missing/duplicate variant combination, or validation failure.',
    type: ApiErrorDto,
  })
  @ApiNotFoundResponse({
    description: 'The authenticated user has no store.',
    type: ApiErrorDto,
  })
  @ApiConflictResponse({
    description:
      'Duplicate store SKU/barcode, changed request under an existing idempotency key, or another uniqueness conflict.',
    type: ApiErrorDto,
  })
  create(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateWarehouseProductDto,
  ) {
    return this.products.create(user.userId, dto);
  }

  @Post('bundles')
  @RequirePermission(PERMISSIONS.PRODUCTS_ADD)
  @ApiOperation({
    summary: 'Create a product bundle from existing variants',
    description:
      'Creates a sellable bundle with a derived cost and derived stock. Available bundle stock is the minimum number of complete bundles that can be assembled from the selected component variants.',
  })
  @ApiBody({ type: CreateProductBundleDto })
  @ApiCreatedResponse({ type: WarehouseProductResponseDto })
  @ApiBadRequestResponse({
    description:
      'Invalid component, duplicate component, inactive category, or invalid image upload.',
    type: ApiErrorDto,
  })
  @ApiConflictResponse({
    description: 'Bundle SKU or idempotency key is already in use.',
    type: ApiErrorDto,
  })
  createBundle(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateProductBundleDto,
  ) {
    return this.products.createBundle(user.userId, dto);
  }

  @Post('import')
  @RequirePermission(PERMISSIONS.PRODUCTS_ADD)
  @ApiOperation({
    summary: 'Import products from Shopify, YouCan or Lightfunnels',
    description:
      'Creates Zomaal products from platform products picked via GET /warehouse/products/compare/products. Each variant keeps its platform SKU, price and (when provided) cost, and gets a Zomaal product code and barcode (a valid unused platform barcode is kept). The main image is copied when the platform exposes one. Products already imported, or with a SKU already used in Zomaal, are skipped. Past platform order lines with matching SKUs are linked; lines of already-delivered orders do not change stock. Each product is processed independently, so the response reports a status per product.',
  })
  @ApiBody({ type: ImportPlatformProductsDto })
  @ApiCreatedResponse({ type: ProductImportResponseDto })
  @ApiBadRequestResponse({
    description:
      'Validation failure, inactive category, or the platform is not connected.',
    type: ApiErrorDto,
  })
  importFromPlatform(
    @CurrentUser() user: JwtPayload,
    @Body() dto: ImportPlatformProductsDto,
  ) {
    return this.products.importFromPlatform(user.userId, dto);
  }

  @Get()
  @RequirePermission(PERMISSIONS.PRODUCTS_VIEW)
  @ApiOperation({
    summary: 'Search and list merchant warehouse products',
    description:
      'Use this endpoint for the Add Product gift-selection modal. Request status=ACTIVE to return gift-eligible products. Search matches product names and SKUs case-insensitively and barcodes exactly. Archived products are excluded when status is omitted.',
  })
  @ApiOkResponse({ type: WarehouseProductListResponseDto })
  @ApiBadRequestResponse({
    description: 'Invalid query value, UUID, status, page, or limit.',
    type: ApiErrorDto,
  })
  @ApiNotFoundResponse({
    description: 'The authenticated user has no store.',
    type: ApiErrorDto,
  })
  list(
    @CurrentUser() user: JwtPayload,
    @Query() query: WarehouseProductQueryDto,
  ) {
    return this.products.list(user.userId, query);
  }

  @Get('compare/platforms')
  @RequirePermission(PERMISSIONS.PRODUCTS_VIEW)
  @ApiOperation({
    summary: 'List platforms available for Compare Products',
    description:
      'Warehouse is always available. Shopify, YouCan, and Lightfunnels are available only when the store has an ACTIVE connection. Frontend should hide unavailable platforms from the dropdown.',
  })
  @ApiOkResponse({ type: ComparePlatformsResponseDto })
  listComparePlatforms(@CurrentUser() user: JwtPayload) {
    return this.products.listComparePlatforms(user.userId);
  }

  @Get('compare/products')
  @RequirePermission(PERMISSIONS.PRODUCTS_VIEW)
  @ApiOperation({
    summary: 'Search products for the Compare Products picker',
    description:
      'Returns a normalized catalog for the selected platform. Use `search` for name filtering. Warehouse and YouCan use page/limit; Shopify and Lightfunnels use limit + after cursor (`pagination.nextCursor`).',
  })
  @ApiOkResponse({ type: CompareCatalogResponseDto })
  @ApiBadRequestResponse({
    description: 'Platform is unsupported or not connected.',
    type: ApiErrorDto,
  })
  searchCompareProducts(
    @CurrentUser() user: JwtPayload,
    @Query() query: CompareCatalogQueryDto,
  ) {
    return this.products.searchCompareProducts(user.userId, query);
  }

  @Get('compare')
  @RequirePermission(PERMISSIONS.PRODUCTS_VIEW)
  @ApiOperation({
    summary: 'Compare two products side by side across catalogs',
    description:
      'Each side has its own platform (Warehouse / Shopify / YouCan / Lightfunnels) and product id. Returns the same 7D/30D/90D/custom metrics, insight, and null profit/CPO when a side has no warehouse cost.',
  })
  @ApiOkResponse({ type: ProductComparisonResponseDto })
  @ApiBadRequestResponse({
    description:
      'Same product on both sides, disconnected platform, or invalid query.',
    type: ApiErrorDto,
  })
  @ApiNotFoundResponse({
    description: 'Store or warehouse product was not found.',
    type: ApiErrorDto,
  })
  compare(
    @CurrentUser() user: JwtPayload,
    @Query() query: CompareProductsQueryDto,
  ) {
    return this.products.compare(user.userId, query);
  }

  @Get('compare/export')
  @RequirePermission(PERMISSIONS.PRODUCTS_VIEW)
  @ApiOperation({
    summary: 'Export a product comparison as a PDF',
    description:
      'Renders the same comparison returned by GET /warehouse/products/compare as a downloadable PDF report for the "Export Comparison" button.',
  })
  @ApiOkResponse({
    description: 'Binary PDF report.',
    content: {
      'application/pdf': { schema: { type: 'string', format: 'binary' } },
    },
  })
  @ApiBadRequestResponse({
    description:
      'Same product on both sides, disconnected platform, or invalid query.',
    type: ApiErrorDto,
  })
  @ApiNotFoundResponse({
    description: 'Store or warehouse product was not found.',
    type: ApiErrorDto,
  })
  async exportCompare(
    @CurrentUser() user: JwtPayload,
    @Query() query: CompareProductsQueryDto,
    @Res() response: Response,
  ) {
    const comparison = await this.products.compare(user.userId, query);
    const body = await this.comparisonPdf.render(comparison);
    response.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="product-comparison-${Date.now()}.pdf"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    response.send(body);
  }

  @Get(':id')
  @RequirePermission(PERMISSIONS.PRODUCTS_VIEW)
  @ApiParam({
    name: 'id',
    format: 'uuid',
    description: 'Store-owned warehouse product ID.',
  })
  @ApiOperation({
    summary: 'Get a complete warehouse product',
    description:
      'Returns everything required to redraw product details: category, ordered options and values, media URLs, variants, barcodes, inventory, gift card data, and packaging requirements.',
  })
  @ApiOkResponse({ type: WarehouseProductResponseDto })
  @ApiBadRequestResponse({
    description: 'Product ID is not a UUID.',
    type: ApiErrorDto,
  })
  @ApiNotFoundResponse({
    description: 'Store or store-owned product was not found.',
    type: ApiErrorDto,
  })
  get(
    @CurrentUser() user: JwtPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.products.get(user.userId, id);
  }

  @Get(':id/stock/:view')
  @RequirePermission(PERMISSIONS.PRODUCTS_VIEW)
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiParam({ name: 'view', enum: ProductStockView })
  @ApiOperation({
    summary: 'Wasted, Incoming or Returned stock details of one product',
    description:
      'Per-variant units, price and value for the details screen. view=wasted also returns the Damaged / Missing rows used by the product details damaged-stock section.',
  })
  @ApiOkResponse({ type: ProductStockDetailResponseDto })
  @ApiBadRequestResponse({
    description: 'Invalid product ID or view.',
    type: ApiErrorDto,
  })
  @ApiNotFoundResponse({
    description: 'Store or store-owned product was not found.',
    type: ApiErrorDto,
  })
  stockDetail(
    @CurrentUser() user: JwtPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('view', new ParseEnumPipe(ProductStockView)) view: ProductStockView,
  ) {
    return this.stock.detail(user.userId, id, view);
  }

  @Put(':id/stock')
  @RequirePermission(PERMISSIONS.PRODUCTS_EDIT)
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary: 'Update stock per variant',
    description:
      'Update Stock popup with one input per variant. Sets each listed variant’s final on-hand quantity in one transaction; every change is a MANUAL_ADJUSTMENT movement in the stock journal. Allowed for imported products too. Resending the same idempotencyKey does not move stock twice.',
  })
  @ApiOkResponse({ type: WarehouseProductResponseDto })
  @ApiBadRequestResponse({
    description:
      'Variant not in this product, repeated variant, a pack product, or a quantity below reserved + damaged stock.',
    type: ApiErrorDto,
  })
  @ApiNotFoundResponse({
    description: 'Store or store-owned product was not found.',
    type: ApiErrorDto,
  })
  @ApiConflictResponse({
    description: 'Inventory changed concurrently after three retries.',
    type: ApiErrorDto,
  })
  setStock(
    @CurrentUser() user: JwtPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateProductStockDto,
  ) {
    return this.products.setVariantStock(user.userId, id, dto);
  }

  @Get(':id/campaigns')
  @RequirePermission(PERMISSIONS.PRODUCTS_VIEW)
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary: 'Linked Campaigns of a product',
    description:
      'Ad campaigns linked to the product. Campaign-to-product linking is not available yet, so this returns available=false and an empty list (200).',
  })
  @ApiOkResponse({ type: ProductLinkedCampaignsResponseDto })
  @ApiNotFoundResponse({
    description: 'Store or store-owned product was not found.',
    type: ApiErrorDto,
  })
  linkedCampaigns(
    @CurrentUser() user: JwtPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.stock.linkedCampaigns(user.userId, id);
  }

  @Delete(':id')
  @RequirePermission(PERMISSIONS.PRODUCTS_DELETE)
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary: 'Delete a product (cannot be restored)',
    description:
      'Removes the product from every list, picker and compare search. History stays: order lines, purchases, returns and the stock journal keep their links, and tracking codes and barcodes stay reserved so old labels still scan. Remaining on-hand, damaged and incoming stock is written off with journaled adjustments; SKUs are released.',
  })
  @ApiOkResponse({ type: DeleteWarehouseProductResponseDto })
  @ApiNotFoundResponse({
    description:
      'Store or store-owned product was not found (or already deleted).',
    type: ApiErrorDto,
  })
  @ApiConflictResponse({
    description:
      'reason PRODUCT_IN_PACK: a variant is a component of a pack. reason PRODUCT_STOCK_RESERVED: stock is reserved for open orders.',
    type: ApiErrorDto,
  })
  remove(
    @CurrentUser() user: JwtPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.products.remove(user.userId, id);
  }

  @Get(':id/performance')
  @RequirePermission(PERMISSIONS.PRODUCTS_VIEW)
  @ApiParam({
    name: 'id',
    format: 'uuid',
    description: 'Store-owned warehouse product ID.',
  })
  @ApiOperation({
    summary: 'Get product-level order and financial performance',
    description:
      'Returns 7D, 30D, 90D, MAX (all time) or custom product performance based on normalized synchronized order lines matched by warehouse SKU.',
  })
  @ApiOkResponse({ type: ProductPerformanceResponseDto })
  performance(
    @CurrentUser() user: JwtPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: ProductPerformanceQueryDto,
  ) {
    return this.products.performance(user.userId, id, query);
  }

  @Patch(':id')
  @RequirePermission(PERMISSIONS.PRODUCTS_EDIT)
  @ApiParam({
    name: 'id',
    format: 'uuid',
    description: 'Store-owned warehouse product ID.',
  })
  @ApiOperation({
    summary: 'Edit a warehouse product',
    description:
      'Updates name, description, category, status, prices, costs, low-stock thresholds and SKUs. Also replaces the product image (one image per product; gallery and variant images are rejected), removes (null) a legacy gift, replaces packaging, replaces bundle components (bundle cost is recalculated), adds variants for existing options, and removes unused variants that have no stock, actual inventory movements, purchases, orders, gift or bundle uses. A zero opening-balance initialization alone does not block removal. Upload images first via the media upload endpoint. Send the latest version returned by GET/PATCH; the response increments it. Stock changes use the dedicated inventory endpoint.',
  })
  @ApiOkResponse({ type: WarehouseProductResponseDto })
  @ApiBadRequestResponse({
    description:
      'Invalid body, inactive category, invalid gift/packaging/bundle reference, or a variant that cannot be removed.',
    type: ApiErrorDto,
  })
  @ApiNotFoundResponse({
    description: 'Store or store-owned product was not found.',
    type: ApiErrorDto,
  })
  @ApiConflictResponse({
    description:
      'The supplied product version is stale, a SKU, barcode or product code is already used, or reason PRODUCT_EDIT_LOCKED: the product was imported from an ecom store and the request changes store-managed fields (listed in lockedFields).',
    type: ApiErrorDto,
  })
  update(
    @CurrentUser() user: JwtPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateWarehouseProductDto,
  ) {
    return this.products.update(user.userId, id, dto);
  }

  @Post(':id/archive')
  @RequirePermission(PERMISSIONS.PRODUCTS_EDIT)
  @ApiParam({
    name: 'id',
    format: 'uuid',
    description: 'Store-owned warehouse product ID.',
  })
  @ApiOperation({
    summary: 'Archive a warehouse product',
    description:
      'Soft-archives the product. Inventory history is preserved and default product lists stop returning it.',
  })
  @ApiCreatedResponse({ type: WarehouseProductResponseDto })
  @ApiBadRequestResponse({
    description: 'Product ID is not a UUID.',
    type: ApiErrorDto,
  })
  @ApiNotFoundResponse({
    description: 'Store or store-owned product was not found.',
    type: ApiErrorDto,
  })
  archive(
    @CurrentUser() user: JwtPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.products.archive(user.userId, id);
  }

  @Post(':id/activate')
  @RequirePermission(PERMISSIONS.PRODUCTS_EDIT)
  @ApiParam({
    name: 'id',
    format: 'uuid',
    description: 'Store-owned warehouse product ID.',
  })
  @ApiOperation({
    summary: 'Activate or restore a warehouse product',
    description:
      'Sets status to ACTIVE and clears archivedAt. The assigned category must still be active.',
  })
  @ApiCreatedResponse({ type: WarehouseProductResponseDto })
  @ApiBadRequestResponse({
    description: 'Product ID is invalid or its category is inactive.',
    type: ApiErrorDto,
  })
  @ApiNotFoundResponse({
    description: 'Store or store-owned product was not found.',
    type: ApiErrorDto,
  })
  activate(
    @CurrentUser() user: JwtPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.products.activate(user.userId, id);
  }

  @Post('backfill-product-codes')
  @RequirePermission(PERMISSIONS.PRODUCTS_EDIT)
  @ApiOperation({
    summary: 'Backfill Product Tracking Codes for existing variants',
    description:
      'One-time operation. Assigns a Product Tracking Code (e.g. "DH564BJ0") to every ' +
      'existing variant created before this feature shipped — new variants already get ' +
      'one automatically at creation. Idempotent — safe to call multiple times; only ' +
      'touches variants still missing a code.',
  })
  @ApiOkResponse({
    description: 'Backfill result.',
    schema: {
      type: 'object',
      properties: {
        processed: {
          type: 'number',
          description: 'Variants that received a new product code',
        },
        skipped: {
          type: 'number',
          description: 'Variants that failed to backfill',
        },
      },
    },
  })
  backfillProductCodes() {
    return this.products.backfillProductCodes();
  }
}
