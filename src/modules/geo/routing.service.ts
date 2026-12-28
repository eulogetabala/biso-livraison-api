import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export type GeoPoint = { latitude: number; longitude: number };

export type RouteLeg = {
  /** Tracé suivant les rues. */
  path: GeoPoint[];
  distanceMeters: number;
  durationSeconds: number;
};

type LineString = { coordinates: Array<[number, number]> };

type OsrmResponse = {
  code: string;
  routes?: Array<{
    legs: Array<{
      distance: number;
      duration: number;
      steps: Array<{ geometry: LineString }>;
    }>;
  }>;
};

type GoogleResponse = {
  routes?: Array<{
    legs: Array<{
      distanceMeters?: number;
      duration: string;
      polyline: { geoJsonLinestring: LineString };
    }>;
  }>;
};

type CacheEntry = { at: number; legs: Promise<RouteLeg[] | null> };

/**
 * Chaque calcul Google est facturé : un itinéraire sert 2 minutes, raccourci au
 * fur et à mesure de l'avancée du livreur.
 */
const CACHE_TTL_MS = 120_000;
/** Un livreur qui change de route déclenche un nouveau calcul, mais pas plus souvent. */
const MIN_RECOMPUTE_MS = 30_000;
const OFF_ROUTE_METERS = 200;
const CACHE_MAX = 500;
const TIMEOUT_MS = 5_000;

const GOOGLE_URL = 'https://routes.googleapis.com/directions/v2:computeRoutes';
const GOOGLE_FIELDS =
  'routes.legs.distanceMeters,routes.legs.duration,routes.legs.polyline.geoJsonLinestring';

/**
 * Itinéraires routiers : Google Routes (trafic réel), sinon un serveur OSRM.
 * Seules des coordonnées sont envoyées, jamais l'identité des personnes.
 */
@Injectable()
export class RoutingService {
  private readonly logger = new Logger(RoutingService.name);
  private readonly googleKey: string;
  private readonly osrmUrl: string;
  private readonly osrmDurationFactor: number;
  private readonly cache = new Map<string, CacheEntry>();

  constructor(config: ConfigService) {
    this.googleKey = config.get<string>('routing.googleApiKey') ?? '';
    this.osrmUrl = config.get<string>('routing.osrmUrl') ?? '';
    this.osrmDurationFactor =
      config.get<number>('routing.osrmDurationFactor') ?? 1;
    if (!this.googleKey && !this.osrmUrl) {
      this.logger.warn(
        'GOOGLE_ROUTES_API_KEY et ROUTING_URL absents : ni itinéraire ni temps estimé dans les apps.',
      );
    }
  }

  /**
   * Itinéraire depuis `from` en passant par `stops`, un tronçon par étape.
   * `null` si aucun n'est disponible : on n'invente pas de tracé.
   *
   * `onGoogleMap` : les conditions d'utilisation de Google interdisent
   * d'afficher ses itinéraires sur une autre carte que la sienne.
   */
  async getRoute(
    tripKey: string,
    from: GeoPoint,
    stops: GeoPoint[],
    onGoogleMap: boolean,
  ): Promise<RouteLeg[] | null> {
    if (stops.length === 0) return null;
    const useGoogle = onGoogleMap && !!this.googleKey;
    if (!useGoogle && !this.osrmUrl) return null;

    const key = `${tripKey}:${useGoogle ? 'google' : 'osrm'}`;
    const entry = this.cache.get(key);
    if (entry && Date.now() - entry.at < CACHE_TTL_MS) {
      const legs = await entry.legs;
      if (!legs) return null;
      const progress = advance(legs, from);
      if (
        progress.offRouteMeters <= OFF_ROUTE_METERS ||
        Date.now() - entry.at < MIN_RECOMPUTE_MS
      ) {
        return progress.legs;
      }
    }

    // Une autre requête a pu relancer le calcul pendant l'attente ci-dessus.
    const latest = this.cache.get(key);
    if (latest && latest !== entry) {
      const legs = await latest.legs;
      return legs && advance(legs, from).legs;
    }

    const legs = this.compute([from, ...stops], useGoogle);
    this.cache.delete(key);
    this.cache.set(key, { at: Date.now(), legs });
    if (this.cache.size > CACHE_MAX) {
      this.cache.delete(this.cache.keys().next().value as string);
    }
    return legs;
  }

  private async compute(
    points: GeoPoint[],
    useGoogle: boolean,
  ): Promise<RouteLeg[] | null> {
    if (useGoogle) {
      const legs = await this.attempt('Google Routes', () =>
        this.fetchGoogle(points),
      );
      if (legs) return legs;
    }
    if (!this.osrmUrl) return null;
    return this.attempt('OSRM', () => this.fetchOsrm(points));
  }

  private async attempt(
    name: string,
    job: () => Promise<RouteLeg[] | null>,
  ): Promise<RouteLeg[] | null> {
    try {
      return await job();
    } catch (error) {
      this.logger.warn(
        `${name} indisponible : ${error instanceof Error ? error.message : 'erreur'}`,
      );
      return null;
    }
  }

