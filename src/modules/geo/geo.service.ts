import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DeliveryStatus, DriverLocation } from '@prisma/client';
import {
  isPositionUsable,
  MAX_ROUTE_POSITION_AGE_SECONDS,
  positionAgeSeconds,
} from '../../common/utils/gps-freshness.util';
import { PrismaService } from '../../prisma/prisma.service';
import { DeliveryRouteModel } from './models/delivery-route.model';
import { GeoPoint, RoutingService } from './routing.service';
import { UpdateDriverLocationInput } from './dto/update-driver-location.input';
import { CurrentUser } from '../auth/decorators/current-user.decorator';

const ACTIVE_DELIVERY_STATUSES: DeliveryStatus[] = [
  DeliveryStatus.ASSIGNED,
  DeliveryStatus.PICKED_UP,
  DeliveryStatus.IN_TRANSIT,
];

function toPoint(
  latitude?: number | null,
  longitude?: number | null,
): GeoPoint | null {
  return latitude != null && longitude != null ? { latitude, longitude } : null;
}

@Injectable()
export class GeoService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly routingService: RoutingService,
  ) {}

  async upsertLocation(
    driverId: string,
    input: UpdateDriverLocationInput,
  ): Promise<DriverLocation> {
    if (input.deliveryId) {
      const owned = await this.prisma.delivery.count({
        where: { id: input.deliveryId, driverId },
      });
      if (!owned) {
        throw new ForbiddenException('This delivery is not assigned to you');
      }
    }

    return this.prisma.driverLocation.upsert({
      where: { driverId },
      update: {
        latitude: input.latitude,
        longitude: input.longitude,
        deliveryId: input.deliveryId ?? null,
      },
      create: {
        driverId,
        latitude: input.latitude,
        longitude: input.longitude,
        deliveryId: input.deliveryId,
      },
    });
  }

  async getLocation(driverId: string): Promise<DriverLocation> {
    const location = await this.prisma.driverLocation.findUnique({
      where: { driverId },
    });

    if (!location) {
      throw new NotFoundException(
        `No location recorded for driver ${driverId}`,
      );
    }

    return location;
  }

  async trackDelivery(orderId: string, currentUser: CurrentUser) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: { userId: true },
    });

    if (!order) {
      throw new NotFoundException(`Order ${orderId} not found`);
    }

    if (order.userId !== currentUser.id && currentUser.role !== 'ADMIN') {
      throw new ForbiddenException('You cannot track this order');
    }

    const delivery = await this.prisma.delivery.findUnique({
      where: { orderId },
      select: { driverId: true, status: true },
    });

    if (!delivery?.driverId) {
      throw new NotFoundException(`No driver assigned to order ${orderId} yet`);
    }

    // Vie privée du livreur : sa position n'est partagée que pendant la course.
    if (
      currentUser.role !== 'ADMIN' &&
      !ACTIVE_DELIVERY_STATUSES.includes(delivery.status)
    ) {
      throw new ForbiddenException('Live tracking is only available during the delivery');
    }

    const location = await this.getLocation(delivery.driverId);
    if (!isPositionUsable(location.updatedAt)) {
      throw new NotFoundException('No recent GPS position for this driver');
    }
    return location;
  }

  /** Itinéraire livreur → (retrait) → client, depuis la position GPS actuelle. */
  async getDeliveryRoute(
    deliveryId: string,
    currentUser: CurrentUser,
    onGoogleMap = false,
  ): Promise<DeliveryRouteModel | null> {
    const delivery = await this.prisma.delivery.findUnique({
      where: { id: deliveryId },
      include: {
        order: { include: { restaurant: true } },
        parcel: true,
        driver: { select: { driverLocation: true } },
      },
    });

    const allowed =
      delivery &&
      (currentUser.role === 'ADMIN' ||
        delivery.driverId === currentUser.id ||
        delivery.order?.userId === currentUser.id ||
        delivery.parcel?.senderId === currentUser.id);
    // Même réponse dans les deux cas : ne révèle pas l'existence d'une course.
    if (!allowed) {
      throw new NotFoundException('Delivery not found');
    }

    if (!ACTIVE_DELIVERY_STATUSES.includes(delivery.status)) return null;

    const location = delivery.driver.driverLocation;
    if (
      !location ||
      positionAgeSeconds(location.updatedAt) > MAX_ROUTE_POSITION_AGE_SECONDS
    ) {
      return null;
    }

    const { order, parcel } = delivery;
    const pickup = order
      ? toPoint(order.restaurant.latitude, order.restaurant.longitude)
      : toPoint(parcel?.pickupLatitude, parcel?.pickupLongitude);
    const destination = order
      ? toPoint(order.deliveryLatitude, order.deliveryLongitude)
      : toPoint(parcel?.receiverLatitude, parcel?.receiverLongitude);

    const beforePickup = delivery.status === DeliveryStatus.ASSIGNED;
    const stops = beforePickup ? [pickup, destination] : [destination];
    // Prochaine étape inconnue : pas d'itinéraire qui la sauterait en silence.
    if (!stops[0]) return null;

    const legs = await this.routingService.getRoute(
      `${delivery.id}:${delivery.driverId}:${beforePickup ? 'pickup' : 'dropoff'}`,
      { latitude: location.latitude, longitude: location.longitude },
      stops.filter((stop): stop is GeoPoint => stop != null),
      onGoogleMap,
    );
    if (!legs) return null;

    return {
      path: legs.flatMap((leg) => leg.path),
      nextStopDistanceMeters: legs[0].distanceMeters,
      nextStopDurationSeconds: legs[0].durationSeconds,
      arrivalDurationSeconds: destination
        ? legs.reduce((sum, leg) => sum + leg.durationSeconds, 0)
        : undefined,
    };
  }

  getAllLocations(): Promise<DriverLocation[]> {
    return this.prisma.driverLocation.findMany({
      orderBy: { updatedAt: 'desc' },
    });
  }

  async getActiveDeliveriesTracking() {
    const deliveries = await this.prisma.delivery.findMany({
      where: { status: { in: ACTIVE_DELIVERY_STATUSES } },
      include: {
        order: {
          include: {
            user: true,
            restaurant: true,
          },
        },
        parcel: {
          include: {
            sender: true,
          },
        },
        driver: true,
      },
      orderBy: { updatedAt: 'desc' },
    });

    const driverIds = deliveries.map((d) => d.driverId);
    const locations = await this.prisma.driverLocation.findMany({
      where: { driverId: { in: driverIds } },
    });
    const locationByDriver = new Map(
      locations
        .filter((l) => isPositionUsable(l.updatedAt))
        .map((l) => [l.driverId, l]),
    );

    return deliveries.map((delivery) => {
      const loc = locationByDriver.get(delivery.driverId);
      if (delivery.parcel) {
        return {
          deliveryId: delivery.id,
          orderId: delivery.orderId ?? delivery.parcelId!,
          parcelId: delivery.parcelId ?? undefined,
          deliveryStatus: delivery.status,
          orderStatus: delivery.order?.status,
          driverId: delivery.driverId,
          driverFirstName: delivery.driver.firstName,
          driverLastName: delivery.driver.lastName,
          driverPhone: delivery.driver.phone,
          driverLatitude: loc?.latitude,
          driverLongitude: loc?.longitude,
          locationUpdatedAt: loc?.updatedAt,
          locationAgeSeconds: loc ? positionAgeSeconds(loc.updatedAt) : undefined,
          restaurantName: 'Expédition colis',
          restaurantLatitude: delivery.parcel.pickupLatitude ?? undefined,
          restaurantLongitude: delivery.parcel.pickupLongitude ?? undefined,
          deliveryAddress: delivery.parcel.receiverAddress,
          // L'adresse du destinataire contient déjà la ville.
          deliveryCity: '',
          deliveryLatitude: delivery.parcel.receiverLatitude ?? undefined,
          deliveryLongitude: delivery.parcel.receiverLongitude ?? undefined,
          clientFirstName: delivery.parcel.sender.firstName,
          clientLastName: delivery.parcel.sender.lastName,
        };
      }

      return {
        deliveryId: delivery.id,
        orderId: delivery.orderId!,
        parcelId: undefined,
        deliveryStatus: delivery.status,
        orderStatus: delivery.order!.status,
        driverId: delivery.driverId,
        driverFirstName: delivery.driver.firstName,
        driverLastName: delivery.driver.lastName,
        driverPhone: delivery.driver.phone,
        driverLatitude: loc?.latitude,
        driverLongitude: loc?.longitude,
        locationUpdatedAt: loc?.updatedAt,
        locationAgeSeconds: loc ? positionAgeSeconds(loc.updatedAt) : undefined,
        restaurantName: delivery.order!.restaurant.name,
        restaurantLatitude: delivery.order!.restaurant.latitude ?? undefined,
        restaurantLongitude: delivery.order!.restaurant.longitude ?? undefined,
        deliveryAddress: delivery.order!.deliveryAddress,
        deliveryCity: delivery.order!.deliveryCity,
        deliveryLatitude: delivery.order!.deliveryLatitude ?? undefined,
        deliveryLongitude: delivery.order!.deliveryLongitude ?? undefined,
        clientFirstName: delivery.order!.user.firstName,
        clientLastName: delivery.order!.user.lastName,
      };
    });
  }
}
