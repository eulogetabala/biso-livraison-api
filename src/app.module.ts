import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { GraphQLModule } from '@nestjs/graphql';
import { ApolloDriver, ApolloDriverConfig } from '@nestjs/apollo';
import { ThrottlerModule } from '@nestjs/throttler';
import { GraphQLError } from 'graphql';
import depthLimit from 'graphql-depth-limit';
import { join } from 'path';
import { GqlThrottlerGuard } from './common/guards/gql-throttler.guard';
import { PrismaModule } from './prisma/prisma.module';
import { RedisModule } from './redis/redis.module';
import { UsersModule } from './modules/users/users.module';
import { AuthModule } from './modules/auth/auth.module';
import { RestaurantsModule } from './modules/restaurants/restaurants.module';
import { MenusModule } from './modules/menus/menus.module';
import { OrdersModule } from './modules/orders/orders.module';
import { DeliveriesModule } from './modules/deliveries/deliveries.module';
import { ReviewsModule } from './modules/reviews/reviews.module';
import { DriversModule } from './modules/drivers/drivers.module';
import { TrackingModule } from './modules/tracking/tracking.module';
import { ParcelsModule } from './modules/parcels/parcels.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { StatisticsModule } from './modules/statistics/statistics.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { GeoModule } from './modules/geo/geo.module';
import { MailModule } from './modules/mail/mail.module';
import { SmsModule } from './modules/sms/sms.module';
import { OtpModule } from './modules/otp/otp.module';
import { UploadsModule } from './modules/uploads/uploads.module';
import { FavoritesModule } from './modules/favorites/favorites.module';
import { CmsModule } from './modules/cms/cms.module';
import { HealthModule } from './modules/health/health.module';
import configuration, { AppConfig } from './config/configuration';

/** Les erreurs HTTP volontaires (401, 409, 429…) gardent leur message. */
function isUnexpectedError(extensions: Record<string, unknown>): boolean {
  if (extensions.code !== 'INTERNAL_SERVER_ERROR') return false;
  const original = extensions.originalError as { statusCode?: number } | undefined;
  const status = original?.statusCode ?? (extensions.status as number | undefined);
  return status == null || status >= 500;
}

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
    }),

    ThrottlerModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService<AppConfig>) => {
        const throttler = configService.getOrThrow<AppConfig['throttler']>('throttler');
        return {
          skipIf: (context) => {
            // Tests e2e uniquement (jamais en production) : ils enchaînent
            // des dizaines d'appels OTP/login depuis 127.0.0.1.
            if (
              process.env.DISABLE_THROTTLE === 'true' &&
              process.env.NODE_ENV !== 'production'
            ) {
              return true;
            }
            if (context.getType() !== 'http') return false;
            const req = context.switchToHttp().getRequest<{ path?: string }>();
            return (
              req.path === '/health' ||
              req.path === '/health/ready' ||
              req.path === '/'
            );
          },
          throttlers: [
            { name: 'default', ttl: throttler.defaultTtlMs, limit: throttler.defaultLimit },
          ],
        };
      },
    }),

    GraphQLModule.forRootAsync<ApolloDriverConfig>({
      driver: ApolloDriver,
      inject: [ConfigService],
      useFactory: (configService: ConfigService<AppConfig>) => {
        const isProduction =
          configService.getOrThrow<AppConfig['app']>('app').isProduction;

        return {
          autoSchemaFile: isProduction
            ? true
            : join(process.cwd(), 'docs/schema.graphql'),
          sortSchema: true,
          introspection: !isProduction,
          includeStacktraceInErrorResponses: !isProduction,
          validationRules: [depthLimit(12)],
          context: ({ req, res }: { req: unknown; res: unknown }) => ({ req, res }),
          formatError: (error: GraphQLError) => {
            // Keep user-facing validation/authorization messages intact
            // but strip internal stack traces in production.
            const extensions = { ...error.extensions };
            if (isProduction) {
              delete extensions.stacktrace;
              // Erreur imprévue (base, bug) : le détail reste dans les logs serveur.
              if (isUnexpectedError(extensions)) {
                return {
                  message: 'Service momentanément indisponible. Réessayez dans un instant.',
                  extensions: { code: 'INTERNAL_SERVER_ERROR' },
                };
              }
            }
            return {
              message: error.message,
              extensions,
            };
          },
        };
      },
    }),

    PrismaModule,
    RedisModule,
    UsersModule,
    AuthModule,
    RestaurantsModule,
    MenusModule,
    OrdersModule,
    DeliveriesModule,
    ReviewsModule,
    DriversModule,
    TrackingModule,
    ParcelsModule,
    PaymentsModule,
    StatisticsModule,
    NotificationsModule,
    GeoModule,
    MailModule,
    SmsModule,
    OtpModule,
    UploadsModule,
    FavoritesModule,
    CmsModule,
    HealthModule,
  ],
  providers: [
    {
      provide: APP_GUARD,
      useClass: GqlThrottlerGuard,
    },
  ],
})
export class AppModule {}
