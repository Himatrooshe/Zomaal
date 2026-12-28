import {
  Controller,
  Logger,
  Header,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import {
  WhatsAppDispatchService,
  type DispatchSummary,
} from './whatsapp-dispatch.service';
import { WhatsAppTokenRenewalService } from './whatsapp-token-renewal.service';
import { WhatsAppSchedulerGuard } from './whatsapp-scheduler.guard';
import {
  WhatsAppCampaignAlertService,
  type CampaignAlertSummary,
} from './whatsapp-campaign-alert.service';

@ApiExcludeController()
@UseGuards(WhatsAppSchedulerGuard)
@Controller('internal/whatsapp')
export class WhatsAppSchedulerController {
  private readonly logger = new Logger(WhatsAppSchedulerController.name);

  constructor(
    private readonly dispatch: WhatsAppDispatchService,
    private readonly campaignAlerts: WhatsAppCampaignAlertService,
    private readonly tokenRenewal: WhatsAppTokenRenewalService,
  ) {}

  @Post('dispatch')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async run(): Promise<
    DispatchSummary & { campaignAlerts: CampaignAlertSummary | null }
  > {
    // Queue new-campaign alerts first so this same run can send them. A
    // failure here must never stop customer messages from going out.
    const campaignAlerts = await this.campaignAlerts
      .enqueueNew()
      .catch((err: Error) => {
        this.logger.error(`Campaign launch alerts failed: ${err.message}`);
        return null;
      });
    return { ...(await this.dispatch.runDue()), campaignAlerts };
  }

  @Post('tokens/renew')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  renewTokens() {
    return this.tokenRenewal.renewExpiring();
  }
}
