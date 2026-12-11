import v8 from 'node:v8';

if (!process.execArgv.includes('--liftoff-only')) {
  try {
    v8.setFlagsFromString(
      '--wasm-tiering-budget=2000000000 --flush-liftoff-code',
    );
  } catch {
    // Ignore unsupported V8 flags on non-standard runtimes.
  }
}

import { Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { ConfiguredIoAdapter } from './common/configured-io.adapter';
import { createCorsOptions } from './common/cors.util';

async function bootstrap() {
  const logger = new Logger('Bootstrap');
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  const config = app.get(ConfigService);

  app.set('trust proxy', 1);

  const corsOrigins = config.get<string[]>('cors.origins') ?? [
    'http://localhost:3001',
    'http://localhost:3000',
  ];
  const allowVercelPreviews =
    config.get<boolean>('cors.allowVercelPreviews') ?? false;
  app.enableCors(createCorsOptions(corsOrigins, allowVercelPreviews));

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );

  app.useWebSocketAdapter(new ConfiguredIoAdapter(app, config));

  app.use((req: any, _res: any, next: () => void) => {
    if (!req.url.startsWith('/api/v1') && !req.url.startsWith('/socket.io')) {
      req.url = '/api/v1' + req.url;
    }
    next();
  });

  app.enableShutdownHooks();
  app.setGlobalPrefix('api/v1');

  const port = config.get<number>('port') ?? 3002;
  await app.listen(port, '0.0.0.0');

  logger.log(
    `🎙️ WhatsApp Voice Backend running on: http://0.0.0.0:${port}/api/v1`,
  );
  logger.log(`📞 Calling WS namespace: ws://0.0.0.0:${port}/calling`);
  logger.log(`💓 Health check at: GET http://0.0.0.0:${port}/health`);
}

void bootstrap();
