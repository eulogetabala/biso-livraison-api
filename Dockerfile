# ── Build ─────────────────────────────────────────────────────────────
FROM node:22-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma

RUN npm ci

COPY . .

RUN npx prisma generate && npm run build

# ── Production ────────────────────────────────────────────────────────
FROM node:22-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production

COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma

RUN npm ci --omit=dev && npx prisma generate

COPY --from=builder /app/dist ./dist

RUN mkdir -p public/uploads /var/data/uploads

EXPOSE 3001

COPY scripts/migrate-deploy.sh ./scripts/migrate-deploy.sh

# Migrations versionnées (prisma/migrations) puis démarrage
CMD ["sh", "-c", "sh scripts/migrate-deploy.sh && node dist/main.js"]
