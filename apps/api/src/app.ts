import fastifyCookie from '@fastify/cookie';
import { INestApplication } from '@nestjs/common';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';

/** Settings shared by the server and the tests, so tests exercise the real HTTP surface. */
export function fastifyAdapter(): FastifyAdapter {
  return new FastifyAdapter({ trustProxy: true });
}

export async function configureApp(app: INestApplication): Promise<NestFastifyApplication> {
  const fastifyApp = app as NestFastifyApplication;
  await fastifyApp.register(fastifyCookie);
  fastifyApp.setGlobalPrefix('v1');
  fastifyApp.enableShutdownHooks();
  return fastifyApp;
}
