import fastifyCookie from '@fastify/cookie';
import { INestApplication } from '@nestjs/common';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { DOCUMENT_TYPES, MAX_DOCUMENT_BYTES } from './documents/document-types';

/** Settings shared by the server and the tests, so tests exercise the real HTTP surface. */
export function fastifyAdapter(): FastifyAdapter {
  return new FastifyAdapter({ trustProxy: true });
}

export async function configureApp(app: INestApplication): Promise<NestFastifyApplication> {
  const fastifyApp = app as NestFastifyApplication;
  await fastifyApp.register(fastifyCookie);
  const fastify = fastifyApp.getHttpAdapter().getInstance();
  // A receipt is uploaded as the file itself, its type in Content-Type. The limit is checked again,
  // with a typed error, where the document is stored; this one only stops absurd bodies early.
  fastify.addContentTypeParser([...DOCUMENT_TYPES], { parseAs: 'buffer', bodyLimit: MAX_DOCUMENT_BYTES }, (_req, body, done) =>
    done(null, body),
  );
  fastifyApp.setGlobalPrefix('v1');
  fastifyApp.enableShutdownHooks();
  return fastifyApp;
}
