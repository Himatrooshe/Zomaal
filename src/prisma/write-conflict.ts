import { Prisma } from '@prisma/client';

/**
 * True when PostgreSQL gave up on a transaction because of another one, so
 * the whole transaction can be run again. A conflict found by a statement is
 * a P2034. One found only by COMMIT comes as the raw error of the driver
 * adapter (seen in Prisma 7.8).
 */
export function isWriteConflict(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError)
    return error.code === 'P2034';
  if (!(error instanceof Error) || error.name !== 'DriverAdapterError')
    return false;
  const cause = error.cause as { kind?: unknown } | null | undefined;
  return cause?.kind === 'TransactionWriteConflict';
}
