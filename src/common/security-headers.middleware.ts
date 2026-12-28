import type { NextFunction, Request, Response } from 'express';

/**
 * En-têtes de sécurité « boring by default » pour une API JSON + images.
 * Équivalent ciblé de helmet, sans dépendance.
 *
 * - CSP stricte (`default-src 'none'`) : l'API ne sert aucune page ; une image
 *   piégée ouverte dans le navigateur ne peut exécuter aucun script.
 * - Swagger (/api/docs) et Apollo Sandbox (GET /graphql), disponibles hors
 *   prod uniquement, ont besoin de scripts : CSP relâchée sur ces chemins en dev.
 */
export function securityHeaders(isProduction: boolean) {
  return (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.removeHeader('X-Powered-By');

    const devTooling =
      !isProduction &&
      (req.path.startsWith('/api/docs') || req.path === '/graphql');
    if (!devTooling) {
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      );
    }

    if (isProduction) {
      res.setHeader(
        'Strict-Transport-Security',
        'max-age=31536000; includeSubDomains',
      );
    }
    next();
  };
}
