import { Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  constructor() {
    const statementTimeoutMs = milliseconds(
      process.env.DATABASE_STATEMENT_TIMEOUT_MS,
      30_000,
    );
    const pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      connectionTimeoutMillis: milliseconds(
        process.env.DATABASE_CONNECTION_TIMEOUT_MS,
        10_000,
      ),
      // PostgreSQL stops the statement itself. The longer client limit is for
      // a server that no longer answers at all. Migrations and backups open
      // their own connections and have no such limit.
      statement_timeout: statementTimeoutMs,
      query_timeout: statementTimeoutMs + 5_000,
      keepAlive: true,
      // Compiling the dashboard queries took longer than it saved. Only for
      // the connections of the app, not for the database server.
      options: '-c jit=off',
    });
    // An idle connection that breaks is replaced by the pool. Without a
    // listener of ours, one breaking during shutdown would crash the process.
    pool.on('error', () => undefined);
    const adapter = new PrismaPg(pool, { disposeExternalPool: true });
    super({ adapter });
  }

  async onModuleInit() {
    await this.$connect();
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}

function milliseconds(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}