  private async fetchGoogle(points: GeoPoint[]): Promise<RouteLeg[] | null> {
    const waypoints = points.map((point) => ({ location: { latLng: point } }));
    const response = await fetch(GOOGLE_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': this.googleKey,
        'X-Goog-FieldMask': GOOGLE_FIELDS,
      },
      body: JSON.stringify({
        origin: waypoints[0],
        destination: waypoints[waypoints.length - 1],
        intermediates: waypoints.slice(1, -1),
        travelMode: 'DRIVE',
        routingPreference: 'TRAFFIC_AWARE',
        polylineQuality: 'HIGH_QUALITY',
        polylineEncoding: 'GEO_JSON_LINESTRING',
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      // 403 : clé refusée ou API non activée. 429 : quota atteint.
      throw new Error(`HTTP ${response.status}`);
    }

    const legs = ((await response.json()) as GoogleResponse).routes?.[0]?.legs;
    if (!legs?.length) return null;
    return legs.map((leg) => ({
      path: toPath(leg.polyline.geoJsonLinestring),
      // Google omet les champs à zéro.
      distanceMeters: leg.distanceMeters ?? 0,
      durationSeconds: Math.round(parseFloat(leg.duration)),
    }));
  }

  private async fetchOsrm(points: GeoPoint[]): Promise<RouteLeg[] | null> {
    const coordinates = points
      .map((p) => `${p.longitude},${p.latitude}`)
      .join(';');
    const response = await fetch(
      `${this.osrmUrl}/route/v1/driving/${coordinates}?overview=false&steps=true&geometries=geojson`,
      { signal: AbortSignal.timeout(TIMEOUT_MS) },
    );
    const body = (await response.json()) as OsrmResponse;
    const legs = body.routes?.[0]?.legs;
    if (body.code !== 'Ok' || !legs?.length) return null;
    return legs.map((leg) => ({
      path: leg.steps.flatMap((step) => toPath(step.geometry)),
      distanceMeters: Math.round(leg.distance),
      durationSeconds: Math.round(leg.duration * this.osrmDurationFactor),
    }));
  }
}

function toPath(line: LineString): GeoPoint[] {
  return line.coordinates.map(([longitude, latitude]) => ({
    latitude,
    longitude,
  }));
}

/** Distance en mètres, suffisante à l'échelle d'une ville. */
function metersBetween(a: GeoPoint, b: GeoPoint): number {
  const dLat = (a.latitude - b.latitude) * 111_320;
  const dLng =
    (a.longitude - b.longitude) *
    111_320 *
    Math.cos((a.latitude * Math.PI) / 180);
  return Math.hypot(dLat, dLng);
}

function pathMeters(path: GeoPoint[]): number {
  let total = 0;
  for (let i = 1; i < path.length; i += 1) {
    total += metersBetween(path[i - 1], path[i]);
  }
  return total;
}

/** Projette `point` sur le segment [a, b]. */
function project(point: GeoPoint, a: GeoPoint, b: GeoPoint): GeoPoint {
  const scale = Math.cos((a.latitude * Math.PI) / 180);
  const dx = (b.longitude - a.longitude) * scale;
  const dy = b.latitude - a.latitude;
  const length2 = dx * dx + dy * dy;
  if (length2 === 0) return a;
  const t = Math.max(
    0,
    Math.min(
      1,
      ((point.longitude - a.longitude) * scale * dx +
        (point.latitude - a.latitude) * dy) /
        length2,
    ),
  );
  return {
    latitude: a.latitude + t * (b.latitude - a.latitude),
    longitude: a.longitude + t * (b.longitude - a.longitude),
  };
}

/**
 * Retire du premier tronçon la partie déjà parcourue, et réduit distance et
 * durée d'autant. Les tronçons suivants ne changent pas.
 */
export function advance(
  legs: RouteLeg[],
  from: GeoPoint,
): { legs: RouteLeg[]; offRouteMeters: number } {
  const [first, ...rest] = legs;
  if (first.path.length < 2) return { legs, offRouteMeters: 0 };

  let offRouteMeters = Infinity;
  let segment = 1;
  let nearest = first.path[0];
  for (let i = 1; i < first.path.length; i += 1) {
    const candidate = project(from, first.path[i - 1], first.path[i]);
    const distance = metersBetween(from, candidate);
    if (distance < offRouteMeters) {
      offRouteMeters = distance;
      segment = i;
      nearest = candidate;
    }
  }

  const path = [nearest, ...first.path.slice(segment)];
  const total = pathMeters(first.path);
  const ratio = total > 0 ? Math.min(1, pathMeters(path) / total) : 1;
  return {
    offRouteMeters,
    legs: [
      {
        path,
        distanceMeters: Math.round(first.distanceMeters * ratio),
        durationSeconds: Math.round(first.durationSeconds * ratio),
      },
      ...rest,
    ],
  };
}
