import {
  BadRequestException,
  type ExecutionContext,
  type INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import {
  ShopifyDataPageQueryDto,
  ShopifyOrderIdParamDto,
  ShopifyOrderDetailsQueryDto,
} from './dto/shopify-data-query.dto';
import { ShopifyDataController } from './shopify-data.controller';
import { ShopifyDataService } from './shopify-data.service';

describe('ShopifyDataController OpenAPI contract', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [ShopifyDataController],
      providers: [
        {
          provide: ShopifyDataService,
          useValue: {
            getOverview: jest.fn(),
            listProducts: jest.fn().mockResolvedValue({
              data: [],
              pageInfo: {
                hasNextPage: false,
                hasPreviousPage: false,
                startCursor: null,
                endCursor: null,
              },
            }),
            listOrders: jest.fn(),
            getOrderDetails: jest.fn(),
            listCustomers: jest.fn(),
          },
        },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          const incomingRequest = context
            .switchToHttp()
            .getRequest<{ user?: { userId: string; phone: string } }>();
          incomingRequest.user = {
            userId: 'user-1',
            phone: '+212600000001',
          };
          return true;
        },
      })
      .compile();

    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    await app.close();
  });

  it.each([
    '/shopify/store',
    '/shopify/products',
    '/shopify/orders',
    '/shopify/orders/{orderId}',
    '/shopify/customers',
  ])(
    'documents bearer security and complete upstream failures for %s',
    (path) => {
      const document = createDocument(app);
      const operation = document.paths[path]?.get;

      expect(operation).toBeDefined();
      expect(operation?.security).toEqual([{ bearer: [] }]);
      for (const status of ['200', '401', '403', '404', '409', '502', '503']) {
        expect(operation?.responses).toHaveProperty(status);
      }
      expect(operation?.responses['200']).toMatchObject({
        headers: {
          'Cache-Control': {
            schema: {
              example: 'private, no-store',
            },
          },
        },
      });
    },
  );

  it.each(['/shopify/products', '/shopify/orders', '/shopify/customers'])(
    'documents validated cursor pagination for %s',
    (path) => {
      const operation = createDocument(app).paths[path]?.get;

      expect(operation?.responses).toHaveProperty('400');
      const first = operation?.parameters?.find(
        (parameter) => 'name' in parameter && parameter.name === 'first',
      );
      const after = operation?.parameters?.find(
        (parameter) => 'name' in parameter && parameter.name === 'after',
      );
      const query = operation?.parameters?.find(
        (parameter) => 'name' in parameter && parameter.name === 'query',
      );

      expect(first).toMatchObject({
        name: 'first',
        required: false,
        schema: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          default: 20,
        },
      });
      expect(after).toMatchObject({
        name: 'after',
        required: false,
        schema: {
          maxLength: 2048,
        },
      });
      expect(query).toMatchObject({
        name: 'query',
        required: false,
        schema: {
          maxLength: 500,
        },
      });
    },
  );

  it('accepts empty optional cursor and search parameters as omitted', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    });

    const result = (await pipe.transform(
      { after: '', query: '' },
      { type: 'query', metatype: ShopifyDataPageQueryDto },
    )) as ShopifyDataPageQueryDto;

    expect(result).toMatchObject({ first: 20 });
    expect(result.after).toBeUndefined();
    expect(result.query).toBeUndefined();
  });

  it('documents and validates the order-detail parameters', async () => {
    const operation =
      createDocument(app).paths['/shopify/orders/{orderId}']?.get;
    const orderId = operation?.parameters?.find(
      (parameter) => 'name' in parameter && parameter.name === 'orderId',
    );

    expect(operation?.responses).toHaveProperty('400');
    expect(orderId).toMatchObject({
      name: 'orderId',
      required: true,
      schema: {
        type: 'string',
        pattern: '^[1-9]\\d{0,19}$',
      },
    });

    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    });
    const query = (await pipe.transform(
      { lineItemsAfter: '' },
      { type: 'query', metatype: ShopifyOrderDetailsQueryDto },
    )) as ShopifyOrderDetailsQueryDto;

    expect(query).toMatchObject({
      lineItemsFirst: 50,
      fulfillmentsFirst: 20,
    });
    expect(query.lineItemsAfter).toBeUndefined();
  });

  it.each([
    ['6632134869234', '6632134869234'],
    [' gid://shopify/Order/6632134869234 ', '6632134869234'],
  ])(
    'normalizes a Shopify order identifier from %s',
    async (value, expected) => {
      const pipe = new ValidationPipe({ transform: true });

      const params = (await pipe.transform(
        { orderId: value },
        { type: 'param', metatype: ShopifyOrderIdParamDto },
      )) as ShopifyOrderIdParamDto;

      expect(params.orderId).toBe(expected);
    },
  );

  it('rejects a Shopify product GID as an order identifier', async () => {
    const pipe = new ValidationPipe({ transform: true });

    await expect(
      pipe.transform(
        { orderId: 'gid://shopify/Product/6632134869234' },
        { type: 'param', metatype: ShopifyOrderIdParamDto },
      ),
    ).rejects.toThrow(BadRequestException);
  });
});

function createDocument(app: INestApplication) {
  const config = new DocumentBuilder().setTitle('Test').addBearerAuth().build();
  return SwaggerModule.createDocument(app, config);
}
