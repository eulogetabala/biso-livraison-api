#!/bin/sh
# Applique les migrations versionnées (remplace `prisma db push`).
#
# Première exécution sur une base créée autrefois par `db push` (pas de table
# _prisma_migrations → erreur P3005) : on marque la migration de départ 0_init
# comme déjà appliquée (elle décrit exactement ce schéma), puis on applique
# les suivantes. Les exécutions ultérieures font un simple `migrate deploy`.
set -u

out=$(npx prisma migrate deploy 2>&1)
status=$?
echo "$out"
[ $status -eq 0 ] && exit 0

if echo "$out" | grep -q "P3005"; then
  echo "→ Base existante sans historique de migrations : baseline 0_init"
  npx prisma migrate resolve --applied 0_init || exit 1
  npx prisma migrate deploy
  exit $?
fi

exit $status
