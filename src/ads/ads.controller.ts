import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { AdsPlatform } from '@prisma/client';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionGuard } from '../access/permission.guard';
import { RequirePermission } from '../access/require-permission.decorator';
import { PERMISSIONS } from '../access/permissions';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { ApiErrorDto } from '../common/dto/api-error.dto';
import { AdsConnectionService } from './ads-connection.service';
import { AdsDashboardService } from './ads-dashboard.service';
import { AdsBusinessService } from './ads-business.service';
import { AdsCampaignLinkService } from './ads-campaign-link.service';
import {
  AdsBusinessAccountDto,
  AdsBusinessAccountListDto,
  AdsBusinessAdAccountListDto,
  AdsBusinessOptionListDto,
  AdsImportedCampaignDto,
  AdsImportedCampaignListDto,
  AdsImportedCampaignQueryDto,
  AdsProductCampaignListDto,
  ImportAdAccountsDto,
  LinkCampaignProductDto,
  SelectAdsBusinessDto,
} from './dto/ads-business.dto';
import { AdsConnectionDto, AdsConnectionListDto } from './dto/ads-connection.dto';
import {
  AdsCampaignListResponseDto,
  AdsCampaignsQueryDto,
  AdsStatisticsQueryDto,
  AdsStatisticsResponseDto,
} from './dto/ads-dashboard.dto';
import { RequirePlanFeature } from '../billing/billing.decorators';
import { PLAN_FEATURES } from '../billing/plan-features';

const PRIVATE_NO_STORE_HEADERS = {
  'Cache-Control': {
    description: 'Ads data is private to the authenticated store and must not be cached.',
    schema: { type: 'string', example: 'private, no-store' },
  },
};

// Platform-agnostic. Backs the "Ads Platforms" connect list and the shared
// Metrics/Statistic dashboard screens — works unchanged once Meta/Google/
// Snapchat get their own connect flow under their own /ads/<platform>
// controller (mirrors ads/tiktok.controller.ts).
@ApiTags('Ads')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionGuard)
@ApiUnauthorizedResponse({
  description: 'Missing or invalid Zomaal access token.',
  type: ApiErrorDto,
})
@RequirePlanFeature(PLAN_FEATURES.ADS)
@Controller('ads')
export class AdsController {
  constructor(
    private readonly connections: AdsConnectionService,
    private readonly dashboard: AdsDashboardService,
    private readonly businesses: AdsBusinessService,
    private readonly campaignLinks: AdsCampaignLinkService,
  ) {}

