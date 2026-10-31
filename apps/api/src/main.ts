import './instrument';
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from './app.module';
import { configureApp, fastifyAdapter } from './app';
import { ENV, Env } from './config/env';

async function bootstrap(): Promise<void> {
  const app = await configureApp(await NestFactory.create<NestFastifyApplication>(AppModule, fastifyAdapter()));
  const env = app.get<Env>(ENV);
  await app.listen(env.PORT, '0.0.0.0');
}

void bootstrap();
