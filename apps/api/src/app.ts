import { INestApplication } from '@nestjs/common';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';

/** Settings shared by the server and the tests, so tests exercise the real HTTP surface. */
export function fastifyAdapter(): FastifyAdapter {
  return new FastifyAdapter({ trustProxy: true });
}

export function configureApp(app: INestApplication): NestFastifyApplication {
  const fastifyApp = app as NestFastifyApplication;
  fastifyApp.setGlobalPrefix('v1');
  fastifyApp.enableShutdownHooks();
  return fastifyApp;
}
