/**
 * Environnement des tests e2e — chargé AVANT l'app (setupFiles).
 *
 * dotenv ne remplace jamais une variable déjà définie : en les fixant ici à
 * vide, on garantit que les tests n'utilisent JAMAIS Twilio (pas de vrais SMS
 * facturés) ni SMTP. L'OTP passe alors par le fallback local qui renvoie
 * `devCode` hors production.
 */
for (const key of [
  'TWILIO_ACCOUNT_SID',
  'TWILIO_AUTH_TOKEN',
  'TWILIO_VERIFY_SERVICE_SID',
  'TWILIO_FROM_NUMBER',
  'SMTP_HOST',
  'SMTP_USER',
  'SMTP_PASS',
  // Uploads sur disque local en test (pas d'envoi vers Cloudinary).
  'CLOUDINARY_CLOUD_NAME',
  'CLOUDINARY_API_KEY',
  'CLOUDINARY_API_SECRET',
]) {
  process.env[key] = '';
}
process.env.NODE_ENV = 'test';
process.env.ALLOW_TEST_OTP = 'false';
// Les tests enchaînent beaucoup d'appels depuis la même IP.
process.env.DISABLE_THROTTLE = 'true';
