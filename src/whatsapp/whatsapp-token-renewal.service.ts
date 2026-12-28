import { Injectable, Logger } from '@nestjs/common';
import { WhatsAppConnectionStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { MetaWhatsAppApiService } from './meta-whatsapp-api.service';
import {
  whatsAppAccessTokenContext,
  WhatsAppTokenEncryptionService,
} from './whatsapp-token-encryption.service';

const RENEW_BEFORE_MS = 20 * 24 * 60 * 60 * 1000;
const MAX_PER_RUN = 500;

/**
 * Embedded Signup tokens last 60 days. Renewing daily from 20 days before the
 * end leaves many attempts, so a failure only needs a log line: the current
 * token keeps working, and a dead one is reported by the normal send path.
 */
@Injectable()
export class WhatsAppTokenRenewalService {
  private readonly logger = new Logger(WhatsAppTokenRenewalService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly meta: MetaWhatsAppApiService,
    private readonly encryption: WhatsAppTokenEncryptionService,
  ) {}

  async renewExpiring() {
    const summary = { due: 0, renewed: 0, failed: 0 };
    if (!this.meta.isEnabled()) return summary;

    const now = new Date();
    const connections = await this.prisma.whatsAppConnection.findMany({
      where: {
        status: WhatsAppConnectionStatus.ACTIVE,
        encryptedAccessToken: { not: null },
        accessTokenExpiresAt: {
          gt: now,
          lte: new Date(now.getTime() + RENEW_BEFORE_MS),
        },
      },
      select: {
        id: true,
        storeId: true,
        wabaId: true,
        encryptedAccessToken: true,
      },
      orderBy: { accessTokenExpiresAt: 'asc' },
      take: MAX_PER_RUN,
    });
    summary.due = connections.length;

    for (const connection of connections) {
      try {
        const context = whatsAppAccessTokenContext(connection.wabaId);
        const renewed = await this.meta.renewAccessToken(
          this.encryption.decrypt(connection.encryptedAccessToken!, context),
        );
        // Matching the old token keeps a reconnect or disconnect that happened
        // meanwhile from being overwritten.
        await this.prisma.whatsAppConnection.updateMany({
          where: {
            id: connection.id,
            status: WhatsAppConnectionStatus.ACTIVE,
            encryptedAccessToken: connection.encryptedAccessToken,
          },
          data: {
            encryptedAccessToken: this.encryption.encrypt(
              renewed.accessToken,
              context,
            ),
            accessTokenExpiresAt: renewed.expiresAt,
          },
        });
        summary.renewed += 1;
      } catch (error) {
        summary.failed += 1;
        this.logger.error(
          `WhatsApp token renewal failed for store ${connection.storeId}: ${
            error instanceof Error ? error.message : 'unknown error'
          }`,
        );
      }
    }
    return summary;
  }
}
