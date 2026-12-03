import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import cookieParser from 'cookie-parser';
import { existsSync } from 'node:fs';

export async function startBackend(): Promise<NestExpressApplication> {
  const host = process.env.HYPERFAMILY_HOST ?? '127.0.0.1';
  const port = Number(process.env.HYPERFAMILY_PORT ?? 4317);

  // The backend remains loopback-only; this test shell does not enable LAN access.
  if (host !== '127.0.0.1' && host !== '::1' && host !== 'localhost') {
    throw new Error('Backend is restricted to loopback until LAN security gates are complete.');
  }
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('HYPERFAMILY_PORT must be an integer between 1024 and 65535.');
  }

  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error', 'warn', 'log'] });
  app.use(cookieParser());

  const webRoot = process.env.HYPERFAMILY_WEB_ROOT;
  if (webRoot && existsSync(webRoot)) {
    app.useStaticAssets(webRoot);
  }

  app.enableShutdownHooks();
  await app.listen(port, host);
  return app;
}

if (require.main === module) {
  void startBackend()
    .then((app) => {
      if (process.env.HYPERFAMILY_SERVICE_MODE === '1') {
        process.stdin.resume();
        process.stdin.once('end', () => {
          void app.close();
        });
      }
    })
    .catch((error: unknown) => {
      console.error('HyperFamily backend failed to start:', error);
      process.exitCode = 1;
    });
}
