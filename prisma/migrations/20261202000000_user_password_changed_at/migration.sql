-- AlterTable
-- IF NOT EXISTS : sans effet sur une base où `db push` a déjà ajouté la colonne.
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "passwordChangedAt" TIMESTAMP(3);
