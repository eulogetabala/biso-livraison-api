/**
 * Au-delà, la position n'est plus montrée du tout : elle ne dit plus rien de
 * l'endroit où se trouve le livreur.
 */
export const MAX_POSITION_AGE_SECONDS = 60 * 60;

/** Au-delà, un temps d'arrivée calculé depuis cette position serait trompeur. */
export const MAX_ROUTE_POSITION_AGE_SECONDS = 5 * 60;

/**
 * Âge d'une position, calculé côté serveur : l'horloge des téléphones peut être
 * déréglée, on ne s'y fie pas pour dire si une position est récente.
 */
export function positionAgeSeconds(updatedAt: Date): number {
  return Math.max(0, Math.round((Date.now() - updatedAt.getTime()) / 1000));
}

export function isPositionUsable(updatedAt: Date): boolean {
  return positionAgeSeconds(updatedAt) <= MAX_POSITION_AGE_SECONDS;
}
