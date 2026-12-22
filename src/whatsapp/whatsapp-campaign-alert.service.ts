import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AdsPlatform,
  Prisma,
  WhatsAppMessageKind,
  WhatsAppMessageStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { resolveCountryCode, toE164 } from './whatsapp-phone.util';
import {
  CAMPAIGN_LAUNCH_IDEMPOTENCY_PREFIX,
  CAMPAIGN_LAUNCH_TEMPLATE,
  WHATSAPP_LANGUAGES,
  type WhatsAppLanguage,
} from './whatsapp.constants';

/**
 * Campaigns stored within this many minutes of an ad account's first stored
 * campaign are that account's initial import, not new launches.
 */
export const CAMPAIGN_BASELINE_GRACE_MINUTES = 10;
/** Campaigns stored longer ago than this are never announced. */
export const CAMPAIGN_ALERT_LOOKBACK_DAYS = 7;
const BATCH_SIZE = 200;

export const AD_PLATFORM_LABELS: Record<AdsPlatform, string> = {
  META: 'Meta',
  TIKTOK: 'TikTok',
  GOOGLE: 'Google',
  SNAPCHAT: 'Snapchat',
};

export interface CampaignAlertSummary {
  queued: number;
  skipped: number;
}

interface NewCampaignRow {
  campaignId: string;
  campaignName: string;
  platform: AdsPlatform;
  storeId: string;
}

/**
 * Turns campaigns the ads sync stored for the first time into owner WhatsApp
 * messages. It only reads AdsCampaign, so every way a campaign gets stored
 * (scheduled discovery or a manual refresh) is covered. The unique
 * (storeId, idempotencyKey) makes it one message per campaign, ever: a
 * re-sync or a concurrent run finds the row and inserts nothing.
 *
 * The messages go through the normal dispatch queue, which checks the
 * connection, the toggle, Meta template approval, pricing and balance, and
 * charges the merchant's WhatsApp balance like any other message.
 */
@Injectable()
export class WhatsAppCampaignAlertService {
  private readonly logger = new Logger(WhatsAppCampaignAlertService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
  ) {}

  async enqueueNew(now = new Date()): Promise<CampaignAlertSummary> {
    const since = new Date(
      now.getTime() - CAMPAIGN_ALERT_LOOKBACK_DAYS * 86_400_000,
    );
    const rows = await this.prisma.$queryRaw<NewCampaignRow[]>`
      SELECT c."id" AS "campaignId", c."name" AS "campaignName",
        conn."platform" AS "platform", conn."storeId" AS "storeId"
      FROM "AdsCampaign" c
      JOIN "AdsConnection" conn ON conn."id" = c."connectionId"
      JOIN "WhatsAppCampaignAlertSetting" s ON s."storeId" = conn."storeId"
      WHERE s."enabled" = true
        AND s."enabledAt" IS NOT NULL
        AND c."createdAt" >= s."enabledAt"
        AND c."createdAt" >= ${since}
        AND conn."status" = 'ACTIVE'::"AdsConnectionStatus"
        AND c."createdAt" > (
          SELECT MIN(f."createdAt") FROM "AdsCampaign" f
          WHERE f."connectionId" = c."connectionId"
        ) + make_interval(mins => ${CAMPAIGN_BASELINE_GRACE_MINUTES})
        AND NOT EXISTS (
          SELECT 1 FROM "WhatsAppMessage" m
          WHERE m."storeId" = conn."storeId"
            AND m."idempotencyKey" = ${CAMPAIGN_LAUNCH_IDEMPOTENCY_PREFIX} || c."id"
        )
      ORDER BY c."createdAt" ASC, c."id" ASC
      LIMIT ${BATCH_SIZE}`;
    if (!rows.length) return { queued: 0, skipped: 0 };

    const storeIds = [...new Set(rows.map((r) => r.storeId))];
    const stores = await this.prisma.store.findMany({
      where: { id: { in: storeIds } },
      select: {
        id: true,
        businessName: true,
        country: true,
        baseCurrency: true,
        user: { select: { phone: true } },
        whatsAppConnection: {
          select: { language: true, displayPhoneNumber: true },
        },
      },
    });
    const storeById = new Map(stores.map((s) => [s.id, s]));
    const defaultCountry = this.configService.get<string>(
      'OTP_DEFAULT_COUNTRY',
    );

    const data: Prisma.WhatsAppMessageCreateManyInput[] = [];
    for (const row of rows) {
      const store = storeById.get(row.storeId);
      if (!store) continue;
      const language = toLanguage(store.whatsAppConnection?.language);
      const country = resolveCountryCode(store.country, defaultCountry);
      const recipient = toE164(store.user.phone, country);
      const sender = toE164(
        store.whatsAppConnection?.displayPhoneNumber,
        country,
      );
      const skip = !recipient
        ? {
            code: 'OWNER_PHONE_MISSING',
            message:
              'The store owner has no valid phone number for WhatsApp alerts',
          }
        : recipient === sender
          ? {
              code: 'SENDER_IS_RECIPIENT',
              message:
                'The owner phone is the connected WhatsApp Business number, which cannot message itself',
            }
          : null;
      data.push({
        storeId: store.id,
        kind: WhatsAppMessageKind.CAMPAIGN_LAUNCH,
        trigger: null,
        adsCampaignId: row.campaignId,
        templateName: CAMPAIGN_LAUNCH_TEMPLATE.name,
        language,
        recipientPhone: skip ? '' : recipient!,
        variables: [
          templateParam(row.campaignName, 60),
          AD_PLATFORM_LABELS[row.platform] ?? row.platform,
          templateParam(store.businessName, 60),
        ],
        status: skip
          ? WhatsAppMessageStatus.SKIPPED
          : WhatsAppMessageStatus.SCHEDULED,
        errorCode: skip?.code ?? null,
        errorMessage: skip?.message ?? null,
        sendAfter: now,
        currency: store.baseCurrency,
        idempotencyKey: `${CAMPAIGN_LAUNCH_IDEMPOTENCY_PREFIX}${row.campaignId}`,
      });
    }
    if (!data.length) return { queued: 0, skipped: 0 };

    // skipDuplicates: a concurrent run that already inserted the same
    // campaign wins; this one adds nothing for it.
    await this.prisma.whatsAppMessage.createMany({
      data,
      skipDuplicates: true,
    });
    const skipped = data.filter(
      (d) => d.status === WhatsAppMessageStatus.SKIPPED,
    ).length;
    this.logger.log(
      `Campaign launch alerts: ${data.length - skipped} queued, ${skipped} skipped`,
    );
    return { queued: data.length - skipped, skipped };
  }
}

function toLanguage(value: string | null | undefined): WhatsAppLanguage {
  return (WHATSAPP_LANGUAGES as readonly string[]).includes(value ?? '')
    ? (value as WhatsAppLanguage)
    : 'fr';
}

/** Meta rejects body parameters with new lines, tabs or 4+ spaces. */
function templateParam(value: string, max: number): string {
  const clean = value.replace(/\s+/g, ' ').trim() || '-';
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}
