import { watch } from 'fs';
import { join } from 'path';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SwaggerModule } from '@nestjs/swagger';
import type { NextFunction, Request, Response } from 'express';
// `import hbs = require('hbs')`, not `import * as hbs` or a named import —
// hbs's registerPartials/registerHelper are prototype methods that read
// internal state off `this`. `import * as hbs` drops them entirely
// (TypeScript's CommonJS interop only copies the module's own enumerable
// keys), and destructuring them into named imports calls them detached
// from their instance, which throws inside registerPartials. This form
// keeps them bound to the hbs singleton.
// eslint-disable-next-line @typescript-eslint/no-require-imports
import hbs = require('hbs');
import { AppModule } from './app.module';
import { parseTrustProxy } from './common/trust-proxy.util';
import { acceptLargeWebhooks } from './common/webhook-body';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from './common/validation-pipe.options';
import { createOpenApiConfig } from './openapi.config';

type ExpressInstance = {
  disable: (setting: string) => void;
};

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
  });
  acceptLargeWebhooks(app);
  // Cloud Run sends SIGTERM before stopping an instance; run the shutdown
  // hooks (e.g. closing Redis) instead of leaving sockets to be cut.
  app.enableShutdownHooks();
  const configService = app.get(ConfigService);

  // Off unless TRUST_PROXY is set. Behind a reverse proxy this makes req.ip
  // the real client address instead of the proxy's.
  app.set(
    'trust proxy',
    parseTrustProxy(configService.get<string>('TRUST_PROXY')),
  );

  // Zomaal Shop admin panel: plain server-rendered Handlebars views
  // (src/super-admin/views/**, GET routes in super-admin.views.controller.ts)
  // plus one vanilla-JS static asset — no separate frontend project, no
  // build step, same process/port as the API.
  app.useStaticAssets(join(__dirname, '..', 'public'));
  app.setBaseViewsDir(join(__dirname, '..', 'views'));
  app.setViewEngine('hbs');
  const partialsDir = join(__dirname, '..', 'views', 'partials');
  hbs.registerPartials(partialsDir);
  hbs.registerHelper('eq', (a: unknown, b: unknown) => a === b);
  // Page templates are re-read per request, but partials (sidebar, topbar,
  // dialogs) are loaded once — so in development, re-register them whenever
  // a partial file changes, instead of silently serving a stale sidebar
  // until the next restart. Production keeps the load-once behaviour.
  if (configService.get<string>('NODE_ENV') !== 'production') {
    watch(partialsDir, () => hbs.registerPartials(partialsDir));
  }

  const expressInstance = app.getHttpAdapter().getInstance() as ExpressInstance;
  expressInstance.disable('x-powered-by');
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Permissions-Policy',
      'geolocation=(), microphone=(), camera=()',
    );
    next();
  });

  // Fully open CORS for the mobile/web clients (e.g. Vercel). Prefer an
  // explicit CORS_ORIGINS list in production later if you need to lock it down.
  // `*` or an empty value both mean allow any origin.
  const corsOrigins = configService
    .get<string>('CORS_ORIGINS', '*')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  const allowAllCorsOrigins =
    corsOrigins.length === 0 || corsOrigins.includes('*');

  app.enableCors({
    origin: allowAllCorsOrigins ? true : corsOrigins,
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Accept',
      'Authorization',
      'Content-Type',
      'Origin',
      'X-Requested-With',
    ],
  });

  app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));

  // On by default (including production). Set SWAGGER_ENABLED=false to disable.
  const swaggerEnabled =
    configService.get<string>('SWAGGER_ENABLED') !== 'false';

  if (swaggerEnabled) {
    const config = createOpenApiConfig();
    const document = SwaggerModule.createDocument(app, config, {
      deepScanRoutes: true,
      autoTagControllers: false,
      operationIdFactory: (controllerKey, methodKey) =>
        `${controllerKey.replace(/Controller$/, '')}_${methodKey}`,
    });
    SwaggerModule.setup('docs', app, document, {
      jsonDocumentUrl: 'docs/openapi.json',
      yamlDocumentUrl: 'docs/openapi.yaml',
      customSiteTitle: 'Zomaal API Documentation',
      swaggerOptions: {
        persistAuthorization: true,
        displayOperationId: true,
        displayRequestDuration: true,
        filter: true,
        tryItOutEnabled: true,
        docExpansion: 'list',
        defaultModelExpandDepth: 3,
        defaultModelsExpandDepth: 2,
      },
    });
  }

  const port = configService.get<number>('PORT', 3000);
  await app.listen(port, '0.0.0.0');
}
bootstrap().catch((err) => {
  console.error(err);
  process.exit(1);
});
