import { ForbiddenException } from '@nestjs/common';
import type { StoreAccess } from '../access/store-access.service';

/**
 * Courier API credentials belong to the store owner. Staff with order access
 * can use a connected courier but cannot connect, replace or remove one.
 */
export function assertCanManageCouriers(access: StoreAccess): void {
  if (!access.isOwner) {
    throw new ForbiddenException({
      statusCode: 403,
      error: 'Forbidden',
      message:
        'Only the store owner can connect or disconnect a shipping company.',
      reason: 'OWNER_REQUIRED',
    });
  }
}
