import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  DeliveryStatus,
  MenuItemKind,
  Order,
  OrderStatus,
  NotificationType,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  UserRole,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  CreateOrderInput,
  CreateOrderItemInput,
} from './dto/create-order.input';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import {
  assertRestaurantAccess,
  partnerOrderRestaurantFilter,
} from '../../common/utils/partner-scope.util';
import { MailService } from '../mail/mail.service';
import { formatFcfa } from '../../common/utils/money.util';
import { NotificationsService } from '../notifications/notifications.service';
import { SearchOrdersInput } from './dto/search-orders.input';
import { ORDER_STATUS_LABELS_FR } from './order-status.labels';
import { PaginationArgs } from '../../common/dto/pagination.args';
import { paginate, PaginatedResult } from '../../common/utils/pagination.util';

/**
 * Machine d'états des commandes. Toute transition absente est refusée
 * (avant : n'importe quel statut pouvait être forcé, ex. PENDING → DELIVERED).
 */
const ORDER_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  [OrderStatus.PENDING]: [OrderStatus.CONFIRMED, OrderStatus.CANCELLED],
  [OrderStatus.CONFIRMED]: [OrderStatus.PREPARING, OrderStatus.CANCELLED],
  [OrderStatus.PREPARING]: [OrderStatus.IN_TRANSIT, OrderStatus.CANCELLED],
  [OrderStatus.IN_TRANSIT]: [OrderStatus.DELIVERED, OrderStatus.CANCELLED],
  [OrderStatus.DELIVERED]: [],
  [OrderStatus.CANCELLED]: [],
};

/** Ce qu'un rôle a le droit de déclencher (en plus de la machine d'états). */
function assertRoleCanSetOrderStatus(
  role: string,
  from: OrderStatus,
  to: OrderStatus,
): void {
  if (role === UserRole.ADMIN) return;

  if (role === UserRole.DRIVER) {
    // Le livreur pilote normalement via updateDeliveryStatus ; ici seulement
    // les étapes de transport.
    if (to !== OrderStatus.IN_TRANSIT && to !== OrderStatus.DELIVERED) {
      throw new ForbiddenException('A driver can only move an order in transit or delivered');
    }
    return;
  }

  // PARTNER
  if (to === OrderStatus.DELIVERED) {
    throw new ForbiddenException('Only the driver or an admin can mark an order as delivered');
  }
  if (to === OrderStatus.CANCELLED && from === OrderStatus.IN_TRANSIT) {
    throw new ForbiddenException('An order already on its way can only be cancelled by an admin');
  }
}

const orderInclude = {
  items: { include: { menuItem: true } },
  user: true,
  restaurant: true,
  payment: true,
  delivery: { include: { driver: true } },
} as const;

