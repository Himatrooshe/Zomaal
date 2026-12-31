import { setTimeout } from 'node:timers/promises';
import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { PrismaService } from './prisma.service';

const DEADLOCK = '40P01';

/**
 * True when PostgreSQL gave up on a transaction because of another one
 * (serialization failure or deadlock), so the whole transaction can be run
 * again. Prisma 7.8 reports it in different ways:
 * - by a model query: P2034;
 * - by a raw query, such as SELECT ... FOR UPDATE: P2010, with the driver's
 *   error in `meta`;
 * - by COMMIT, and for a deadlock in a model query: the driver's own error.
 */
export function isWriteConflict(error: unknown): boolean {
  let driverError: unknown = error;
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === 'P2034') return true;
    driverError = error.meta?.driverAdapterError;
  } else if (!(error instanceof Error) || error.name !== 'DriverAdapterError') {
    return false;
  }
  const cause = (
    driverError as
      | { cause?: { kind?: unknown; originalCode?: unknown } }
      | null
      | undefined
  )?.cause;
  return (
    cause?.kind === 'TransactionWriteConflict' ||
    cause?.originalCode === DEADLOCK
  );
}

/**
 * Runs `work` in a Serializable transaction and starts it again after a
 * conflict; a 409 when the last attempt loses too. `work` runs several
 * times, so it must read whatever it decides on through `tx` and must not
 * do anything outside the database.
 *
 * `retryUnique` also retries a unique key taken by a parallel request. Only
 * for work that then finds and uses that row.
 */
export async function serializableTransaction<T>(
  prisma: Pick<PrismaService, '$transaction'>,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
  { retryUnique = false }: { retryUnique?: boolean } = {},
): Promise<T> {
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    try {
      return await prisma.$transaction(work, {
        maxWait: 10_000,
        timeout: 30_000,
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      });
    } catch (error) {
      const lostRace =
        isWriteConflict(error) ||
        (retryUnique &&
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002');
      if (!lostRace) throw error;
      // Without a pause, a busy product can beat every attempt within a few ms.
      if (attempt < 5) await setTimeout(Math.random() * 50 * attempt);
    }
  }
  throw new ConflictException(
    'Inventory changed concurrently; retry the request',
  );
}
