import { Prisma } from '@prisma/client';
import { isWriteConflict } from './write-conflict';

const known = (code: string) =>
  new Prisma.PrismaClientKnownRequestError('test', {
    code,
    clientVersion: 'test',
  });
const driver = (kind: string) =>
  Object.assign(new Error(kind, { cause: { kind } }), {
    name: 'DriverAdapterError',
  });

describe('isWriteConflict', () => {
  it.each([
    ['found by a statement', known('P2034')],
    ['found by COMMIT', driver('TransactionWriteConflict')],
  ])('recognizes a conflict %s', (_, error) => {
    expect(isWriteConflict(error)).toBe(true);
  });

  it.each([
    ['another Prisma error', known('P2002')],
    ['another driver error', driver('SocketTimeout')],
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
