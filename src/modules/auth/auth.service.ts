import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../../prisma/prisma.service';
import { LoginInput } from './dto/login.input';
import * as bcrypt from 'bcrypt';
import { congoPhoneLookupVariants } from '../../common/utils/phone.util';

/**
 * Hash factice comparé quand le numéro est inconnu : le temps de réponse reste
 * le même que pour un mauvais mot de passe (pas d'énumération par timing).
 */
const DUMMY_HASH = bcrypt.hashSync('biso-dummy-password-for-timing', 10);

export interface LoginResult {
  accessToken: string;
  user: {
    id: string;
    email: string | null;
    firstName: string;
    lastName: string;
    phone: string;
    avatarUrl: string | null;
    role: string;
    phoneVerified: boolean;
    isBlocked: boolean;
    partnerRestaurantId: string | null;
    createdAt: Date;
    updatedAt: Date;
  };
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
  ) {}

  async login(input: LoginInput): Promise<LoginResult> {
    const user = await this.validateUser(input);

    const payload = {
      sub: user.id,
      phone: user.phone,
      email: user.email,
      role: user.role,
    };

    const accessToken = await this.jwtService.signAsync(payload);

    return {
      accessToken,
      user: {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        phone: user.phone,
        avatarUrl: user.avatarUrl,
        role: user.role,
        phoneVerified: user.phoneVerified,
        isBlocked: user.isBlocked,
        partnerRestaurantId: user.partnerRestaurantId,
        createdAt: user.createdAt,
        updatedAt: user.updatedAt,
      },
    };
  }

  async validateUser(input: LoginInput) {
    // « 06 123 45 67 », « +242061234567 » et l'ancien format « +24261234567 »
    // désignent le même compte.
    const user = await this.prisma.user.findFirst({
      where: { phone: { in: congoPhoneLookupVariants(input.phone) } },
    });

    const passwordValid = await bcrypt.compare(
      input.password,
      user?.password ?? DUMMY_HASH,
    );

    if (!user || !passwordValid) {
      throw new UnauthorizedException('Invalid credentials');
    }

    if (user.isBlocked) {
      throw new UnauthorizedException('Account blocked');
    }

    return user;
  }
}
