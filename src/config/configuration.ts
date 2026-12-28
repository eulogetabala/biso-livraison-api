import type { JwtModuleOptions } from '@nestjs/jwt';
import { resolveDatabaseUrl } from './database-url';

export type JwtExpiresIn = NonNullable<
  JwtModuleOptions['signOptions']
>['expiresIn'];

export interface AppConfig {
  app: {
    name: string;
    nodeEnv: string;
    isProduction: boolean;
    port: number;
  };
  database: {
    url: string;
    poolMax: number;
  };
  throttler: {
    defaultLimit: number;
    defaultTtlMs: number;
  };
  jwt: {
    secret: string;
    refreshSecret: string;
    expiresIn: JwtExpiresIn;
  };
  mail: {
    host: string;
    port: number;
    secure: boolean;
    user: string;
    pass: string;
    from: string;
  };
  redis: {
    url: string;
  };
  routing: {
    googleApiKey: string;
    osrmUrl: string;
    osrmDurationFactor: number;
  };
  firebase: {
    projectId: string;
    clientEmail: string;
    privateKey: string;
  };
  twilio: {
    accountSid: string;
    authToken: string;
    fromNumber: string;
    verifyServiceSid: string;
    verifyFriendlyName: string;
    allowTestOtp: boolean;
  };
  uploads: {
    directory: string;
    publicUrl: string;
    cloudinary: {
      enabled: boolean;
      cloudName: string;
      apiKey: string;
      apiSecret: string;
      folder: string;
    };
  };
}

export default (): AppConfig => {
  const nodeEnv = process.env.NODE_ENV ?? 'development';

  const jwtSecret = process.env.JWT_SECRET;
  if (!jwtSecret) {
    throw new Error('JWT_SECRET is not defined');
  }

  return {
    app: {
      name: process.env.APP_NAME ?? 'Delivery Platform',
      nodeEnv,
      isProduction: nodeEnv === 'production',
      port: parseInt(process.env.PORT ?? '3001', 10),
    },
    database: {
      // Prod → DATABASE_URL (Render) ; local → DATABASE_URL_LOCAL (Docker).
      url: resolveDatabaseUrl(),
      poolMax: parseInt(process.env.DB_POOL_MAX ?? '10', 10),
    },
    throttler: {
      defaultLimit: parseInt(process.env.THROTTLE_DEFAULT_LIMIT ?? '120', 10),
      defaultTtlMs: parseInt(process.env.THROTTLE_DEFAULT_TTL_MS ?? '60000', 10),
    },
    jwt: {
      secret: jwtSecret,
      refreshSecret: process.env.JWT_REFRESH_SECRET ?? '',
      expiresIn: (process.env.JWT_EXPIRES_IN ?? '30d') as JwtExpiresIn,
    },
    mail: {
      host: process.env.SMTP_HOST ?? '',
      port: parseInt(process.env.SMTP_PORT ?? '587', 10),
      secure: (process.env.SMTP_SECURE ?? 'false') === 'true',
      user: process.env.SMTP_USER ?? '',
      pass: process.env.SMTP_PASS ?? '',
      from: process.env.MAIL_FROM ?? 'no-reply@biso-livraison.app',
    },
    redis: {
      url: process.env.REDIS_URL ?? 'redis://localhost:6379',
    },
    routing: {
      googleApiKey: process.env.GOOGLE_ROUTES_API_KEY ?? '',
      // Le serveur de démonstration OSRM n'est pas prévu pour la production :
      // il ne sert de valeur par défaut qu'en développement.
      osrmUrl: (
        process.env.ROUTING_URL ??
        (nodeEnv === 'production' ? '' : 'https://router.project-osrm.org')
      ).replace(/\/+$/, ''),
      // OSRM suppose une circulation fluide (~45 km/h à Brazzaville). Google Maps
      // annonce 3 à 4 fois plus, bouchons compris : à recaler sur des courses réelles.
      osrmDurationFactor: parseFloat(process.env.ROUTING_DURATION_FACTOR ?? '3'),
    },
    firebase: {
      projectId: process.env.FIREBASE_PROJECT_ID ?? '',
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL ?? '',
      privateKey: process.env.FIREBASE_PRIVATE_KEY ?? '',
    },
    twilio: {
      accountSid: process.env.TWILIO_ACCOUNT_SID ?? '',
      authToken: process.env.TWILIO_AUTH_TOKEN ?? '',
      fromNumber: process.env.TWILIO_FROM_NUMBER ?? '',
      verifyServiceSid: process.env.TWILIO_VERIFY_SERVICE_SID ?? '',
      verifyFriendlyName: process.env.TWILIO_VERIFY_FRIENDLY_NAME ?? 'Biso Livraison',
      // Code universel « 123456 » : opt-in explicite uniquement, et jamais en
      // production. Ne plus le déduire de NODE_ENV : un déploiement oubliant
      // NODE_ENV permettait sinon de réinitialiser le mot de passe de n'importe qui.
      allowTestOtp:
        process.env.ALLOW_TEST_OTP === 'true' && nodeEnv !== 'production',
    },
    uploads: {
      directory: process.env.UPLOAD_DIR ?? 'public/uploads',
      publicUrl: process.env.PUBLIC_UPLOAD_URL ?? '/uploads',
      cloudinary: {
        enabled: Boolean(
          process.env.CLOUDINARY_CLOUD_NAME &&
            process.env.CLOUDINARY_API_KEY &&
            process.env.CLOUDINARY_API_SECRET,
        ),
        cloudName: process.env.CLOUDINARY_CLOUD_NAME ?? '',
        apiKey: process.env.CLOUDINARY_API_KEY ?? '',
        apiSecret: process.env.CLOUDINARY_API_SECRET ?? '',
        folder: process.env.CLOUDINARY_FOLDER ?? 'biso-livraison',
      },
    },
  };
};
