-- Points GPS réels d'un colis (ramassage et remise). Colonnes facultatives :
-- les colis existants restent sans coordonnées plutôt qu'avec un point inventé.
ALTER TABLE "Parcel"
  ADD COLUMN IF NOT EXISTS "pickupAddress" TEXT,
  ADD COLUMN IF NOT EXISTS "pickupLatitude" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "pickupLongitude" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "receiverLatitude" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "receiverLongitude" DOUBLE PRECISION;
