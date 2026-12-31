import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProduces,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionGuard } from '../access/permission.guard';
import { RequirePermission } from '../access/require-permission.decorator';
import { PERMISSIONS } from '../access/permissions';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import type { Response } from 'express';
import { ApiErrorDto } from '../common/dto/api-error.dto';
import {
  AddShopPackagingDto,
  CreatePackagingDto,
  PackagingListQueryDto,
  UpdatePackagingDto,
} from './dto/packaging.dto';
import {
  AddShopPackagingResponseDto,
  ArchivePackagingResponseDto,
  OwnedPackagingMaterialResponseDto,
  PackagingMaterialDetailResponseDto,
  PackagingSummaryResponseDto,
} from './dto/packaging-response.dto';
import { RequirePlanFeature } from '../billing/billing.decorators';
import { PLAN_FEATURES } from '../billing/plan-features';
import { MediaService } from './media.service';
import { PackagingService } from './packaging.service';

@ApiTags('Warehouse Packaging')
@ApiBearerAuth()
@ApiUnauthorizedResponse({
  description: 'Bearer token is missing, invalid, or expired.',
  type: ApiErrorDto,
})
@UseGuards(JwtAuthGuard, PermissionGuard)
@Controller('warehouse/packaging')
export class PackagingController {
  constructor(
    private readonly packaging: PackagingService,
    private readonly media: MediaService,
  ) {}

  @Get()
  @RequirePermission(PERMISSIONS.PRODUCTS_VIEW)
  @ApiProduces('application/json')
  @ApiOperation({
    summary: 'List packaging owned by the current merchant',
    description:
      'Auto Packaging list and the Add Product packaging selector. Returns active materials, both from Zomaal Shop (source SHOP, with shop variant/price/availability in shop) and added by the merchant (source MANUAL), sorted by name. available is on-hand minus reserved and damaged. An empty list is 200 [] (empty state).',
  })
  @ApiOkResponse({ type: [OwnedPackagingMaterialResponseDto] })
  @ApiBadRequestResponse({
    description: 'Invalid filter value.',
    type: ApiErrorDto,
  })
  @ApiNotFoundResponse({
    description: 'The authenticated user has no store.',
    type: ApiErrorDto,
  })
  list(@CurrentUser() user: JwtPayload, @Query() query: PackagingListQueryDto) {
    return this.packaging.listOwned(user.userId, query);
  }

  // Declared before :id so "summary" is never read as an id.
  @Get('summary')
  @RequirePermission(PERMISSIONS.PRODUCTS_VIEW)
  @ApiOperation({
    summary: 'Auto Packaging chip counts and the reorder banner',
    description:
      'Counts of active packaging by stock status (All / Low Stock / Out of Stock) and needsReorder for "N items need reordering".',
  })
  @ApiOkResponse({ type: PackagingSummaryResponseDto })
  summary(
    @CurrentUser() user: JwtPayload,
  ): Promise<PackagingSummaryResponseDto> {
    return this.packaging.summary(user.userId);
  }

