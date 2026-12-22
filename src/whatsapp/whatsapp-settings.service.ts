import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { WhatsAppConnectionStatus } from '@prisma/client';
import { StoreAccessService } from '../access/store-access.service';
import { PrismaService } from '../prisma/prisma.service';
import { requireWhatsAppOwner } from './whatsapp-access.util';
import { WhatsAppConnectionService } from './whatsapp-connection.service';
import { resolveCountryCode, toE164 } from './whatsapp-phone.util';
import {
  ALL_WHATSAPP_TEMPLATES,
  CAMPAIGN_LAUNCH_TEMPLATE,
  MAX_DELAY_MINUTES,
  WHATSAPP_LANGUAGES,
  WHATSAPP_TEMPLATES,
  WHATSAPP_TRIGGERS,
  WHATSAPP_TRIGGER_DISPLAY_ORDER,
  WHATSAPP_TRIGGER_LABELS,
  WhatsAppTemplateStatus,
  isWhatsAppTrigger,
  type WhatsAppLanguage,
} from './whatsapp.constants';

export const TEMPLATE_VARIABLES = [
  'customer_name',
  'order_number',
  'store_name',
] as const;

export const CAMPAIGN_LAUNCH_VARIABLES = [
  'campaign_name',
  'ad_platform',
  'store_name',
] as const;

@Injectable()
export class WhatsAppSettingsService {
  private readonly logger = new Logger(WhatsAppSettingsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storeAccess: StoreAccessService,
    private readonly connections: WhatsAppConnectionService,
    private readonly configService: ConfigService,
  ) {}

  async listStatusSettings(userId: string) {
    const access = await requireWhatsAppOwner(this.storeAccess, userId);
    const [settings, connection, templates, campaignSetting, store] =
      await Promise.all([
        this.prisma.whatsAppStatusSetting.findMany({
          where: { storeId: access.storeId },
        }),
        this.prisma.whatsAppConnection.findUnique({
          where: { storeId: access.storeId },
          select: { language: true, displayPhoneNumber: true },
        }),
        this.prisma.whatsAppTemplate.findMany({
          where: { storeId: access.storeId },
          select: { name: true, language: true, status: true },
        }),
        this.prisma.whatsAppCampaignAlertSetting.findUnique({
          where: { storeId: access.storeId },
        }),
        this.prisma.store.findUnique({
          where: { id: access.storeId },
          select: { country: true, user: { select: { phone: true } } },
        }),
      ]);
    const language = (connection?.language ?? 'fr') as WhatsAppLanguage;
    const settingByTrigger = new Map(settings.map((s) => [s.trigger, s]));
    const statusByKey = new Map(
      templates.map((t) => [`${t.name}:${t.language}`, t.status]),
    );

    const country = resolveCountryCode(
      store?.country,
      this.configService.get<string>('OTP_DEFAULT_COUNTRY'),
    );
    const ownerPhone = toE164(store?.user.phone, country);
    const senderPhone = toE164(connection?.displayPhoneNumber, country);

    return {
      language,
      variables: TEMPLATE_VARIABLES,
      campaignLaunch: {
        enabled: campaignSetting?.enabled ?? false,
        enabledAt:
          campaignSetting?.enabled && campaignSetting.enabledAt
            ? campaignSetting.enabledAt.toISOString()
            : null,
        recipientConfigured: !!ownerPhone && ownerPhone !== senderPhone,
        variables: CAMPAIGN_LAUNCH_VARIABLES,
        templateName: CAMPAIGN_LAUNCH_TEMPLATE.name,
        templateStatus:
          statusByKey.get(`${CAMPAIGN_LAUNCH_TEMPLATE.name}:${language}`) ??
          WhatsAppTemplateStatus.NOT_SUBMITTED,
        body: CAMPAIGN_LAUNCH_TEMPLATE.bodies[language],
      },
      data: WHATSAPP_TRIGGER_DISPLAY_ORDER.map((trigger) => {
        const setting = settingByTrigger.get(trigger);
        const template = WHATSAPP_TEMPLATES[trigger];
        return {
          trigger,
          label: WHATSAPP_TRIGGER_LABELS[trigger],
          enabled: setting?.enabled ?? false,
          delayMinutes: setting?.delayMinutes ?? 0,
          templateName: template.name,
          templateStatus:
            statusByKey.get(`${template.name}:${language}`) ??
            WhatsAppTemplateStatus.NOT_SUBMITTED,
          body: template.bodies[language],
        };
      }),
    };
  }

