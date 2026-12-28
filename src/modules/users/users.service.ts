import { ForbiddenException, Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { OrderStatus, ParcelStatus, Prisma, User, UserRole, RestaurantType } from '@prisma/client';
import { randomBytes } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { PaginationArgs } from '../../common/dto/pagination.args';
import { paginate, PaginatedResult } from '../../common/utils/pagination.util';
import { CreateUserInput } from './dto/create-user.input';
import { UpdateProfileInput } from './dto/update-profile.input';
import { SearchUsersInput } from './dto/search-users.input';
import { AdminCreatePartnerInput } from './dto/admin-create-partner.input';
import { AdminUpdatePartnerInput } from './dto/admin-update-partner.input';
import { UserStatisticsRangeInput } from './models/user-statistics.models';
import * as bcrypt from 'bcrypt';
import {
  congoPhoneLookupVariants,
  validateCongoMobilePhone,
} from '../../common/utils/phone.util';
import { DELETED_PHONE_PREFIX, NOT_DELETED } from '../../common/utils/deleted-user.util';
import { resolveAdminPhone } from '../../common/utils/admin-phone.util';
import { PhoneVerificationService } from '../otp/phone-verification.service';

const BCRYPT_ROUNDS = 10;

/** Commandes / colis encore en cours : on refuse la suppression du compte. */
const ACTIVE_ORDER_STATUSES: OrderStatus[] = [
  OrderStatus.PENDING,
  OrderStatus.CONFIRMED,
  OrderStatus.PREPARING,
  OrderStatus.IN_TRANSIT,
];
const ACTIVE_PARCEL_STATUSES: ParcelStatus[] = [
  ParcelStatus.PENDING,
  ParcelStatus.PICKED_UP,
  ParcelStatus.IN_TRANSIT,
];

const partnerInclude = { partnerRestaurant: true } as const;

const CLIENT_WHERE: Prisma.UserWhereInput = {
  role: UserRole.CLIENT,
  ...NOT_DELETED,
};

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly phoneVerification: PhoneVerificationService,
  ) {}

  /** Normalise un mobile congolais en E.164 ou lève une erreur lisible. */
  private normalizePhoneOrThrow(phone: string): string {
    const result = validateCongoMobilePhone(phone);
    if (!result.ok) {
      throw new BadRequestException(
        'Numéro invalide. Saisissez un mobile congolais (ex. 06 XXX XX XX).',
      );
    }
    return result.e164;
  }

  /** Vrai si un AUTRE compte utilise déjà ce numéro (formats canonique et legacy). */
  private async phoneTaken(phone: string, exceptUserId?: string): Promise<boolean> {
    const existing = await this.prisma.user.findFirst({
      where: {
        phone: { in: congoPhoneLookupVariants(phone) },
        ...(exceptUserId ? { id: { not: exceptUserId } } : {}),
      },
      select: { id: true },
    });
    return !!existing;
  }

  async create(data: CreateUserInput): Promise<User> {
    const phone = this.normalizePhoneOrThrow(data.phone);
    // Preuve OTP obligatoire : sinon on peut créer un compte au numéro d'autrui.
    this.phoneVerification.assertVerified(phone, data.verificationToken);

    if (await this.phoneTaken(phone)) {
      throw new BadRequestException(
        'Ce numéro est déjà utilisé. Connectez-vous ou réinitialisez votre mot de passe.',
      );
    }

    const hashedPassword = await bcrypt.hash(data.password, BCRYPT_ROUNDS);

    return this.prisma.user.create({
      data: {
        email: data.email,
        firstName: data.firstName.trim(),
        lastName: data.lastName.trim(),
        phone,
        password: hashedPassword,
        phoneVerified: true,
      },
    });
  }

  findAll(): Promise<User[]> {
    return this.prisma.user.findMany({ orderBy: { createdAt: 'desc' } });
  }

  search(
    pagination: PaginationArgs,
    input?: SearchUsersInput,
  ): Promise<PaginatedResult<User>> {
    const where = this.buildSearchWhere(input);

    return paginate(
      (args) =>
        this.prisma.user.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip: args.skip,
          take: args.take,
        }),
      () => this.prisma.user.count({ where }),
      pagination,
    );
  }

  findById(id: string): Promise<User> {
    return this.prisma.user.findUniqueOrThrow({ where: { id } });
  }

  async updateProfile(userId: string, data: UpdateProfileInput): Promise<User> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });

    // Liste blanche explicite : aucun champ du DTO n'est recopié aveuglément.
    const updateData: Prisma.UserUpdateInput = {};
    if (data.email !== undefined) updateData.email = data.email;
    if (data.firstName !== undefined) updateData.firstName = data.firstName.trim();
    if (data.lastName !== undefined) updateData.lastName = data.lastName.trim();
    if (data.avatarUrl !== undefined) updateData.avatarUrl = data.avatarUrl;

    if (data.password) {
      // Un jeton volé ne doit pas suffire à verrouiller le titulaire hors de son compte.
      const ok =
        !!data.currentPassword &&
        (await bcrypt.compare(data.currentPassword, user.password));
      if (!ok) {
        throw new BadRequestException('Mot de passe actuel incorrect.');
      }
      updateData.password = await bcrypt.hash(data.password, BCRYPT_ROUNDS);
      updateData.passwordChangedAt = new Date(); // révoque les autres sessions
    }

    if (data.phone !== undefined) {
      const phone = this.normalizePhoneOrThrow(data.phone);
      const unchanged = congoPhoneLookupVariants(user.phone).includes(phone);
      if (!unchanged) {
        this.phoneVerification.assertVerified(phone, data.phoneVerificationToken);
        if (await this.phoneTaken(phone, userId)) {
          throw new BadRequestException('Ce numéro est déjà utilisé.');
        }
        updateData.phone = phone;
        updateData.phoneVerified = true;
      }
    }

    return this.prisma.user.update({
      where: { id: userId },
      data: updateData,
    });
  }

  /**
   * Suppression du compte (exigée par l'App Store / Play Store et le RGPD).
   *
   * Les commandes, avis et paiements doivent rester pour la comptabilité et les
   * restaurants (relation Restrict) : on ANONYMISE l'utilisateur au lieu de
   * supprimer la ligne, et on efface les données purement personnelles.
   */
  async deleteAccount(
    userId: string,
    activeWorkMessage: string | ((orders: number, parcels: number) => string) = 'Vous avez une commande, un colis ou une course en cours. ' +
      'Attendez sa fin (ou annulez-la) avant de supprimer votre compte.',
  ): Promise<User> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });

    if (user.role === UserRole.ADMIN) {
      throw new ForbiddenException(
        'Un compte administrateur ne peut pas être supprimé depuis l’application.',
      );
    }

    const [activeOrders, activeParcels, activeDeliveries] = await Promise.all([
      this.prisma.order.count({
        where: { userId, status: { in: ACTIVE_ORDER_STATUSES } },
      }),
      this.prisma.parcel.count({
        where: { senderId: userId, status: { in: ACTIVE_PARCEL_STATUSES } },
      }),
      this.prisma.delivery.count({
        where: {
          driverId: userId,
          status: { not: 'DELIVERED' },
          // Une commande ou un colis annulé garde sa livraison au statut ASSIGNED.
          NOT: [
            { order: { is: { status: OrderStatus.CANCELLED } } },
            { parcel: { is: { status: ParcelStatus.CANCELLED } } },
          ],
        },
      }),
    ]);
    if (activeOrders + activeParcels + activeDeliveries > 0) {
      throw new BadRequestException(
        typeof activeWorkMessage === 'function'
          ? activeWorkMessage(activeOrders, activeParcels)
          : activeWorkMessage,
      );
    }

    const unusablePassword = await bcrypt.hash(
      randomBytes(32).toString('hex'),
      BCRYPT_ROUNDS,
    );

    return this.prisma.$transaction(async (tx) => {
      await tx.favorite.deleteMany({ where: { userId } });
      await tx.notification.deleteMany({ where: { userId } });
      await tx.driverLocation.deleteMany({ where: { driverId: userId } });
      await tx.driverProfile.updateMany({
        where: { userId },
        data: { isAvailable: false },
      });

      return tx.user.update({
        where: { id: userId },
        data: {
          firstName: 'Utilisateur',
          lastName: 'supprimé',
          email: null,
          // `phone` est unique et non-null : marqueur libérant le vrai numéro.
          phone: `${DELETED_PHONE_PREFIX}${userId}`,
          phoneVerified: false,
          password: unusablePassword,
          passwordChangedAt: new Date(),
          avatarUrl: null,
          expoPushToken: null,
          partnerRestaurantId: null,
          isBlocked: true,
        },
      });
    });
  }

  /** Suppression d'un client par un admin : mêmes règles que la suppression par le titulaire. */
  async adminDeleteClient(userId: string): Promise<User> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: true, phone: true },
    });
    if (!user || user.phone.startsWith(DELETED_PHONE_PREFIX)) {
      throw new NotFoundException('Ce client n’existe pas ou a déjà été supprimé.');
    }
    if (user.role !== UserRole.CLIENT) {
      throw new BadRequestException('Ce compte n’est pas un compte client.');
    }

    return this.deleteAccount(userId, (orders, parcels) => {
      const pending = [
        orders > 0 ? `${orders} commande${orders > 1 ? 's' : ''}` : '',
        parcels > 0 ? `${parcels} colis` : '',
      ].filter(Boolean);
      return (
        `Suppression impossible : ce client a encore ${pending.join(' et ')} en cours. ` +
        'Terminez ou annulez ces envois dans les pages Commandes et Colis, puis réessayez.'
      );
    });
  }

  /** Suppression d'un livreur par un admin : mêmes règles que la suppression par le titulaire. */
  async adminDeleteDriver(driverId: string): Promise<User> {
    const profile = await this.prisma.driverProfile.findUnique({
      where: { id: driverId },
      include: { user: { select: { role: true, phone: true } } },
    });
    if (!profile || profile.user.phone.startsWith(DELETED_PHONE_PREFIX)) {
      throw new NotFoundException('Ce livreur n’existe pas ou a déjà été supprimé.');
    }
    if (profile.user.role !== UserRole.DRIVER) {
      throw new BadRequestException('Ce compte n’est pas un compte livreur.');
    }

    return this.deleteAccount(
      profile.userId,
      'Ce livreur a une course en cours. Attendez sa fin (ou annulez-la) avant de le supprimer.',
    );
  }

  /** Jeton vide = déconnexion : ce téléphone ne reçoit plus les notifications du compte. */
  async registerPushToken(userId: string, token: string): Promise<User> {
    const expoPushToken = token.trim() || null;
    if (expoPushToken) {
      // Un téléphone n'appartient qu'au dernier compte connecté.
      await this.prisma.user.updateMany({
        where: { expoPushToken, id: { not: userId } },
        data: { expoPushToken: null },
      });
    }
    return this.prisma.user.update({
      where: { id: userId },
      data: { expoPushToken },
    });
  }

  async adminSetBlocked(userId: string, isBlocked: boolean): Promise<User> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });

    if (user.role === UserRole.ADMIN) {
      throw new ForbiddenException('Impossible de bloquer un administrateur');
    }
    if (user.phone.startsWith(DELETED_PHONE_PREFIX)) {
      throw new BadRequestException('Ce compte a été supprimé par son titulaire.');
    }

    return this.prisma.user.update({
      where: { id: userId },
      data: { isBlocked },
    });
  }

  findPartners() {
    return this.prisma.user.findMany({
      where: { role: UserRole.PARTNER },
      include: partnerInclude,
      orderBy: [{ partnerRestaurant: { name: 'asc' } }, { lastName: 'asc' }],
    });
  }

  async adminCreatePartner(input: AdminCreatePartnerInput) {
    await this.assertPartnerRestaurant(input.partnerRestaurantId);

    const normalizedPhone = await resolveAdminPhone(this.prisma, input.phone);
    const hashedPassword = await bcrypt.hash(input.password, 10);

    return this.prisma.user.create({
      data: {
        firstName: input.firstName.trim(),
        lastName: input.lastName.trim(),
        phone: normalizedPhone,
        password: hashedPassword,
        role: UserRole.PARTNER,
        phoneVerified: true,
        partnerRestaurantId: input.partnerRestaurantId,
      },
      include: partnerInclude,
    });
  }

  async adminUpdatePartner(input: AdminUpdatePartnerInput) {
    const user = await this.prisma.user.findUnique({
      where: { id: input.userId },
    });

    if (!user) {
      throw new NotFoundException(`User ${input.userId} not found`);
    }
    if (user.role !== UserRole.PARTNER) {
      throw new BadRequestException('This user is not a partner account');
    }

    if (input.partnerRestaurantId) {
      await this.assertPartnerRestaurant(input.partnerRestaurantId);
    }

    const normalizedPhone = input.phone?.trim()
      ? await resolveAdminPhone(this.prisma, input.phone, user)
      : undefined;

    const data: Prisma.UserUpdateInput = {};

    if (input.firstName?.trim()) data.firstName = input.firstName.trim();
    if (input.lastName?.trim()) data.lastName = input.lastName.trim();
    if (normalizedPhone) data.phone = normalizedPhone;
    if (input.password) {
      data.password = await bcrypt.hash(input.password, 10);
      data.passwordChangedAt = new Date(); // révoque les sessions existantes
    }
    if (input.partnerRestaurantId) {
      data.partnerRestaurant = { connect: { id: input.partnerRestaurantId } };
    }
    if (input.isBlocked !== undefined) data.isBlocked = input.isBlocked;

    return this.prisma.user.update({
      where: { id: user.id },
      data,
      include: partnerInclude,
    });
  }

  private async assertPartnerRestaurant(restaurantId: string): Promise<void> {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { id: restaurantId },
    });

    if (!restaurant) {
      throw new NotFoundException(`Restaurant ${restaurantId} not found`);
    }
    if (restaurant.type === RestaurantType.MARKET) {
      throw new BadRequestException(
        'Un partenaire doit être lié à un restaurant, pas au marché.',
      );
    }
  }

  async statisticsOverview(range: UserStatisticsRangeInput = {}) {
    const periodWhere = this.dateRangeWhere(range);
    const clientPeriodWhere: Prisma.UserWhereInput = {
      ...CLIENT_WHERE,
      ...periodWhere,
    };

    const [
      totalClients,
      newRegistrations,
      verifiedRegistrations,
      pendingOtp,
      blockedClients,
    ] = await Promise.all([
      this.prisma.user.count({ where: CLIENT_WHERE }),
      this.prisma.user.count({ where: clientPeriodWhere }),
      this.prisma.user.count({
        where: { ...clientPeriodWhere, phoneVerified: true },
      }),
      this.prisma.user.count({
        where: {
          ...CLIENT_WHERE,
          phoneVerified: false,
          isBlocked: false,
        },
      }),
      this.prisma.user.count({
        where: { ...CLIENT_WHERE, isBlocked: true },
      }),
    ]);

    return {
      totalClients,
      newRegistrations,
      verifiedRegistrations,
      pendingOtp,
      blockedClients,
    };
  }

  async dailyRegistrations(range: UserStatisticsRangeInput = {}) {
    const where: Prisma.UserWhereInput = {
      ...CLIENT_WHERE,
      ...this.dateRangeWhere(range),
    };

    const users = await this.prisma.user.findMany({
      where,
      select: { createdAt: true },
      orderBy: { createdAt: 'asc' },
    });

    const byDay = new Map<string, number>();

    for (const user of users) {
      const day = user.createdAt.toISOString().slice(0, 10);
      byDay.set(day, (byDay.get(day) ?? 0) + 1);
    }

    return [...byDay.entries()].map(([date, count]) => ({ date, count }));
  }

  private buildSearchWhere(input?: SearchUsersInput): Prisma.UserWhereInput {
    const where: Prisma.UserWhereInput = {
      role: input?.role ?? UserRole.CLIENT,
      ...NOT_DELETED,
    };

    if (input?.phoneVerified !== undefined) {
      where.phoneVerified = input.phoneVerified;
    }

    if (input?.isBlocked !== undefined) {
      where.isBlocked = input.isBlocked;
    }

    if (input?.from || input?.to) {
      where.createdAt = {};
      if (input.from) {
        where.createdAt.gte = new Date(input.from);
      }
      if (input.to) {
        const to = new Date(input.to);
        to.setUTCHours(23, 59, 59, 999);
        where.createdAt.lte = to;
      }
    }

    if (input?.search?.trim()) {
      const q = input.search.trim();
      where.OR = [
        { firstName: { contains: q, mode: 'insensitive' } },
        { lastName: { contains: q, mode: 'insensitive' } },
        { phone: { contains: q } },
        { email: { contains: q, mode: 'insensitive' } },
      ];
    }

    return where;
  }

  private dateRangeWhere(range: UserStatisticsRangeInput): Prisma.UserWhereInput {
    if (!range.from && !range.to) {
      return {};
    }

    const where: Prisma.UserWhereInput = { createdAt: {} };

    if (range.from) {
      where.createdAt = {
        ...(where.createdAt as object),
        gte: new Date(range.from),
      };
    }

    if (range.to) {
      const to = new Date(range.to);
      to.setUTCHours(23, 59, 59, 999);
      where.createdAt = {
        ...(where.createdAt as object),
        lte: to,
      };
    }

    return where;
  }
}
