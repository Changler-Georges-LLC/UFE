import './instrument';
import 'reflect-metadata';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { NestFactory } from '@nestjs/core';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { FastifyInstance } from 'fastify';
import { AppModule } from './app.module';
import { configureApp, fastifyAdapter } from './app';

let app: Promise<FastifyInstance> | undefined;

async function boot(): Promise<FastifyInstance> {
  const nest = await configureApp(await NestFactory.create<NestFastifyApplication>(AppModule, fastifyAdapter()));
  await nest.init();
  const fastify = nest.getHttpAdapter().getInstance();
  await fastify.ready();
  return fastify;
}

/**
 * The API as one Vercel Function. The app boots once per instance and serves every request that
 * instance receives; a boot that failed is retried on the next request instead of being cached.
 */
export async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  app ??= boot().catch((err: unknown) => {
    app = undefined;
    throw err;
  });
  const fastify = await app;
  fastify.server.emit('request', req, res);
}
