import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import cookieParser from 'cookie-parser';

async function bootstrap(): Promise<void> {
  const host = process.env.HYPERFAMILY_HOST ?? '127.0.0.1';
  const port = Number(process.env.HYPERFAMILY_PORT ?? 4317);

  // The first backend slice is intentionally loopback-only. LAN access is
  // blocked until authentication, CSRF/origin checks, TLS and firewall policy
  // are implemented and covered by integration tests.
  if (host !== '127.0.0.1' && host !== '::1' && host !== 'localhost') {
    throw new Error('Backend is restricted to loopback until LAN security gates are complete.');
  }
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('HYPERFAMILY_PORT must be an integer between 1024 and 65535.');
  }

  const app = await NestFactory.create(AppModule, { logger: ['error', 'warn', 'log'] });
  app.use(cookieParser());
  app.enableShutdownHooks();
  await app.listen(port, host);
}

void bootstrap();
