import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  SalaryExpenseHandling,
  SalaryFrequency,
  SalaryPaymentMethod,
  SalaryPaymentStatus,
  StaffStatus,
} from '@prisma/client';
import {
  StaffSalaryService,
  advance,
  resumeSalarySchedule,
} from './staff-salary.service';
import type { CreateSalaryPaymentDto } from './dto/staff-salary.dto';

const profile = {
  id: 'profile-1',
  timezone: 'UTC',
  staffMemberId: 'staff-1',
  baseSalary: new Prisma.Decimal('100'),
  startDate: new Date('2026-01-31'),
  nextPaymentDate: new Date('2026-09-30'),
  frequency: SalaryFrequency.MONTHLY,
  paymentMethod: SalaryPaymentMethod.CASH,
  expenseHandling: SalaryExpenseHandling.AUTOMATIC,
  notes: null,
};
const staff = {
  id: 'staff-1',
  name: 'Sara',
  photoUrl: null,
  jobTitle: 'Operations',
  storeId: 'store-1',
  status: StaffStatus.ACTIVE,
  salaryProfile: profile,
};
const payment = {
  id: 'payment-1',
  staffMemberId: staff.id,
  staffMember: staff,
  amount: new Prisma.Decimal('100'),
  paymentDate: new Date('2026-09-01'),
  scheduledFor: new Date('2026-09-01'),
  paidAt: null,
  status: SalaryPaymentStatus.PENDING,
  paymentMethod: SalaryPaymentMethod.CASH,
  frequency: SalaryFrequency.MONTHLY,
  expenseHandling: SalaryExpenseHandling.AUTOMATIC,
  expenseId: null,
  receiptUrl: null,
  notes: null,
};
const batch: CreateSalaryPaymentDto = {
  idempotencyKey: '14a3a49b-2d65-45cd-b467-8ae3e6f59142',
  staffMemberIds: [staff.id],
  paymentDate: '2026-09-01',
  paymentMethod: SalaryPaymentMethod.CASH,
};
function build() {
  const profileQueries = jest
    .fn<
      Promise<{ staffMemberId: string; staffMember: { storeId: string } }[]>,
      []
    >()
    .mockResolvedValue([]);
  const rawQuery = jest.fn<Promise<unknown[]>, [TemplateStringsArray]>();
  const prisma: any = {
    $queryRaw: rawQuery,
    staffMember: {
      findFirst: jest.fn().mockResolvedValue(staff),
      findUnique: jest.fn().mockResolvedValue(staff),
      findUniqueOrThrow: jest.fn().mockResolvedValue(staff),
    },
    staffSalaryProfile: {
      findUnique: jest.fn().mockResolvedValue(profile),
      findMany: profileQueries,
      upsert: jest.fn(),
      update: jest.fn(),
    },
    staffSalaryPayment: {
      findFirst: jest
        .fn()
        .mockImplementation(({ where }: any) =>
          where.id ? { staffMemberId: staff.id } : null,
        ),
      findUnique: jest.fn().mockResolvedValue(null),
      findUniqueOrThrow: jest.fn().mockResolvedValue({ ...payment }),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn(),
      update: jest.fn(),
      count: jest.fn().mockResolvedValue(1),
      aggregate: jest.fn(),
    },
    expenseCategory: {
      findFirst: jest.fn().mockResolvedValue({ id: 'salary-category' }),
      upsert: jest.fn(),
    },
    expense: { create: jest.fn().mockResolvedValue({ id: 'expense-1' }) },
    mediaAsset: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
  };
  rawQuery.mockImplementation((query: TemplateStringsArray) =>
    query.join('').includes('FROM "StaffSalaryProfile"')
      ? profileQueries().then((rows) =>
          rows.map((p) => ({
            staffMemberId: p.staffMemberId,
            storeId: p.staffMember.storeId,
          })),
        )
      : Promise.resolve([{ id: staff.id }]),
  );
  prisma.$transaction = jest.fn((cb) => cb(prisma));
  prisma.staffSalaryPayment.create.mockImplementation(({ data }: any) => ({
    ...payment,
    ...data,
    amount: new Prisma.Decimal(data.amount),
    staffMember: staff,
  }));
  prisma.staffSalaryPayment.update.mockImplementation(({ data }: any) => ({
    ...payment,
    ...data,
    staffMember: staff,
  }));
  prisma.staffSalaryProfile.upsert.mockImplementation(({ update }: any) => ({
    ...profile,
    ...update,
    baseSalary: new Prisma.Decimal(update.baseSalary),
  }));
  const access = {
    requireOwner: jest.fn().mockResolvedValue({
      storeId: 'store-1',
      baseCurrency: 'MAD',
      isOwner: true,
    }),
  };
  return {
    prisma,
    access,
    service: new StaffSalaryService(prisma, access as never),
  };
}

