/**
 * Montants en francs CFA (XAF) : pas de sous-unité, donc jamais de décimales.
 * Ex. 2500 → « 2 500 FCFA » (espace insécable fine, comme les apps).
 */
export function formatFcfa(amount: number): string {
  const rounded = Math.round(amount);
  return `${rounded.toLocaleString('fr-FR')} FCFA`;
}
