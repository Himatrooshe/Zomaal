import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AdsConnectionStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StoreAccessService } from '../access/store-access.service';
import { isRunningStatus } from './ads-status.util';
import type {
  AdsImportedCampaignDto,
  AdsImportedCampaignListDto,
  AdsProductCampaignListDto,
} from './dto/ads-business.dto';

// Imported campaigns of one ad account ("Ad account name" screen) and the
// campaign -> product link. A campaign advertises at most one product; a
// product can be advertised by several campaigns on any platform.
@Injectable()
export class AdsCampaignLinkService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storeAccess: StoreAccessService,
  ) {}

  async listImported(
    userId: string,
    connectionId: string,
    status: 'all' | 'active' | 'inactive' = 'all',
    search?: string,
  ): Promise<AdsImportedCampaignListDto> {
    const store = await this.storeAccess.requireStore(userId);
    const connection = await this.prisma.adsConnection.findFirst({
      where: { id: connectionId, storeId: store.id },
      select: { id: true, displayName: true },
    });
    if (!connection) throw new NotFoundException('Ads connection not found');
    const campaigns = await this.prisma.adsCampaign.findMany({
      where: {
        connectionId,
        tracked: true,
        ...(search
          ? { name: { contains: search, mode: 'insensitive' as const } }
          : {}),
      },
      include: { product: { select: { id: true, name: true } } },
      orderBy: { name: 'asc' },
    });
    const rows: AdsImportedCampaignDto[] = campaigns.map((campaign) => ({
      id: campaign.id,
      externalCampaignId: campaign.externalCampaignId,
      name: campaign.name,
      status: campaign.status,
      active: isRunningStatus(campaign.status),
      startDate: campaign.startDate?.toISOString() ?? null,
      endDate: campaign.endDate?.toISOString() ?? null,
      linkedProduct: campaign.product,
    }));
    const active = rows.filter((row) => row.active).length;
    return {
      connectionId: connection.id,
      accountName: connection.displayName,
      counts: { all: rows.length, active, inactive: rows.length - active },
      data: rows.filter((row) =>
        status === 'all' ? true : row.active === (status === 'active'),
      ),
    };
  }

  /** "Link Product" / swap. productId null unlinks. */
  async linkProduct(
    userId: string,
    campaignId: string,
    productId: string | null,
  ): Promise<AdsImportedCampaignDto> {
    const store = await this.storeAccess.requireStore(userId);
    const campaign = await this.owned(store.id, campaignId);
    if (productId) {
      if (
        !campaign.tracked ||
        campaign.connection.status === AdsConnectionStatus.DISCONNECTED
      ) {
        throw new ConflictException(
          'Import this campaign before linking a product',
        );
      }
      const product = await this.prisma.warehouseProduct.findFirst({
        where: { id: productId, storeId: store.id },
        select: { id: true, archivedAt: true },
      });
      if (!product) throw new NotFoundException('Product not found');
      if (product.archivedAt) {
        throw new ConflictException('An archived product cannot be linked');
      }
    }
    const updated = await this.prisma.adsCampaign.update({
      where: { id: campaign.id },
      data: {
        productId,
        productLinkedAt:
          productId === null
            ? null
            : productId === campaign.productId
              ? campaign.productLinkedAt
              : new Date(),
      },
      include: { product: { select: { id: true, name: true } } },
    });
    return {
      id: updated.id,
      externalCampaignId: updated.externalCampaignId,
      name: updated.name,
      status: updated.status,
      active: isRunningStatus(updated.status),
      startDate: updated.startDate?.toISOString() ?? null,
      endDate: updated.endDate?.toISOString() ?? null,
      linkedProduct: updated.product,
    };
  }

  /**
   * "Delete campaign": stops tracking it in Zomaal and unlinks its product.
   * Nothing changes on the ad platform, and spend already synced is kept.
   */
  async remove(userId: string, campaignId: string): Promise<void> {
    const store = await this.storeAccess.requireStore(userId);
    const campaign = await this.owned(store.id, campaignId);
    await this.prisma.adsCampaign.update({
      where: { id: campaign.id },
      data: { tracked: false, productId: null, productLinkedAt: null },
    });
  }

  /** Linked Campaigns on the product details page. */
  async listForProduct(
    userId: string,
    productId: string,
  ): Promise<AdsProductCampaignListDto> {
    const store = await this.storeAccess.requireStore(userId);
    const product = await this.prisma.warehouseProduct.findFirst({
      where: { id: productId, storeId: store.id },
      select: { id: true },
    });
    if (!product) throw new NotFoundException('Product not found');
    const campaigns = await this.prisma.adsCampaign.findMany({
      where: { productId, connection: { storeId: store.id } },
      include: {
        connection: {
          select: {
            id: true,
            platform: true,
            displayName: true,
            currency: true,
          },
        },
      },
      orderBy: [{ productLinkedAt: 'desc' }, { name: 'asc' }],
    });
    return {
      productId,
      data: campaigns.map((campaign) => ({
        id: campaign.id,
        name: campaign.name,
        platform: campaign.connection.platform,
        status: campaign.status,
        active: isRunningStatus(campaign.status),
        connectionId: campaign.connection.id,
        accountName: campaign.connection.displayName,
        currency: campaign.currency ?? campaign.connection.currency,
        linkedAt: campaign.productLinkedAt?.toISOString() ?? null,
      })),
    };
  }

  private async owned(storeId: string, campaignId: string) {
    const campaign = await this.prisma.adsCampaign.findFirst({
      where: { id: campaignId, connection: { storeId } },
      include: { connection: { select: { status: true } } },
    });
    if (!campaign) throw new NotFoundException('Campaign not found');
    return campaign;
  }
}
