import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { HostPolicyError, resolveListenHost } from './common/host-policy';
import { SwitchManagerModule } from './switch-manager/switch-manager.module';
import { DeviceAccessModule } from './device-access/device-access.module';
import cookieParser from 'cookie-parser';
import { existsSync } from 'node:fs';

export async function startBackend(): Promise<NestExpressApplication> {
  const port = Number(process.env.HYPERFAMILY_PORT ?? 4317);

  // Loopback by default. A LAN address needs HYPERFAMILY_ALLOW_LAN=1 as well, and
  // a wildcard is never accepted: see common/host-policy.ts for the reasoning.
  let host: string;
  try {
    host = resolveListenHost(process.env).host;
  } catch (error) {
    if (error instanceof HostPolicyError) {
      throw new Error(error.message);
    }
    throw error;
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

  // The terminal websocket shares the HTTP server and validates the session cookie
  // and Origin during the upgrade, before any terminal state is reachable.
  app.get(SwitchManagerModule).attach(app);
  app.get(DeviceAccessModule).attach(app);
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