  @Get('connections')
  @RequirePermission(PERMISSIONS.ADS_VIEW)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'List connected ad platform accounts',
    description: 'Backs the "Ads Platforms" screen\'s connect/connected state per platform.',
  })
  @ApiQuery({ name: 'platform', enum: AdsPlatform, required: false })
  @ApiOkResponse({ type: AdsConnectionListDto, headers: PRIVATE_NO_STORE_HEADERS })
  @ApiNotFoundResponse({ description: 'The current user has not created a Zomaal store.', type: ApiErrorDto })
  async listConnections(
    @CurrentUser() user: JwtPayload,
    @Query('platform') platform?: AdsPlatform,
  ): Promise<AdsConnectionListDto> {
    const data = (await this.connections.listForStore(
      user.userId,
      platform,
    )) as AdsConnectionDto[];
    return { data };
  }

  @Delete('connections/:id')
  @RequirePermission(PERMISSIONS.ADS_MANAGE)
  @ApiOperation({
    summary: 'Disconnect one ad account ("Disconnect Account")',
    description:
      'Stops syncing, removes its selected campaigns and unlinks their products. Spend already synced is kept.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: AdsConnectionDto })
  @ApiNotFoundResponse({ description: 'Connection not found.', type: ApiErrorDto })
  async disconnect(
    @CurrentUser() user: JwtPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<AdsConnectionDto> {
    return (await this.connections.disconnect(user.userId, id)) as AdsConnectionDto;
  }

  @Get('campaigns')
  @RequirePermission(PERMISSIONS.ADS_VIEW)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Get tracked campaigns with performance metrics for one platform',
    description:
      'Backs the Metrics tab campaign cards (Spent/Clicks/Results/Cost-R/ROAS + expandable detail). ' +
      'Filter by ad account (connectionId), status and date range (from/to/timezone; omit for all time). ' +
      'ROAS = delivered revenue of the linked product, split by spend between campaigns sharing it, ' +
      '÷ spend, both in the store currency. available is false when the platform has no ACTIVE connection yet.',
  })
  @ApiOkResponse({ type: AdsCampaignListResponseDto, headers: PRIVATE_NO_STORE_HEADERS })
  @ApiBadRequestResponse({ description: 'Invalid query parameters.', type: ApiErrorDto })
  getCampaigns(
    @CurrentUser() user: JwtPayload,
    @Query() query: AdsCampaignsQueryDto,
  ): Promise<AdsCampaignListResponseDto> {
    return this.dashboard.getCampaigns(user.userId, query);
  }

  @Get('statistics')
  @RequirePermission(PERMISSIONS.ADS_VIEW)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Get the cross-platform metric breakdown ring chart',
    description:
      'Backs the Statistic tab ring chart + per-platform legend for one selected metric. ' +
      "Money metrics are converted to the store currency at each day's rate; spend without a rate is listed in unconverted. " +
      'Platforms with no ACTIVE connection report available:false and a 0 share.',
  })
  @ApiOkResponse({ type: AdsStatisticsResponseDto, headers: PRIVATE_NO_STORE_HEADERS })
  @ApiBadRequestResponse({ description: 'Invalid query parameters.', type: ApiErrorDto })
  getStatistics(
    @CurrentUser() user: JwtPayload,
    @Query() query: AdsStatisticsQueryDto,
  ): Promise<AdsStatisticsResponseDto> {
    return this.dashboard.getStatistics(user.userId, query);
  }

  @Get('business-accounts')
  @RequirePermission(PERMISSIONS.ADS_VIEW)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'List the store business account per platform',
    description:
      'One business account per platform (Meta Business Manager, TikTok Business Center, Snapchat organization, ' +
      'or the Google login). Platforms never connected are absent. After the OAuth redirect, status ' +
      'PENDING_SELECTION means the merchant must choose a business.',
  })
  @ApiQuery({ name: 'platform', enum: AdsPlatform, required: false })
  @ApiOkResponse({
    type: AdsBusinessAccountListDto,
    headers: PRIVATE_NO_STORE_HEADERS,
  })
  async listBusinessAccounts(
    @CurrentUser() user: JwtPayload,
    @Query('platform') platform?: AdsPlatform,
  ): Promise<AdsBusinessAccountListDto> {
    if (
      platform !== undefined &&
      !Object.values(AdsPlatform).includes(platform)
    ) {
      throw new BadRequestException('platform must be a valid ad platform');
    }
    return { data: await this.businesses.list(user.userId, platform) };
  }

  @Get('business-accounts/:id/businesses')
  @RequirePermission(PERMISSIONS.ADS_VIEW)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Businesses this login can connect ("Business Manager" screen)',
    description:
      'Read at the last authorization. Connect again to refresh the list.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({
    type: AdsBusinessOptionListDto,
    headers: PRIVATE_NO_STORE_HEADERS,
  })
  @ApiNotFoundResponse({
    description: 'Business account not found.',
    type: ApiErrorDto,
  })
  async listBusinesses(
    @CurrentUser() user: JwtPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<AdsBusinessOptionListDto> {
    return { data: await this.businesses.listBusinesses(user.userId, id) };
  }

  @Post('business-accounts/:id/select')
  @RequirePermission(PERMISSIONS.ADS_MANAGE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Choose the one business account for this platform',
    description:
      'Allowed while no ad account is imported from the current business. Ad accounts of the chosen business ' +
      'that were connected before business accounts existed are adopted.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: AdsBusinessAccountDto })
  @ApiNotFoundResponse({
    description: 'Business account or business not found.',
    type: ApiErrorDto,
  })
  @ApiConflictResponse({
    description:
      'Ad accounts are already imported from another business, or the platform must be connected again.',
    type: ApiErrorDto,
  })
  selectBusiness(
    @CurrentUser() user: JwtPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: SelectAdsBusinessDto,
  ): Promise<AdsBusinessAccountDto> {
    return this.businesses.selectBusiness(
      user.userId,
      id,
      dto.externalBusinessId,
    );
  }

  @Get('business-accounts/:id/ad-accounts')
  @RequirePermission(PERMISSIONS.ADS_VIEW)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary:
      'Ad accounts of the selected business ("Ad Accounts" / "Select ad account")',
    description:
      'imported marks the ones already in Zomaal. Empty until a business is selected.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({
    type: AdsBusinessAdAccountListDto,
    headers: PRIVATE_NO_STORE_HEADERS,
  })
  @ApiNotFoundResponse({
    description: 'Business account not found.',
    type: ApiErrorDto,
  })
  async listBusinessAdAccounts(
    @CurrentUser() user: JwtPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<AdsBusinessAdAccountListDto> {
    return { data: await this.businesses.listAdAccounts(user.userId, id) };
  }

  @Post('business-accounts/:id/ad-accounts/import')
  @RequirePermission(PERMISSIONS.ADS_MANAGE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Import ad accounts from the selected business ("Import N accounts")',
    description:
      'Adds the listed ad accounts; already imported ones stay. Then choose campaigns per ad account ' +
      'with POST /ads/{platform}/campaigns/{connectionId}/selection.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: AdsConnectionListDto })
  @ApiBadRequestResponse({
    description:
      'Invalid body, or the platform reported no currency for an ad account.',
    type: ApiErrorDto,
  })
  @ApiNotFoundResponse({
    description: 'Business account or ad account not found.',
    type: ApiErrorDto,
  })
  @ApiConflictResponse({
    description:
      'No business selected yet, or the platform must be connected again.',
    type: ApiErrorDto,
  })
  async importAdAccounts(
    @CurrentUser() user: JwtPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ImportAdAccountsDto,
  ): Promise<AdsConnectionListDto> {
    const data = (await this.businesses.importAdAccounts(
      user.userId,
      id,
      dto.externalAdAccountIds,
    )) as AdsConnectionDto[];
    return { data };
  }

  @Delete('business-accounts/:id')
  @RequirePermission(PERMISSIONS.ADS_MANAGE)
  @ApiOperation({
    summary: 'Disconnect the business account and all its ad accounts',
    description:
      'Stops syncing, removes the selected campaigns and unlinks their products. Nothing is deleted on the ' +
      'ad platform, and spend already synced stays in Home and Expenses.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: AdsBusinessAccountDto })
  @ApiNotFoundResponse({
    description: 'Business account not found.',
    type: ApiErrorDto,
  })
  disconnectBusiness(
    @CurrentUser() user: JwtPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<AdsBusinessAccountDto> {
    return this.businesses.disconnect(user.userId, id);
  }

  @Get('connections/:id/campaigns')
  @RequirePermission(PERMISSIONS.ADS_VIEW)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Imported campaigns of one ad account, with their linked product',
    description:
      'Backs the ad account Campaigns screen (search, All/Active/Inactive with counts, Link Product). ' +
      'Reads Zomaal data only; use the platform campaign list to add campaigns.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({
    type: AdsImportedCampaignListDto,
    headers: PRIVATE_NO_STORE_HEADERS,
  })
  @ApiNotFoundResponse({
    description: 'Connection not found.',
    type: ApiErrorDto,
  })
  listImportedCampaigns(
    @CurrentUser() user: JwtPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: AdsImportedCampaignQueryDto,
  ): Promise<AdsImportedCampaignListDto> {
    return this.campaignLinks.listImported(
      user.userId,
      id,
      query.status,
      query.search,
    );
  }

  @Put('campaigns/:id/product')
  @RequirePermission(PERMISSIONS.ADS_MANAGE)
  @ApiOperation({
    summary: 'Link a product to a campaign, swap it, or unlink it',
    description:
      'One product per campaign; a product can have several campaigns. ROAS counts delivered sales of this product. ' +
      'Send productId null to unlink.',
  })
  @ApiParam({ name: 'id', format: 'uuid', description: 'AdsCampaign id.' })
  @ApiOkResponse({ type: AdsImportedCampaignDto })
  @ApiBadRequestResponse({
    description: 'productId missing or invalid.',
    type: ApiErrorDto,
  })
  @ApiNotFoundResponse({
    description: 'Campaign or product not found.',
    type: ApiErrorDto,
  })
  @ApiConflictResponse({
    description: 'The campaign is not imported, or the product is archived.',
    type: ApiErrorDto,
  })
  linkProduct(
    @CurrentUser() user: JwtPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: LinkCampaignProductDto,
  ): Promise<AdsImportedCampaignDto> {
    if (dto.productId === undefined) {
      throw new BadRequestException('productId is required (null unlinks)');
    }
    return this.campaignLinks.linkProduct(user.userId, id, dto.productId);
  }

  @Delete('campaigns/:id')
  @RequirePermission(PERMISSIONS.ADS_MANAGE)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Remove a campaign from Zomaal ("Delete campaign?")',
    description:
      'Stops tracking and unlinks its product. Nothing changes on the ad platform; spend already synced is kept.',
  })
  @ApiParam({ name: 'id', format: 'uuid', description: 'AdsCampaign id.' })
  @ApiNoContentResponse({ description: 'Removed.' })
  @ApiNotFoundResponse({
    description: 'Campaign not found.',
    type: ApiErrorDto,
  })
  async removeCampaign(
    @CurrentUser() user: JwtPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.campaignLinks.remove(user.userId, id);
  }

  @Get('products/:productId/campaigns')
  @RequirePermission(PERMISSIONS.ADS_VIEW)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Campaigns linked to a product ("Linked Campaigns")',
    description: 'Every platform. Empty list (200) when none are linked.',
  })
  @ApiParam({ name: 'productId', format: 'uuid' })
  @ApiOkResponse({
    type: AdsProductCampaignListDto,
    headers: PRIVATE_NO_STORE_HEADERS,
  })
  @ApiNotFoundResponse({ description: 'Product not found.', type: ApiErrorDto })
  listProductCampaigns(
    @CurrentUser() user: JwtPayload,
    @Param('productId', new ParseUUIDPipe()) productId: string,
  ): Promise<AdsProductCampaignListDto> {
    return this.campaignLinks.listForProduct(user.userId, productId);
  }
}
