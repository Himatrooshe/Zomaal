import { ConflictException } from '@nestjs/common';
import {
  EcommerceConnectionStatus,
  type EcommercePlatform,
} from '@prisma/client';

export const PLATFORM_ACCOUNT_ALREADY_CONNECTED =
  'PLATFORM_ACCOUNT_ALREADY_CONNECTED';

const LABELS: Record<string, string> = {
  SHOPIFY: 'Shopify',
  YOUCAN: 'YouCan',
  LIGHTFUNNELS: 'Lightfunnels',
};

/**
 * A store links one account per platform. Connecting a different account
 * while one is still linked (active or awaiting re-authorization) is refused;
 * the merchant disconnects the current account first. Reconnecting the same
 * account is always allowed.
 */
export function assertOneAccountPerPlatform(
  existing: {
    externalAccountId: string;
    status: EcommerceConnectionStatus;
  } | null,
  incomingAccountId: string,
  platform: EcommercePlatform,
): void {
  if (
    existing &&
    existing.status !== EcommerceConnectionStatus.DISCONNECTED &&
    existing.externalAccountId !== incomingAccountId
  ) {
    const label = LABELS[platform] ?? platform;
    throw new ConflictException({
      statusCode: 409,
      error: 'Conflict',
      reason: PLATFORM_ACCOUNT_ALREADY_CONNECTED,
      platform,
      connectedAccount: existing.externalAccountId,
      message: `This store already has a ${label} account connected. Disconnect it before connecting a different one.`,
    });
  }
}

/** The machine-readable reason carried by a refused connection, if any. */
export function platformConnectFailureReason(error: unknown): string | null {
  if (!(error instanceof ConflictException)) return null;
  const body = error.getResponse();
  return body && typeof body === 'object' && 'reason' in body
    ? String(body.reason)
    : null;
}