  @Post('shop-items')
  @RequirePermission(PERMISSIONS.PRODUCTS_ADD, PERMISSIONS.SHOP_VIEW)
  @RequirePlanFeature(PLAN_FEATURES.SHOP)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Add a Zomaal Shop item to the packaging list (before buying)',
    description:
      'Creates SHOP packaging with 0 stock for that Shop product/variant ("Packaging Added!"). Buying it later adds the delivered quantity to this same item. Re-adding returns the existing item with created=false (an archived one is restored).',
  })
  @ApiCreatedResponse({ type: AddShopPackagingResponseDto })
  @ApiBadRequestResponse({
    description: 'Variant missing, unknown or not allowed for this product.',
    type: ApiErrorDto,
  })
  @ApiNotFoundResponse({
    description: 'Shop product not found or not on sale.',
    type: ApiErrorDto,
  })
  @ApiConflictResponse({
    description: 'The item kept changing at the same time; retry the request.',
    type: ApiErrorDto,
  })
  addFromShop(
    @CurrentUser() user: JwtPayload,
    @Body() dto: AddShopPackagingDto,
  ): Promise<AddShopPackagingResponseDto> {
    return this.packaging.addFromShop(user.userId, dto);
  }

  @Post()
  @RequirePermission(PERMISSIONS.PRODUCTS_ADD)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Add a packaging item',
    description:
      'For packaging bought outside Zomaal Shop. openingStock is recorded as an OPENING_BALANCE movement. Upload the photo first with POST /warehouse/media (purpose PACKAGING) and pass its id as imageUploadId.',
  })
  @ApiCreatedResponse({ type: PackagingMaterialDetailResponseDto })
  @ApiBadRequestResponse({
    description:
      'Invalid body, or the image upload is missing, expired or not purpose PACKAGING.',
    type: ApiErrorDto,
  })
  create(@CurrentUser() user: JwtPayload, @Body() dto: CreatePackagingDto) {
    return this.packaging.create(user.userId, dto);
  }

  @Get(':id')
  @RequirePermission(PERMISSIONS.PRODUCTS_VIEW)
  @ApiParam({
    name: 'id',
    format: 'uuid',
    description: 'Packaging material ID.',
  })
  @ApiOperation({
    summary: 'Packaging details',
    description:
      'Stock, minimum level, Shop variant/price, Auto Order state and the products (with their variants) that use it. For stock history call GET /warehouse/inventory/items/{inventoryItemId}/movements; for Update stock call PUT /warehouse/inventory/items/{inventoryItemId}/stock.',
  })
  @ApiOkResponse({ type: PackagingMaterialDetailResponseDto })
  @ApiBadRequestResponse({
    description: 'ID is not a UUID.',
    type: ApiErrorDto,
  })
  @ApiNotFoundResponse({
    description: 'Packaging not found.',
    type: ApiErrorDto,
  })
  get(
    @CurrentUser() user: JwtPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.packaging.get(user.userId, id);
  }

  @Patch(':id')
  @RequirePermission(PERMISSIONS.PRODUCTS_EDIT)
  @ApiParam({
    name: 'id',
    format: 'uuid',
    description: 'Packaging material ID.',
  })
  @ApiOperation({
    summary: 'Edit a packaging item',
    description:
      'Send only the fields to change. unit, minimumLevel and lowStockAlert can be changed on any packaging; name, sku and the photo only on merchant-added packaging (source MANUAL). Stock is changed through the inventory endpoints.',
  })
  @ApiOkResponse({ type: PackagingMaterialDetailResponseDto })
  @ApiBadRequestResponse({
    description:
      'Invalid body, image upload unusable, or a catalog field sent for Zomaal Shop packaging.',
    type: ApiErrorDto,
  })
  @ApiNotFoundResponse({
    description: 'Packaging not found.',
    type: ApiErrorDto,
  })
  update(
    @CurrentUser() user: JwtPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdatePackagingDto,
  ) {
    return this.packaging.update(user.userId, id, dto);
  }

  @Delete(':id')
  @RequirePermission(PERMISSIONS.PRODUCTS_DELETE)
  @ApiParam({
    name: 'id',
    format: 'uuid',
    description: 'Packaging material ID.',
  })
  @ApiOperation({
    summary: 'Archive a packaging item',
    description:
      'Hides it from the list and the product selector. Stock history is kept. Not allowed while a product still uses it.',
  })
  @ApiOkResponse({ type: ArchivePackagingResponseDto })
  @ApiBadRequestResponse({
    description: 'ID is not a UUID.',
    type: ApiErrorDto,
  })
  @ApiNotFoundResponse({
    description: 'Packaging not found.',
    type: ApiErrorDto,
  })
  @ApiConflictResponse({
    description: 'Still used by one or more products.',
    type: ApiErrorDto,
  })
  archive(
    @CurrentUser() user: JwtPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.packaging.archive(user.userId, id);
  }

  @Get(':id/image')
  @RequirePermission(PERMISSIONS.PRODUCTS_VIEW)
  @ApiParam({
    name: 'id',
    format: 'uuid',
    description: 'Owned packaging material ID.',
  })
  @ApiProduces('image/jpeg', 'image/png', 'image/webp')
  @ApiOperation({
    summary: 'Read an owned packaging material image',
    description:
      'Authenticated relative URL returned by packaging responses. The material must be active, owned by the current merchant, and have a catalog image.',
  })
  @ApiOkResponse({
    description: 'Raw packaging image bytes.',
    schema: { type: 'string', format: 'binary' },
  })
  @ApiBadRequestResponse({
    description: 'Packaging material ID is not a UUID.',
    type: ApiErrorDto,
  })
  @ApiNotFoundResponse({
    description: 'Store-owned active packaging image was not found.',
    type: ApiErrorDto,
  })
  @ApiServiceUnavailableResponse({
    description: 'The private Cloud Storage object could not be read.',
    type: ApiErrorDto,
  })
  async image(
    @CurrentUser() user: JwtPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Res() response: Response,
  ) {
    const objectName = await this.packaging.requireImageObject(user.userId, id);
    return this.media.streamPrivateObject(objectName, response);
  }
}