  async updateStatusSetting(
    userId: string,
    trigger: string,
    input: { enabled?: boolean; delayMinutes?: number },
  ) {
    if (!isWhatsAppTrigger(trigger)) {
      throw new BadRequestException(
        `trigger must be one of ${WHATSAPP_TRIGGERS.join(', ')}`,
      );
    }
    if (
      input.delayMinutes !== undefined &&
      (!Number.isInteger(input.delayMinutes) ||
        input.delayMinutes < 0 ||
        input.delayMinutes > MAX_DELAY_MINUTES)
    ) {
      throw new BadRequestException(
        `delayMinutes must be a whole number between 0 and ${MAX_DELAY_MINUTES}`,
      );
    }
    const access = await requireWhatsAppOwner(this.storeAccess, userId);
    const data = {
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      ...(input.delayMinutes !== undefined
        ? { delayMinutes: input.delayMinutes }
        : {}),
    };
    await this.prisma.whatsAppStatusSetting.upsert({
      where: { storeId_trigger: { storeId: access.storeId, trigger } },
      create: { storeId: access.storeId, trigger, ...data },
      update: data,
    });
    const all = await this.listStatusSettings(userId);
    return all.data.find((s) => s.trigger === trigger)!;
  }

  /**
   * "Campaign Launch" toggle. Turning it on starts a new window: only
   * campaigns the ads sync stores from now on are announced. If the alert
   * template was never submitted to Meta, submit it now (best effort; Meta
   * still has to approve it before anything is sent).
   */
  async updateCampaignLaunch(userId: string, enabled: boolean) {
    const access = await requireWhatsAppOwner(this.storeAccess, userId);
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const current = await tx.whatsAppCampaignAlertSetting.findUnique({
        where: { storeId: access.storeId },
      });
      const enabledAt = enabled
        ? current?.enabled && current.enabledAt
          ? current.enabledAt
          : now
        : null;
      await tx.whatsAppCampaignAlertSetting.upsert({
        where: { storeId: access.storeId },
        create: { storeId: access.storeId, enabled, enabledAt },
        update: { enabled, enabledAt },
      });
    });

    if (enabled)
      await this.submitCampaignTemplateIfMissing(userId, access.storeId);
    return (await this.listStatusSettings(userId)).campaignLaunch;
  }

  private async submitCampaignTemplateIfMissing(
    userId: string,
    storeId: string,
  ): Promise<void> {
    const [connection, submitted] = await Promise.all([
      this.prisma.whatsAppConnection.findUnique({
        where: { storeId },
        select: { status: true },
      }),
      this.prisma.whatsAppTemplate.count({
        where: {
          storeId,
          name: CAMPAIGN_LAUNCH_TEMPLATE.name,
          status: { not: WhatsAppTemplateStatus.NOT_SUBMITTED },
        },
      }),
    ]);
    if (
      connection?.status !== WhatsAppConnectionStatus.ACTIVE ||
      submitted >= WHATSAPP_LANGUAGES.length
    ) {
      return;
    }
    await this.connections.syncTemplates(userId).catch((err: Error) => {
      // The toggle is saved either way; the template can be resubmitted
      // with POST /whatsapp/templates/sync.
      this.logger.warn(
        `Campaign template submission failed for store ${storeId}: ${err.message}`,
      );
    });
  }

  async listTemplates(userId: string) {
    const access = await requireWhatsAppOwner(this.storeAccess, userId);
    const rows = await this.prisma.whatsAppTemplate.findMany({
      where: { storeId: access.storeId },
    });
    const byKey = new Map(rows.map((r) => [`${r.name}:${r.language}`, r]));

    return {
      variables: TEMPLATE_VARIABLES,
      data: ALL_WHATSAPP_TEMPLATES.flatMap((template) => {
        return WHATSAPP_LANGUAGES.map((language) => {
          const row = byKey.get(`${template.name}:${language}`);
          return {
            kind: template.kind,
            trigger: template.trigger,
            name: template.name,
            language,
            body: template.bodies[language],
            status: row?.status ?? WhatsAppTemplateStatus.NOT_SUBMITTED,
            rejectedReason: row?.rejectedReason ?? null,
            updatedAt: row?.updatedAt.toISOString() ?? null,
          };
        });
      }),
    };
  }
}
