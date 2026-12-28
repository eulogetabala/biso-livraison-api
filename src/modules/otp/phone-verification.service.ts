import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createHmac } from 'crypto';
import { AppConfig } from '../../config/configuration';
import { normalizePhoneE164 } from '../../common/utils/phone.util';

const PURPOSE = 'phone_verification';
const AUDIENCE = 'biso:phone-verification';
export const PHONE_VERIFICATION_TTL_SEC = 15 * 60;

interface PhoneVerificationPayload {
  purpose: typeof PURPOSE;
  phone: string;
}

/**
 * Preuve signée, sans état, qu'un numéro a été vérifié par OTP.
 *
 * Délivrée par `verifyPhone` après un code valide, exigée par `createUser` et
 * par `updateProfile` (changement de numéro). Pas de Redis en prod : le jeton
 * est un JWT court (15 min) lié au numéro E.164.
 *
 * Secret DÉRIVÉ de JWT_SECRET (HMAC) + audience dédiée : ce jeton ne peut
 * jamais être accepté comme jeton d'accès, et inversement.
 */
@Injectable()
export class PhoneVerificationService {
  private readonly secret: string;

  constructor(
    private readonly jwtService: JwtService,
    configService: ConfigService<AppConfig>,
  ) {
    const base = configService.getOrThrow<AppConfig['jwt']>('jwt').secret;
    this.secret = createHmac('sha256', base).update(PURPOSE).digest('hex');
  }

  issue(phone: string): { token: string; expiresIn: number } {
    const payload: PhoneVerificationPayload = {
      purpose: PURPOSE,
      phone: normalizePhoneE164(phone),
    };
    const token = this.jwtService.sign(payload, {
      secret: this.secret,
      audience: AUDIENCE,
      expiresIn: PHONE_VERIFICATION_TTL_SEC,
    });
    return { token, expiresIn: PHONE_VERIFICATION_TTL_SEC };
  }

  /** Lève une BadRequest si le jeton est absent, expiré, falsifié ou lié à un autre numéro. */
  assertVerified(phone: string, token: string | undefined | null): void {
    if (!token) {
      throw new BadRequestException(
        'Vérification du numéro requise. Demandez un code par SMS.',
      );
    }

    let payload: PhoneVerificationPayload;
    try {
      payload = this.jwtService.verify<PhoneVerificationPayload>(token, {
        secret: this.secret,
        audience: AUDIENCE,
      });
    } catch {
      throw new BadRequestException(
        'La vérification du numéro a expiré. Demandez un nouveau code.',
      );
    }

    if (
      payload.purpose !== PURPOSE ||
      payload.phone !== normalizePhoneE164(phone)
    ) {
      throw new BadRequestException(
        'Ce code de vérification ne correspond pas à ce numéro.',
      );
    }
  }
}
