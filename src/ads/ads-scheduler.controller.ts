import {
  Controller,
  Header,
  Logger,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { AdsPlatform } from '@prisma/client';
import {
  AdsCampaignDiscoveryService,
  type CampaignDiscoveryResult,
} from './ads-campaign-discovery.service';
import { AdsSchedulerGuard } from './ads-scheduler.guard';
import { SnapchatAdsService } from './snapchat/snapchat-ads.service';
import {
  TikTokAdsSyncService,
  type ScheduledTikTokAdsSyncResponse,
} from './tiktok/tiktok-ads-sync.service';
import {
  GoogleAdsSyncService,
  type ScheduledGoogleAdsSyncResponse,
} from './google/google-ads-sync.service';
import {
  MetaAdsSyncService,
  type ScheduledMetaAdsSyncResponse,
} from './meta/meta-ads-sync.service';

@ApiExcludeController()
@UseGuards(AdsSchedulerGuard)
@Controller('internal/ads')
export class AdsSchedulerController {
  constructor(
    private readonly tiktokSync: TikTokAdsSyncService,
    private readonly googleSync: GoogleAdsSyncService,
    private readonly metaSync: MetaAdsSyncService,
    private readonly snapchatSync: SnapchatAdsService,
    private readonly discovery: AdsCampaignDiscoveryService,
  ) {}

  private readonly logger = new Logger(AdsSchedulerController.name);

  @Post('tiktok/sync')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async synchronizeTikTok(): Promise<
    ScheduledTikTokAdsSyncResponse & {
      campaignDiscovery: CampaignDiscoveryResult | null;
    }
  > {
    const result = await this.tiktokSync.syncAllActiveConnections();
    return {
      ...result,
      campaignDiscovery: await this.discover(AdsPlatform.TIKTOK),
    };
  }

  @Post('google/sync')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async synchronizeGoogle(): Promise<
    ScheduledGoogleAdsSyncResponse & {
      campaignDiscovery: CampaignDiscoveryResult | null;
    }
  > {
    const result = await this.googleSync.syncAllActiveConnections();
    return {
      ...result,
      campaignDiscovery: await this.discover(AdsPlatform.GOOGLE),
    };
  }

  @Post('meta/sync')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async synchronizeMeta(): Promise<
    ScheduledMetaAdsSyncResponse & {
      campaignDiscovery: CampaignDiscoveryResult | null;
    }
  > {
    const result = await this.metaSync.syncAllActiveConnections();
    return {
      ...result,
      campaignDiscovery: await this.discover(AdsPlatform.META),
    };
  }

  @Post('snapchat/sync')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async synchronizeSnapchat() {
    const result = await this.snapchatSync.syncAll();
    return {
      ...result,
      campaignDiscovery: await this.discover(AdsPlatform.SNAPCHAT),
    };
  }

  /** New-campaign discovery runs after the metrics sync and never fails it. */
  private discover(
    platform: AdsPlatform,
  ): Promise<CampaignDiscoveryResult | null> {
    return this.discovery.discover(platform).catch((error: Error) => {
      this.logger.error(
        `${platform} campaign discovery failed: ${error.message}`,
      );
      return null;
    });
  }
}