describe('StaffSalaryService lifecycle', () => {
  afterEach(() => jest.useRealTimers());
  it('gates salary management to owners before reading or writing', async () => {
    const { service, access, prisma } = build();
    access.requireOwner.mockRejectedValue(new ForbiddenException());
    await expect(
      service.createPayments('staff-user', batch),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
  it('rejects cross-store profiles and payments', async () => {
    const { service, prisma } = build();
    prisma.staffMember.findFirst.mockResolvedValue(null);
    prisma.staffSalaryPayment.findFirst.mockResolvedValue(null);
    await expect(
      service.getProfile('owner', 'other-staff'),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.confirmPayment('owner', 'other-payment', {}),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
  it('preserves the schedule when switching expense mode or editing amount', async () => {
    const { service } = build();
    const result = await service.setProfile('owner', staff.id, {
      baseSalary: '200',
      startDate: '2026-01-31',
      frequency: SalaryFrequency.MONTHLY,
      paymentMethod: SalaryPaymentMethod.CASH,
      expenseHandling: SalaryExpenseHandling.MANUAL,
    });
    expect(result.nextPaymentDate).toBe('2026-09-30T00:00:00.000Z');
    expect(result.expenseHandling).toBe('MANUAL');
  });
  it('changing frequency alone preserves the next due date instead of recreating history', async () => {
    const { service } = build();
    const result = await service.setProfile('owner', staff.id, {
      baseSalary: '100',
      startDate: '2026-01-31',
      frequency: SalaryFrequency.WEEKLY,
      paymentMethod: SalaryPaymentMethod.CASH,
    });
    expect(result.nextPaymentDate).toBe('2026-09-30T00:00:00.000Z');
  });
  it('a frequency change starts a new schedule, without editing previous obligations', async () => {
    const { service, prisma } = build();
    const result = await service.setProfile('owner', staff.id, {
      baseSalary: '200',
      startDate: '2026-10-01',
      frequency: SalaryFrequency.WEEKLY,
      paymentMethod: SalaryPaymentMethod.CASH,
    });
    expect(result.nextPaymentDate).toBe('2026-10-01T00:00:00.000Z');
    expect(prisma.staffSalaryPayment.update).not.toHaveBeenCalled();
  });
  it('creates pending records without expenses even for automatic profiles', async () => {
    const { service, prisma } = build();
    const result = await service.createPayments('owner', batch);
    expect(result.payments[0]).toMatchObject({
      status: 'PENDING',
      paidAt: null,
      amount: '100.00',
      jobTitle: 'Operations',
      expenseRecorded: false,
      frequency: 'MONTHLY',
    });
    expect(prisma.expense.create).not.toHaveBeenCalled();
    expect(
      prisma.staffSalaryPayment.create.mock.calls[0][0].data,
    ).toMatchObject({
      scheduledFor: new Date('2026-09-01'),
      idempotencyKey: batch.idempotencyKey,
    });
  });
  it('rejects cross-store batches through the locked staff lookup', async () => {
    const { service, prisma } = build();
    prisma.$queryRaw.mockResolvedValue([]);
    await expect(service.createPayments('owner', batch)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.staffSalaryPayment.create).not.toHaveBeenCalled();
  });
  it('does not recreate legacy payments that have no scheduled date key', async () => {
    const { service, prisma } = build();
    prisma.staffSalaryPayment.findFirst.mockResolvedValue({
      id: 'legacy-payment',
    });
    await expect(service.createPayments('owner', batch)).rejects.toThrow(
      'legacy-payment',
    );
    expect(prisma.staffSalaryPayment.create).not.toHaveBeenCalled();
  });
  it('requires amount if no profile exists', async () => {
    const { service, prisma } = build();
    prisma.staffMember.findUniqueOrThrow.mockResolvedValue({
      ...staff,
      salaryProfile: null,
    });
    await expect(service.createPayments('owner', batch)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
  it('returns the existing batch on retry and rejects a changed request with the same key', async () => {
    const { service, prisma } = build();
    await service.createPayments('owner', batch);
    const saved = prisma.staffSalaryPayment.create.mock.results[0].value;
    prisma.staffSalaryPayment.findMany.mockResolvedValue([saved]);
    await service.createPayments('owner', batch);
    expect(prisma.staffSalaryPayment.create).toHaveBeenCalledTimes(1);
    await expect(
      service.createPayments('owner', { ...batch, amount: '200' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
  it('rejects a new batch if the scheduled obligation exists', async () => {
    const { service, prisma } = build();
    prisma.staffSalaryPayment.findUnique.mockResolvedValue(payment);
    await expect(service.createPayments('owner', batch)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(prisma.staffSalaryPayment.create).not.toHaveBeenCalled();
  });
  it('an explicit paid batch creates its automatic expense using actual payout time', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-09-29T12:00:00Z'));
    const { service, prisma } = build();
    const result = await service.createPayments('owner', {
      ...batch,
      status: SalaryPaymentStatus.PAID,
    });
    expect(result.payments[0].expenseId).toBe('expense-1');
    expect(prisma.expense.create.mock.calls[0][0].data).toMatchObject({
      amount: new Prisma.Decimal('100'),
      spentAt: new Date('2026-09-29T12:00:00Z'),
      paymentMethod: 'CASH',
      storeId: 'store-1',
      staffMemberId: staff.id,
    });
  });
  it('confirmation creates one automatic expense and repeated confirmation is harmless', async () => {
    const { service, prisma } = build();
    const result = await service.confirmPayment('owner', payment.id, {
      paidAt: '2026-01-01',
      paymentMethod: SalaryPaymentMethod.BANK_TRANSFER,
    });
    expect(result).toMatchObject({
      status: 'PAID',
      expenseId: 'expense-1',
      paymentMethod: 'BANK_TRANSFER',
    });
    prisma.staffSalaryPayment.findUniqueOrThrow.mockResolvedValue({
      ...payment,
      status: SalaryPaymentStatus.PAID,
      expenseId: 'expense-1',
    });
    await service.confirmPayment('owner', payment.id, {});
    expect(prisma.expense.create).toHaveBeenCalledTimes(1);
  });
  it('manual handling records the linked expense and its record action is retry safe', async () => {
    const { service, prisma } = build();
    prisma.staffSalaryPayment.findUniqueOrThrow.mockResolvedValue({
      ...payment,
      expenseHandling: 'MANUAL',
    });
    await service.recordExpense('owner', payment.id);
    prisma.staffSalaryPayment.findUniqueOrThrow.mockResolvedValue({
      ...payment,
      status: 'PAID',
      paidAt: new Date('2026-01-01'),
      expenseHandling: 'MANUAL',
      expenseId: 'expense-1',
    });
    await service.recordExpense('owner', payment.id);
    expect(prisma.expense.create).toHaveBeenCalledTimes(1);
  });
  it('recording a pending salary marks it paid and future confirmations fail', async () => {
    const { service, prisma } = build();
    const result = await service.recordExpense('owner', payment.id);
    expect(result).toMatchObject({ status: 'PAID', expenseId: 'expense-1' });
    await expect(
      service.confirmPayment('owner', payment.id, { paidAt: '2100-01-01' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.expense.create).toHaveBeenCalledTimes(1);
  });
  it('stale receipts reject the transaction', async () => {
    const { service, prisma } = build();
    prisma.mediaAsset.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      service.createPayments('owner', { ...batch, receiptAssetId: 'asset-1' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.expense.create).not.toHaveBeenCalled();
  });
  it.each([SalaryExpenseHandling.AUTOMATIC, SalaryExpenseHandling.MANUAL])(
    'scheduler handles %s obligations and catches up',
    async (mode) => {
      jest.useFakeTimers().setSystemTime(new Date('2026-10-31T12:00:00Z'));
      const { service, prisma } = build();
      prisma.staffSalaryProfile.findMany.mockResolvedValue([
        { staffMemberId: staff.id, staffMember: staff },
      ]);
      prisma.staffSalaryProfile.findUnique.mockResolvedValue({
        ...profile,
        expenseHandling: mode,
        staffMember: staff,
      });
      expect(await service.runAutomaticPayments()).toEqual({
        processed: 2,
        skippedInactive: 0,
      });
      expect(
        prisma.staffSalaryPayment.create.mock.calls[0][0].data,
      ).toMatchObject({
        status: mode === SalaryExpenseHandling.AUTOMATIC ? 'PAID' : 'PENDING',
        expenseHandling: mode,
      });
      expect(
        prisma.staffSalaryProfile.update.mock.calls[0][0].data.nextPaymentDate.toISOString(),
      ).toBe('2026-11-30T00:00:00.000Z');
      expect(prisma.expense.create).toHaveBeenCalledTimes(
        mode === SalaryExpenseHandling.AUTOMATIC ? 2 : 0,
      );
    },
  );
  it('scheduler skips existing occurrences and another worker that already advanced the cursor', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-09-30T12:00:00Z'));
    const { service, prisma } = build();
    prisma.staffSalaryProfile.findMany.mockResolvedValue([
      { staffMemberId: staff.id, staffMember: staff },
    ]);
    prisma.staffSalaryProfile.findUnique.mockResolvedValue({
      ...profile,
      staffMember: staff,
    });
    prisma.staffSalaryPayment.findUnique.mockResolvedValue(payment);
    expect((await service.runAutomaticPayments()).processed).toBe(1);
    prisma.staffSalaryProfile.findUnique.mockResolvedValue({
      ...profile,
      nextPaymentDate: new Date('2026-10-31'),
      staffMember: staff,
    });
    await service.runAutomaticPayments();
    expect(prisma.staffSalaryProfile.update).toHaveBeenCalledTimes(1);
    expect(prisma.staffSalaryPayment.create).not.toHaveBeenCalled();
  });
  it('accrues legacy due dates with a time component on the correct UTC day', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-09-30T08:00:00Z'));
    const { service, prisma } = build();
    prisma.staffSalaryProfile.findMany.mockResolvedValue([
      { staffMemberId: staff.id, staffMember: staff },
    ]);
    prisma.staffSalaryProfile.findUnique.mockResolvedValue({
      ...profile,
      nextPaymentDate: new Date('2026-09-30T18:00:00Z'),
      staffMember: staff,
    });
    expect((await service.runAutomaticPayments()).processed).toBe(1);
    expect(
      prisma.staffSalaryPayment.create.mock.calls[0][0].data.paymentDate,
    ).toEqual(new Date('2026-09-30'));
  });
  it('selects only active staff for scheduled salary', async () => {
    const { service, prisma } = build();
    await service.runAutomaticPayments();
    const sql = (
      prisma.$queryRaw.mock.calls[0][0] as TemplateStringsArray
    ).join('');
    expect(sql).toContain(`s.status = 'ACTIVE'`);
  });
  it('pauses a schedule deactivated after selection without moving it', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-31'));
    const { service, prisma } = build();
    prisma.staffSalaryProfile.findMany.mockResolvedValue([
      { staffMemberId: staff.id, staffMember: staff },
    ]);
    prisma.staffSalaryProfile.findUnique.mockResolvedValue({
      ...profile,
      staffMember: { ...staff, status: 'INACTIVE' },
    });
    expect(await service.runAutomaticPayments()).toEqual({
      processed: 0,
      skippedInactive: 1,
    });
    expect(prisma.staffSalaryPayment.create).not.toHaveBeenCalled();
    expect(prisma.expense.create).not.toHaveBeenCalled();
    expect(prisma.staffSalaryProfile.update).not.toHaveBeenCalled();
  });
  it('annual summary combines paid, unpaid and forecast once per date', async () => {
    const { service, prisma } = build();
    prisma.staffSalaryPayment.findMany.mockResolvedValue([
      { ...payment, status: 'PAID', paidAt: new Date('2026-09-01') },
      {
        ...payment,
        paymentDate: new Date('2026-09-30'),
        scheduledFor: new Date('2026-09-30'),
      },
    ]);
    const result = await service.annualSummary('owner', staff.id, {
      year: 2026,
    });
    expect(result).toMatchObject({
      currency: 'MAD',
      totalPaidThisYear: '100.00',
      remainingPayments: 4,
      remainingAmount: '400.00',
      annualTotal: '500.00',
      projected: true,
    });
  });
  it('inactive staff annual summary keeps history but forecasts nothing', async () => {
    const { service, prisma } = build();
    prisma.staffMember.findUnique.mockResolvedValue({
      ...staff,
      status: 'INACTIVE',
    });
    prisma.staffSalaryPayment.findMany.mockResolvedValue([
      { ...payment, status: 'PAID', paidAt: new Date('2026-09-01') },
      {
        ...payment,
        paymentDate: new Date('2026-09-30'),
        scheduledFor: new Date('2026-09-30'),
      },
    ]);
    expect(
      await service.annualSummary('owner', staff.id, { year: 2026 }),
    ).toMatchObject({
      totalPaidThisYear: '100.00',
      remainingPayments: 1,
      remainingAmount: '100.00',
      annualTotal: '200.00',
      projected: false,
    });
  });
  it('trend reads only actual paid timestamps, keeping pending liabilities out', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-09-29'));
    const { service, prisma } = build();
    prisma.staffSalaryPayment.findMany.mockResolvedValue([
      { amount: new Prisma.Decimal('100'), paidAt: new Date('2026-09-01') },
    ]);
    expect((await service.trend('owner', { months: 2 })).points).toEqual([
      { month: '2026-08', total: '0.00' },
      { month: '2026-09', total: '100.00' },
    ]);
    expect(
      prisma.staffSalaryPayment.findMany.mock.calls[0][0].where.status,
    ).toBe('PAID');
  });
  it('the list filter keeps due-today obligations pending throughout the day', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-09-29T12:00:00Z'));
    const { service, prisma } = build();
    prisma.staffSalaryPayment.findMany.mockResolvedValue([
      { ...payment, paymentDate: new Date('2026-09-29') },
    ]);
    expect(
      (await service.listStorePayments('owner', { status: 'PENDING' }))
        .payments[0].displayStatus,
    ).toBe('PENDING');
    expect(
      prisma.staffSalaryPayment.findMany.mock.calls[0][0].where.paymentDate.gte,
    ).toEqual(new Date('2026-09-29'));
  });
  it('returns a count for each filter tag, ignoring the selected filter', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-09-29T12:00:00Z'));
    const { service, prisma } = build();
    prisma.staffSalaryPayment.count.mockImplementation(({ where }: any) => {
      if (where.status === 'PAID') return Promise.resolve(5);
      if (where.paymentDate?.gte) return Promise.resolve(2);
      if (where.paymentDate?.lt) return Promise.resolve(3);
      return Promise.resolve(0);
    });
    const result = await service.listStorePayments('owner', {
      status: 'OVERDUE',
      timezone: 'Asia/Dubai',
    });
    expect(result.total).toBe(3);
    expect(result.counts).toEqual({ all: 10, paid: 5, pending: 2, overdue: 3 });
    for (const [args] of prisma.staffSalaryPayment.count.mock.calls)
      expect(args.where.staffMember).toEqual({ storeId: 'store-1' });
  });
  it('summary returns exact decimals and currency', async () => {
    const { service, prisma } = build();
    prisma.staffSalaryPayment.aggregate
      .mockResolvedValueOnce({ _sum: { amount: new Prisma.Decimal('100.01') } })
      .mockResolvedValueOnce({
        _sum: { amount: new Prisma.Decimal('20.02') },
        _count: 2,
      });
    expect(await service.summary('owner')).toEqual({
      currency: 'MAD',
      totalSalaryPaid: '100.01',
      pendingPaymentCount: 2,
      pendingPaymentsTotal: '20.02',
    });
  });
});

describe('advance', () => {
  it('clamps February then restores the original monthly anchor', () => {
    const feb = advance(new Date('2026-01-31'), SalaryFrequency.MONTHLY, 31);
    expect(feb.toISOString()).toBe('2026-02-28T00:00:00.000Z');
    expect(advance(feb, SalaryFrequency.MONTHLY, 31).toISOString()).toBe(
      '2026-03-31T00:00:00.000Z',
    );
  });
  it('handles leap years, daily and weekly UTC dates', () => {
    expect(
      advance(
        new Date('2028-01-31'),
        SalaryFrequency.MONTHLY,
        31,
      ).toISOString(),
    ).toBe('2028-02-29T00:00:00.000Z');
    expect(
      advance(new Date('2026-12-31'), SalaryFrequency.DAILY, 31).toISOString(),
    ).toBe('2027-01-01T00:00:00.000Z');
    expect(
      advance(new Date('2026-12-31'), SalaryFrequency.WEEKLY, 31).toISOString(),
    ).toBe('2027-01-07T00:00:00.000Z');
  });
});

describe('resumeSalarySchedule', () => {
  function tx(next: Date | null, extra: Partial<typeof profile> = {}) {
    const update = jest.fn();
    const client = {
      staffSalaryProfile: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ ...profile, ...extra, nextPaymentDate: next }),
        update,
      },
    } as unknown as Prisma.TransactionClient;
    return { client, update };
  }

  it('skips occurrences that fell due while inactive', async () => {
    const { client, update } = tx(new Date('2026-09-30'));
    await resumeSalarySchedule(client, staff.id, new Date('2026-12-10T12:00Z'));
    expect(update).toHaveBeenCalledWith({
      where: { id: profile.id },
      data: { nextPaymentDate: new Date('2026-12-31') },
    });
  });

  it('keeps a due-today occurrence in the profile timezone', async () => {
    // 21:00 UTC on Dec 9 is already Dec 10 in Dubai (UTC+4).
    const { client, update } = tx(new Date('2026-12-01'), {
      timezone: 'Asia/Dubai',
      frequency: SalaryFrequency.DAILY,
    });
    await resumeSalarySchedule(client, staff.id, new Date('2026-12-09T21:00Z'));
    expect(update).toHaveBeenCalledWith({
      where: { id: profile.id },
      data: { nextPaymentDate: new Date('2026-12-10') },
    });
  });

  it('leaves a future or missing schedule unchanged', async () => {
    const future = tx(new Date('2027-01-31'));
    await resumeSalarySchedule(future.client, staff.id, new Date('2026-12-10'));
    expect(future.update).not.toHaveBeenCalled();
    const none = tx(null);
    await resumeSalarySchedule(none.client, staff.id, new Date('2026-12-10'));
    expect(none.update).not.toHaveBeenCalled();
  });
});
