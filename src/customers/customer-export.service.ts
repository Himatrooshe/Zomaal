import { Injectable } from '@nestjs/common';
import { BlacklistSettings, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CustomerRiskService } from './customer-risk.service';
import {
  closestRiskProximity,
  computeRiskDistances,
} from './customer-risk.util';
import { customerListWhere } from './customers.service';

/** Rows per database page; memory stays flat however large the store is. */
export const CUSTOMER_EXPORT_BATCH = 500;

const CUSTOMER_SELECT = {
  id: true,
  phone: true,
  name: true,
  address: true,
  city: true,
  totalOrders: true,
  returnsCount: true,
  cancellationsCount: true,
  refusalsCount: true,
  noAnswerCount: true,
  isBlacklisted: true,
  blacklistedAt: true,
  blacklistReason: true,
  createdAt: true,
} satisfies Prisma.CustomerSelect;

type ExportCustomer = Prisma.CustomerGetPayload<{
  select: typeof CUSTOMER_SELECT;
}>;

export const CUSTOMER_EXPORT_HEADERS = [
  'Phone',
  'Name',
  'Address',
  'City',
  'Total orders',
  'Returns',
  'Cancellations',
  'Refusals',
  'No answer',
  'Total risk actions',
  'High risk',
  'Blacklisted',
  'Blacklisted at (UTC)',
  'Blacklist reason',
  'Customer since (UTC)',
];

/**
 * Customers list CSV. Same store scope and search as GET /customers, read
 * with keyset pagination and yielded line by line so the response streams.
 */
@Injectable()
export class CustomerExportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly risk: CustomerRiskService,
  ) {}

  async *csvLines(
    storeId: string,
    search: string | undefined,
  ): AsyncGenerator<string> {
    const settings = await this.risk.getSettings(storeId);
    const where = customerListWhere(storeId, search);
    // UTF-8 BOM so Excel shows Arabic/French names correctly.
    yield '\uFEFF' + csvRow(CUSTOMER_EXPORT_HEADERS);
    let cursor: string | undefined;
    for (;;) {
      const batch = await this.prisma.customer.findMany({
        where,
        select: CUSTOMER_SELECT,
        // id is unique, so the keyset is stable while rows are updated.
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: CUSTOMER_EXPORT_BATCH,
        ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      });
      if (batch.length === 0) return;
      yield batch.map((c) => csvRow(toCells(c, settings))).join('');
      if (batch.length < CUSTOMER_EXPORT_BATCH) return;
      cursor = batch[batch.length - 1].id;
    }
  }
}

function toCells(c: ExportCustomer, settings: BlacklistSettings): string[] {
  const highRisk =
    !c.isBlacklisted &&
    closestRiskProximity(computeRiskDistances(c, settings)) !== null;
  return [
    c.phone,
    c.name ?? '',
    c.address ?? '',
    c.city ?? '',
    String(c.totalOrders),
    String(c.returnsCount),
    String(c.cancellationsCount),
    String(c.refusalsCount),
    String(c.noAnswerCount),
    String(
      c.returnsCount + c.cancellationsCount + c.refusalsCount + c.noAnswerCount,
    ),
    highRisk ? 'Yes' : 'No',
    c.isBlacklisted ? 'Yes' : 'No',
    c.isBlacklisted && c.blacklistedAt ? c.blacklistedAt.toISOString() : '',
    c.isBlacklisted ? (c.blacklistReason ?? '') : '',
    c.createdAt.toISOString(),
  ];
}

export function csvRow(cells: string[]): string {
  return cells.map(csvCell).join(',') + '\r\n';
}

/**
 * RFC 4180 quoting plus spreadsheet formula neutralization (OWASP CSV
 * injection): a cell starting with = + - @ tab or CR gets a leading
 * apostrophe, except plain phone numbers like +212600000000.
 */
export function csvCell(value: string): string {
  let cell = value;
  if (/^[=+\-@\t\r]/.test(cell) && !/^\+\d{6,15}$/.test(cell))
    cell = `'${cell}`;
  return /[",\r\n]/.test(cell) || cell !== cell.trim()
    ? `"${cell.replace(/"/g, '""')}"`
    : cell;
}