@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mailService: MailService,
    private readonly notificationsService: NotificationsService,
  ) {}

  async create(input: CreateOrderInput, userId: string): Promise<Order> {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { id: input.restaurantId },
    });

    if (!restaurant) {
      throw new NotFoundException(`Restaurant ${input.restaurantId} not found`);
    }

    if (!restaurant.isActive) {
      throw new BadRequestException('This restaurant is currently closed');
    }

    const { menuItems, totals } = await this.resolveItems(
      input.restaurantId,
      input.items,
    );

    const deliveryFee = restaurant.deliveryFee ?? 0;
    const grandTotal = totals.total + deliveryFee;

    const order = await this.prisma.$transaction(async (tx) => {
      const created = await tx.order.create({
        data: {
          userId,
          restaurantId: input.restaurantId,
          total: totals.total,
          deliveryAddress: input.deliveryAddress,
          deliveryCity: input.deliveryCity,
          deliveryZipCode: input.deliveryZipCode,
          deliveryLatitude: input.deliveryLatitude,
          deliveryLongitude: input.deliveryLongitude,
          deliveryFee,
          grandTotal,
          items: {
            create: menuItems.map((item) => ({
              menuItemId: item.id,
              quantity: totals.quantities.get(item.id) ?? 1,
              unitPrice: item.price,
            })),
          },
        },
        include: orderInclude,
      });

      await tx.payment.create({
        data: {
          orderId: created.id,
          method: input.paymentMethod ?? PaymentMethod.CASH_ON_DELIVERY,
          amount: created.grandTotal,
        },
      });

      return tx.order.findUniqueOrThrow({
        where: { id: created.id },
        include: orderInclude,
      });
    });

    void this.mailService.sendNotification(
      order.user?.email ?? '',
      'ORDER',
      'Commande confirmée',
      `Votre commande chez ${order.restaurant?.name ?? 'le restaurant'} est bien reçue. ` +
        `Montant total : ${formatFcfa(order.grandTotal)} (paiement à la livraison).`,
      { orderId: order.id, amount: order.grandTotal },
    );

    return order;
  }

  findAll(
    pagination: PaginationArgs,
    input?: SearchOrdersInput,
    user?: CurrentUser,
  ): Promise<PaginatedResult<Order>> {
    const where = this.buildSearchWhere(input, user);

    return paginate(
      (args) =>
        this.prisma.order.findMany({
          where,
          include: orderInclude,
          orderBy: { createdAt: 'desc' },
          skip: args.skip,
          take: args.take,
        }),
      () => this.prisma.order.count({ where }),
      pagination,
    );
  }

  private buildSearchWhere(
    input?: SearchOrdersInput,
    user?: CurrentUser,
  ): Prisma.OrderWhereInput {
    const where: Prisma.OrderWhereInput = {};

    if (user) {
      const partnerFilter = partnerOrderRestaurantFilter(user);
      if (partnerFilter) {
        where.restaurantId = partnerFilter.restaurantId;
      }
    }

    if (!input) {
      return where;
    }

    if (input.status) {
      where.status = input.status;
    }

    if (input.restaurantType) {
      where.restaurant = { type: input.restaurantType };
    }

    if (input.from || input.to) {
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

    return where;
  }

  findByUser(
    userId: string,
    pagination: PaginationArgs,
  ): Promise<PaginatedResult<Order>> {
    return paginate(
      (args) =>
        this.prisma.order.findMany({
          where: { userId },
          include: orderInclude,
          orderBy: { createdAt: 'desc' },
          skip: args.skip,
          take: args.take,
        }),
      () => this.prisma.order.count({ where: { userId } }),
      pagination,
    );
  }

  async findOne(id: string, currentUser: CurrentUser): Promise<Order> {
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: orderInclude,
    });

    if (!order) {
      throw new NotFoundException(`Order ${id} not found`);
    }

    // Client : sa commande ; admin : toutes ; partenaire : son restaurant.
    if (order.userId !== currentUser.id && currentUser.role !== UserRole.ADMIN) {
      if (currentUser.role === UserRole.PARTNER) {
        assertRestaurantAccess(currentUser, order.restaurantId);
      } else {
        throw new ForbiddenException('You cannot access this order');
      }
    }

    return order;
  }

  async updateStatus(
    id: string,
    status: OrderStatus,
    currentUser: CurrentUser,
  ): Promise<Order> {
    const existing = await this.prisma.order.findUnique({
      where: { id },
      include: { user: true, delivery: true },
    });

    if (!existing) {
      throw new NotFoundException(`Order ${id} not found`);
    }

    if (currentUser.role === UserRole.DRIVER) {
      const assignedDriverId = existing.delivery?.driverId;
      if (!assignedDriverId || assignedDriverId !== currentUser.id) {
        throw new ForbiddenException('You cannot update this order');
      }
    } else if (currentUser.role === UserRole.PARTNER) {
      assertRestaurantAccess(currentUser, existing.restaurantId);
    }

    if (existing.status === OrderStatus.CANCELLED) {
      throw new BadRequestException('A cancelled order cannot be updated');
    }

    if (!ORDER_TRANSITIONS[existing.status].includes(status)) {
      throw new BadRequestException(
        `Cannot transition order from ${existing.status} to ${status}`,
      );
    }
    assertRoleCanSetOrderStatus(currentUser.role, existing.status, status);

    const order = await this.prisma.$transaction(async (tx) => {
      // Mise à jour conditionnelle : si un autre acteur a changé le statut
      // entre-temps, on n'écrase pas son changement.
      const { count } = await tx.order.updateMany({
        where: { id, status: existing.status },
        data: { status },
      });
      if (count === 0) {
        throw new BadRequestException(
          'This order was updated by someone else. Refresh and try again.',
        );
      }
      const updated = await tx.order.findUniqueOrThrow({
        where: { id },
        include: orderInclude,
      });

      if (status === OrderStatus.CANCELLED) {
        await tx.payment.updateMany({
          where: { orderId: id, status: PaymentStatus.PENDING },
          data: { status: PaymentStatus.CANCELLED },
        });

        return tx.order.findUniqueOrThrow({
          where: { id },
          include: orderInclude,
        });
      }

      return updated;
    });

    const statusLabel = ORDER_STATUS_LABELS_FR[status] ?? status;

    if (status !== OrderStatus.CANCELLED) {
      void this.notificationsService.notify(
        existing.userId,
        NotificationType.ORDER_STATUS,
        'Statut de votre commande',
        `Votre commande est maintenant : ${statusLabel}`,
        { orderId: id, status },
      );
    } else {
      void this.notificationsService.notify(
        existing.userId,
        NotificationType.ORDER_STATUS,
        'Commande annulée',
        'Votre commande a été annulée.',
        { orderId: id, status },
      );
    }

    if (status === OrderStatus.CANCELLED) {
      void this.mailService.sendNotification(
        existing.user?.email ?? '',
        'ORDER',
        'Commande annulée',
        'Votre commande a été annulée. Aucun montant n’a été encaissé.',
        { orderId: id },
      );
    } else {
      void this.mailService.sendNotification(
        existing.user?.email ?? '',
        'ORDER',
        `Commande : ${statusLabel}`,
        `Votre commande est passée au statut : ${statusLabel}.`,
        { orderId: id },
      );
    }

    return order;
  }

  async cancelByClient(id: string, currentUser: CurrentUser): Promise<Order> {
    const existing = await this.prisma.order.findUnique({
      where: { id },
      include: { delivery: true, user: true },
    });

    if (!existing) {
      throw new NotFoundException(`Order ${id} not found`);
    }

    if (
      existing.userId !== currentUser.id &&
      currentUser.role !== UserRole.ADMIN
    ) {
      throw new ForbiddenException('You cannot cancel this order');
    }

    if (existing.status === OrderStatus.CANCELLED) {
      throw new BadRequestException('This order is already cancelled');
    }

    const deliveryStarted =
      existing.delivery && existing.delivery.status !== DeliveryStatus.ASSIGNED;

    const CANCELLABLE_STATUSES: OrderStatus[] = [
      OrderStatus.PENDING,
      OrderStatus.CONFIRMED,
    ];

    const canCancel =
      CANCELLABLE_STATUSES.includes(existing.status) && !deliveryStarted;

    if (!canCancel) {
      const reason =
        existing.status === OrderStatus.DELIVERED
          ? 'This order has already been delivered'
          : 'This order can no longer be cancelled: the delivery is in progress';
      throw new BadRequestException(reason);
    }

    const order = await this.prisma.$transaction(async (tx) => {
      // Conditionnel : si le livreur a démarré entre-temps, on n'annule pas.
      const { count } = await tx.order.updateMany({
        where: { id, status: { in: CANCELLABLE_STATUSES } },
        data: { status: OrderStatus.CANCELLED },
      });
      if (count === 0) {
        throw new BadRequestException(
          'This order can no longer be cancelled: its status just changed',
        );
      }

      await tx.payment.updateMany({
        where: { orderId: id, status: PaymentStatus.PENDING },
        data: { status: PaymentStatus.CANCELLED },
      });

      await tx.notification.create({
        data: {
          userId: existing.userId,
          type: NotificationType.ORDER_STATUS,
          title: 'Commande annulée',
          message: 'Votre commande a été annulée',
        },
      });

      return tx.order.findUniqueOrThrow({
        where: { id },
        include: orderInclude,
      });
    });

    void this.mailService.sendNotification(
      existing.user?.email ?? '',
      'ORDER',
      'Commande annulée',
      'Votre commande a été annulée. Aucun montant n’a été encaissé.',
      { orderId: id },
    );

    return order;
  }

  remove(id: string): Promise<Order> {
    return this.prisma.order.delete({ where: { id } }).catch(() => {
      throw new NotFoundException(`Order ${id} not found`);
    });
  }

  private async resolveItems(
    restaurantId: string,
    items: CreateOrderItemInput[],
  ) {
    const itemIds = items.map((item) => item.menuItemId);
    const quantities = new Map(
      items.map((item) => [item.menuItemId, item.quantity]),
    );

    const menuItems = await this.prisma.menuItem.findMany({
      where: { id: { in: itemIds } },
    });

    if (menuItems.length !== itemIds.length) {
      throw new BadRequestException('One or more menu items do not exist');
    }

    // Les produits simples (Biso Market) n'appartiennent à aucun restaurant :
    // `restaurantId` doit être null. Certaines lignes historiques ont cependant
    // encore l'id du market rattaché, on les tolère tant que l'id correspond au
    // restaurant de la commande.
    const itemsOutsideRestaurant = menuItems.some((item) => {
      if (item.kind === MenuItemKind.SIMPLE_PRODUCT) {
        return item.restaurantId !== null && item.restaurantId !== restaurantId;
      }
      return item.restaurantId !== restaurantId;
    });
    if (itemsOutsideRestaurant) {
      throw new BadRequestException(
        'One or more items do not belong to this restaurant',
      );
    }

    const hasSimpleProducts = menuItems.some(
      (item) => item.kind === MenuItemKind.SIMPLE_PRODUCT,
    );
    const hasRestaurantDishes = menuItems.some(
      (item) => item.kind === MenuItemKind.RESTAURANT_DISH,
    );
    if (hasSimpleProducts && hasRestaurantDishes) {
      throw new BadRequestException(
        'Cannot mix restaurant dishes and simple products in one order',
      );
    }

    const unavailableItems = menuItems.filter((item) => !item.isAvailable);
    if (unavailableItems.length > 0) {
      throw new BadRequestException(
        `Item(s) unavailable: ${unavailableItems.map((i) => i.name).join(', ')}`,
      );
    }

    const total = menuItems.reduce(
      (sum, item) => sum + item.price * (quantities.get(item.id) ?? 1),
      0,
    );

    return { menuItems, totals: { total, quantities } };
  }
}
