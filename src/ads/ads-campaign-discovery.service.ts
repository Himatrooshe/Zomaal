import { Injectable, Logger } from '@nestjs/common';
import {
  AdsConnectionStatus,
  AdsPlatform,
  type AdsConnection,
} from '@prisma/client';
import { activeAccountWhere } from '../billing/subscription-status.util';
import { PrismaService } from '../prisma/prisma.service';
import { GoogleAdsApiService } from './google/google-ads-api.service';
import { GoogleAdsCampaignService } from './google/google-ads-campaign.service';
import { MetaAdsApiService } from './meta/meta-ads-api.service';
import { MetaAdsCampaignService } from './meta/meta-ads-campaign.service';
import { SnapchatAdsApiService } from './snapchat/snapchat-ads-api.service';
import { SnapchatAdsService } from './snapchat/snapchat-ads.service';
import { TikTokAdsCampaignService } from './tiktok/tiktok-ads-campaign.service';

export interface CampaignDiscoveryResult {
  connectionsChecked: number;
  connectionsFailed: number;
  campaignsSeen: number;
}

/**
 * Scheduled campaign-list refresh, so campaigns launched outside Zomaal are
 * stored without the merchant opening "Select Campaigns". It reuses each
 * provider's own refresh, so stored fields and tracking are exactly what a
 * manual refresh produces; it never tracks or links anything.
 *
 * Only ad accounts of stores that turned on WhatsApp "Campaign Launch" alerts
 * are refreshed, to keep provider API calls to what a feature needs.
 */
@Injectable()
export class AdsCampaignDiscoveryService {
  private readonly logger = new Logger(AdsCampaignDiscoveryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly meta: MetaAdsCampaignService,
    private readonly metaApi: MetaAdsApiService,
    private readonly tiktok: TikTokAdsCampaignService,
    private readonly google: GoogleAdsCampaignService,
    private readonly googleApi: GoogleAdsApiService,
    private readonly snapchat: SnapchatAdsService,
    private readonly snapchatApi: SnapchatAdsApiService,
  ) {}

  async discover(platform: AdsPlatform): Promise<CampaignDiscoveryResult> {
    const result: CampaignDiscoveryResult = {
      connectionsChecked: 0,
      connectionsFailed: 0,
      campaignsSeen: 0,
    };
    if (!this.isEnabled(platform)) return result;

    const connections = await this.prisma.adsConnection.findMany({
      where: {
        platform,
        status: AdsConnectionStatus.ACTIVE,
        store: {
          user: activeAccountWhere(),
          whatsAppCampaignAlertSetting: { enabled: true },
        },
      },
    });

    for (const connection of connections) {
      try {
        result.campaignsSeen += await this.refresh(connection);
        result.connectionsChecked += 1;
      } catch (error) {
        // A failing account must not stop the others or the metrics sync.
        result.connectionsFailed += 1;
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          `${platform} campaign discovery failed for connection ${connection.id}: ${message}`,
        );
      }
    }
    return result;
  }

  private refresh(connection: AdsConnection): Promise<number> {
    switch (connection.platform) {
      case AdsPlatform.META:
        return this.meta.refreshCampaigns(connection);
      case AdsPlatform.TIKTOK:
        return this.tiktok.refreshCampaigns(connection);
      case AdsPlatform.GOOGLE:
        return this.google.refreshCampaigns(connection);
      case AdsPlatform.SNAPCHAT:
        return this.snapchat.refreshCampaigns(connection);
    }
  }

  private isEnabled(platform: AdsPlatform): boolean {
    switch (platform) {
      case AdsPlatform.META:
        return this.metaApi.isEnabled();
      case AdsPlatform.GOOGLE:
        return this.googleApi.isEnabled();
      case AdsPlatform.SNAPCHAT:
        return this.snapchatApi.isEnabled();
      case AdsPlatform.TIKTOK:
        return true;
    }
  }
}
