import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { Logger, ValidationPipe } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, StaffStatus } from '@prisma/client';
import request from 'supertest';
import { AuthModule } from '../src/auth/auth.module';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../src/common/validation-pipe.options';
import { PrismaModule } from '../src/prisma/prisma.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { REDIS_CLIENT } from '../src/redis/redis.constants';
import { RedisModule } from '../src/redis/redis.module';
import { StaffService } from '../src/staff/staff.service';
import { StoreAccessService } from '../src/access/store-access.service';

// Explicit opt-in to a disposable local database; never use DATABASE_URL.
const url = process.env.AUTH_TEST_DATABASE_URL;
const postgres = url ? describe : describe.skip;
const CODE = '000000';
const DEACTIVATED = 'This staff account has been deactivated';

type Tokens = { accessToken: string; refreshToken: string };

postgres('Sign-in and sessions through HTTP and PostgreSQL', () => {
  let db: PrismaClient;
  let app: NestExpressApplication;
  let server: Server;
  let staffService: StaffService;
  let ownerId: string;
  let storeId: string;
  const users: string[] = [];
  const phones: string[] = [];
  const otp = {
    sendOtp: jest.fn().mockResolvedValue(undefined),
    verifyOtp: jest.fn((_phone: string, code: string) =>
      Promise.resolve(code === CODE),
    ),
  };

  const newPhone = () => {
    const phone = `+21261${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`;
    phones.push(phone);
    return phone;
  };
  const post = (path: string, body: object, token?: string) => {
    const call = request(server).post(path);
    return (token ? call.set('authorization', `Bearer ${token}`) : call).send(
      body,
    );
  };

  beforeAll(async () => {
    const parsed = new URL(url!);
    if (
      !['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname) ||
      !/(?:test|_ci$)/.test(parsed.pathname)
    ) {
      throw new Error(
        'AUTH_TEST_DATABASE_URL must identify a dedicated local test database',
      );
    }
    db = new PrismaClient({
      adapter: new PrismaPg({ connectionString: url! }),
    });
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_SECRET: randomUUID() + randomUUID(),
              OTP_SEND_MAX_PER_IP_PER_HOUR: '5',
              OTP_SEND_MAX_PER_HOUR: '8',
            }),
          ],
        }),
        PrismaModule,
        RedisModule,
        AuthModule,
      ],
    })
      .overrideProvider(PrismaService)
      .useValue(db)
      // Counters then live in PostgreSQL, the service's own fallback.
      .overrideProvider(REDIS_CLIENT)
      .useValue({ isReady: false })
      .overrideProvider('OtpProvider')
      .useValue(otp)
      .compile();
    app = module.createNestApplication<NestExpressApplication>();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    app.set('trust proxy', 1);
    await app.listen(0, '127.0.0.1');
    server = app.getHttpServer();

    ownerId = (await db.user.create({ data: { phone: newPhone() } })).id;
    users.push(ownerId);
    storeId = (
      await db.store.create({
        data: {
          userId: ownerId,
          ownerName: 'QA',
          businessName: 'QA',
          address: 'QA',
          city: 'QA',
          country: 'Morocco',
        },
      })
    ).id;
    const prisma = db as unknown as PrismaService;
    staffService = new StaffService(
      prisma,
      new StoreAccessService(prisma),
      new ConfigService({ OTP_ALLOWED_COUNTRIES: 'MA' }),
    );
  }, 30000);

  beforeEach(async () => {
    otp.sendOtp.mockClear();
    await db.rateLimitBucket.deleteMany({
      where: { key: { startsWith: 'auth:' } },
    });
  });

  afterAll(async () => {
    if (app) await app.close();
    if (db) {
      await db.user.deleteMany({
        where: { OR: [{ id: { in: users } }, { phone: { in: phones } }] },
      });
      await db.$disconnect();
    }
  });

  describe('deactivated staff', () => {
    async function signedInStaff() {
      const phone = newPhone();
      const user = await db.user.create({
        data: {
          phone,
          staffMembership: { create: { storeId, name: 'QA staff' } },
        },
        include: { staffMembership: true },
      });
      const response = await post('/auth/verify-otp', {
        phone,
        otp: CODE,
      }).expect(200);
      return {
        phone,
        userId: user.id,
        staffId: user.staffMembership!.id,
        tokens: response.body as Tokens,
      };
    }

    it('cannot sign in with a code', async () => {
      const staff = await signedInStaff();
      await db.staffMember.update({
        where: { id: staff.staffId },
        data: { status: StaffStatus.INACTIVE },
      });

      const response = await post('/auth/verify-otp', {
        phone: staff.phone,
        otp: CODE,
      }).expect(401);

      expect(response.body).toMatchObject({ message: DEACTIVATED });
    });

    it('cannot renew a session that was still open', async () => {
      const staff = await signedInStaff();
      // Written directly, so the refresh token itself is still valid.
      await db.staffMember.update({
        where: { id: staff.staffId },
        data: { status: StaffStatus.INACTIVE },
      });

      const response = await post('/auth/refresh', {
        refreshToken: staff.tokens.refreshToken,
      }).expect(401);

      expect(response.body).toMatchObject({ message: DEACTIVATED });
    });

    it.each(['setStatus', 'update'] as const)(
      'loses the refresh token when deactivated through %s, and can return',
      async (method) => {
        const staff = await signedInStaff();
        const change = (status: StaffStatus) =>
          method === 'setStatus'
            ? staffService.setStatus(ownerId, staff.staffId, status)
            : staffService.update(ownerId, staff.staffId, { status });

        await change(StaffStatus.INACTIVE);
        expect(
          (await db.user.findUniqueOrThrow({ where: { id: staff.userId } }))
            .hashedRefreshToken,
        ).toBeNull();
        await post('/auth/refresh', {
          refreshToken: staff.tokens.refreshToken,
        }).expect(401);

        await change(StaffStatus.ACTIVE);
        const back = await post('/auth/verify-otp', {
          phone: staff.phone,
          otp: CODE,
        }).expect(200);
        await post('/auth/refresh', {
          refreshToken: (back.body as Tokens).refreshToken,
        }).expect(200);
      },
    );
  });

  describe('sending codes', () => {
    /** The proxy in front of the API puts the client address last. */
    const from = (address: string, path: string, body: object, token = '') =>
      request(server)
        .post(path)
        .set('x-forwarded-for', address)
        .set('authorization', `Bearer ${token}`)
        .send(body);

    it('allows three codes per phone across channels and routes', async () => {
      const phone = newPhone();
      await db.user.create({ data: { phone } });
      const body = { phone, channel: 'sms' };

      await from('198.51.100.1', '/auth/send-otp', body).expect(200);
      await from('198.51.100.1', '/auth/send-otp', {
        phone,
        channel: 'whatsapp',
      }).expect(200);
      await from('198.51.100.1', '/auth/forgot-password/request', body).expect(
        200,
      );
      await from('198.51.100.1', '/auth/send-otp', body).expect(429);
      await from('198.51.100.1', '/auth/forgot-password/request', body).expect(
        429,
      );
      expect(otp.sendOtp).toHaveBeenCalledTimes(3);
    });

    it('limits one client across numbers and routes, even with forged addresses', async () => {
      const signedIn = await post('/auth/verify-otp', {
        phone: newPhone(),
        otp: CODE,
      }).expect(200);
      const { accessToken } = signedIn.body as Tokens;
      const routes = [
        '/auth/send-otp',
        '/auth/forgot-password/request',
        '/auth/change-phone/request',
      ];

      for (let i = 0; i < 5; i++) {
        await from(
          `203.0.113.${i}, 198.51.100.2`,
          routes[i % 3],
          { phone: newPhone() },
          accessToken,
        ).expect(200);
      }
      otp.sendOtp.mockClear();
      for (const route of routes) {
        await from(
          '203.0.113.99, 198.51.100.2',
          route,
          { phone: newPhone() },
          accessToken,
        ).expect(429);
      }
      expect(otp.sendOtp).not.toHaveBeenCalled();

      await from('198.51.100.3', '/auth/send-otp', {
        phone: newPhone(),
      }).expect(200);
    });

    it('stops at the hourly total and logs an error', async () => {
      const log = jest.spyOn(Logger.prototype, 'error').mockImplementation();
      for (let i = 0; i < 8; i++) {
        await from(`198.51.100.${10 + i}`, '/auth/send-otp', {
          phone: newPhone(),
        }).expect(200);
      }
      expect(log).not.toHaveBeenCalled();

      await from('198.51.100.30', '/auth/send-otp', {
        phone: newPhone(),
      }).expect(429);

      expect(otp.sendOtp).toHaveBeenCalledTimes(8);
      expect(log).toHaveBeenCalledWith(
        expect.stringContaining('OTP_SEND_MAX_PER_HOUR (8) reached'),
      );
      log.mockRestore();
    });

    it('does not count resets for unknown numbers towards the hourly total', async () => {
      for (let i = 0; i < 10; i++) {
        await from(`198.51.100.${40 + i}`, '/auth/forgot-password/request', {
          phone: newPhone(),
        }).expect(200);
      }
      expect(otp.sendOtp).not.toHaveBeenCalled();

      for (let i = 0; i < 8; i++) {
        await from(`198.51.100.${60 + i}`, '/auth/send-otp', {
          phone: newPhone(),
        }).expect(200);
      }
      expect(otp.sendOtp).toHaveBeenCalledTimes(8);
    });

    it('answers resets the same for known and unknown numbers once the total is reached', async () => {
      const log = jest.spyOn(Logger.prototype, 'error').mockImplementation();
      const known = newPhone();
      await db.user.create({ data: { phone: known } });
      const signedIn = await post('/auth/verify-otp', {
        phone: newPhone(),
        otp: CODE,
      }).expect(200);
      for (let i = 0; i < 8; i++) {
        await from(`198.51.100.${70 + i}`, '/auth/send-otp', {
          phone: newPhone(),
        }).expect(200);
      }
      otp.sendOtp.mockClear();

      const reset = (address: string, phone: string) =>
        from(address, '/auth/forgot-password/request', { phone });
      const unknownReply = await reset('198.51.100.80', newPhone());
      expect(log).not.toHaveBeenCalled();
      const knownReply = await reset('198.51.100.81', known);

      expect(knownReply.status).toBe(200);
      expect(unknownReply.status).toBe(200);
      expect(knownReply.body).toEqual(unknownReply.body);
      expect(log).toHaveBeenCalledWith(
        expect.stringContaining('OTP_SEND_MAX_PER_HOUR (8) reached'),
      );

      await from('198.51.100.82', '/auth/send-otp', {
        phone: newPhone(),
      }).expect(429);
      await from(
        '198.51.100.83',
        '/auth/change-phone/request',
        { phone: newPhone() },
        (signedIn.body as Tokens).accessToken,
      ).expect(429);
      expect(otp.sendOtp).not.toHaveBeenCalled();
      log.mockRestore();
    });
  });
});
