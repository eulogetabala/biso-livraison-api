import { Prisma } from '@prisma/client';

/** Un compte supprimé est anonymisé : son téléphone devient `deleted:<id>`. */
export const DELETED_PHONE_PREFIX = 'deleted:';

export const NOT_DELETED: Prisma.UserWhereInput = {
  NOT: { phone: { startsWith: DELETED_PHONE_PREFIX } },
};
