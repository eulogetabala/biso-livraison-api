import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test, TestingModule } from '@nestjs/testing';
import { randomInt } from 'crypto';
import { join } from 'path';
import { AppModule } from '../../src/app.module';

/** Bootstrap une instance NestJS identique à la prod pour les tests e2e. */
export async function createE2eApp(): Promise<INestApplication> {
  const moduleFixture: TestingModule = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();

  const app = moduleFixture.createNestApplication<NestExpressApplication>();
  app.useStaticAssets(join(process.cwd(), 'public'));
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
    }),
  );
  await app.init();
  return app;
}

/**
 * Mobile congolais valide et unique : +242 06 + 7 chiffres (9 chiffres
 * nationaux). Les 3 derniers chiffres reprennent `suffix` pour la lisibilité.
 */
export function uniquePhone(suffix = '001'): string {
  const head = String(randomInt(0, 10_000)).padStart(4, '0');
  const tail = suffix.replace(/\D/g, '').padStart(3, '0').slice(-3);
  return `+24206${head}${tail}`;
}
