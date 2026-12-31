import { Prisma } from '@prisma/client';
import { isWriteConflict } from './write-conflict';

const known = (code: string, meta?: Record<string, unknown>) =>
  new Prisma.PrismaClientKnownRequestError('test', {
    code,
    clientVersion: 'test',
    meta,
  });
const driver = (kind: string, originalCode?: string) =>
  Object.assign(new Error(kind, { cause: { kind, originalCode } }), {
    name: 'DriverAdapterError',
  });
const raw = (driverAdapterError: unknown) =>
  known('P2010', { driverAdapterError });

describe('isWriteConflict', () => {
  it.each([
    ['found by a statement', known('P2034')],
    ['found by COMMIT', driver('TransactionWriteConflict')],
    ['found by a raw query', raw(driver('TransactionWriteConflict'))],
    ['that is a deadlock', driver('postgres', '40P01')],
    ['that is a deadlock in a raw query', raw(driver('postgres', '40P01'))],
  ])('recognizes a conflict %s', (_, error) => {
    expect(isWriteConflict(error)).toBe(true);
  });

  it.each([
    ['another Prisma error', known('P2002')],
    ['another driver error', driver('SocketTimeout')],
    ['another failed raw query', raw(driver('postgres', '25P02'))],
    ['a raw query error without details', known('P2010')],
    [
      'a driver error without a cause',
      Object.assign(new Error(), { name: 'DriverAdapterError' }),
    ],
    ['a plain error', new Error('TransactionWriteConflict')],
    ['nothing', undefined],
  ])('does not take %s for one', (_, error) => {
    expect(isWriteConflict(error)).toBe(false);
  });
});
