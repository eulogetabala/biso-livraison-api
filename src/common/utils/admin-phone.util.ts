import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { congoPhoneLookupVariants, normalizePhoneE164 } from './phone.util';

/**
 * Numéro saisi par un admin (livreur, partenaire) → format E.164 utilisé à la
 * connexion. Sans cela, « 06 564 42 10 » est enregistré brut et le titulaire ne
 * peut jamais se connecter. Refuse un numéro déjà pris, quel que soit son format.
 */
export async function resolveAdminPhone(
  prisma: PrismaService,
  rawPhone: string,
  current?: { id: string; phone: string },
): Promise<string> {
  const trimmed = rawPhone.trim();
  // Le formulaire renvoie toujours le numéro : inchangé et déjà international → rien à faire.
  if (current && trimmed === current.phone && trimmed.startsWith('+')) {
    return current.phone;
  }

  const phone = normalizePhoneE164(trimmed);
  if (!/^\+2420\d{8}$/.test(phone)) {
    throw new BadRequestException(
      'Numéro invalide. Saisissez 9 chiffres (ex. 06 XXX XX XX).',
    );
  }

  const existing = await prisma.user.findFirst({
    where: {
      phone: { in: congoPhoneLookupVariants(trimmed) },
      ...(current ? { id: { not: current.id } } : {}),
    },
    select: { role: true },
  });
  if (existing) {
    const owner = {
      CLIENT: 'client',
      DRIVER: 'livreur',
      PARTNER: 'partenaire',
      ADMIN: 'administrateur',
    }[existing.role];
    throw new BadRequestException(
      `Ce numéro est déjà utilisé par un compte ${owner}. Choisissez un autre numéro.`,
    );
  }

  return phone;
}
