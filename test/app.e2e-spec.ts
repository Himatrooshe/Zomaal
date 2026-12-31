import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';
import { NotificationEvaluatorService } from './../src/notifications/notification-evaluator.service';
import { NotificationsSchedulerController } from './../src/notifications/notifications-scheduler.controller';
import { ShopOrdersService } from './../src/zomaal-shop/shop-orders.service';

describe('AppController (e2e)', () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.listen(0, '127.0.0.1');
    // Startup waits up to 5 s for an optional Redis.
  }, 30_000);

  // Health check for CI / Cloud Run. Bare '/' returns 404 so the admin
  // portal is not advertised (operators open /login deliberately).
  it('/health (GET)', () => {
    return request(app.getHttpServer())
      .get('/health')
      .expect(200)
      .expect('Hello Zomaal!');
  });

  it('/ (GET) does not advertise admin login', () => {
    return request(app.getHttpServer()).get('/').expect(404);
  });

  it('the notifications job repairs Shop deliveries before its alerts', async () => {
    const steps: string[] = [];
    const repair = jest
      .spyOn(app.get(ShopOrdersService), 'repairPackagingCredits')
      .mockImplementation(() => {
        steps.push('repair');
        return Promise.reject(new Error('Synthetic repair failure'));
      });
    const summary = { stores: 0, failedStores: 0, raised: 0, resolved: 0 };
    jest
      .spyOn(app.get(NotificationEvaluatorService), 'runAll')
      .mockImplementation(() => {
        steps.push('alerts');
        return Promise.resolve(summary);
      });
    // A failed repair must not stop the alerts.
    await expect(
      app.get(NotificationsSchedulerController).run(),
    ).resolves.toEqual(summary);
    expect(repair).toHaveBeenCalledTimes(1);
    expect(steps).toEqual(['repair', 'alerts']);
  });

  afterEach(async () => {
    await app.close();
  });
});
