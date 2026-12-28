import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createE2eApp, uniquePhone } from '../helpers/app.helper';
import {
  expectGqlOk,
  getPhoneVerificationToken,
  gql,
  loginAs,
  registerUser,
} from '../helpers/graphql.helper';

/**
 * Non-régression des correctifs de l'audit de sécurité (déc. 2026).
 * Chaque bloc correspond à une faille corrigée.
 */
const DRIVER_PHONE = process.env.DRIVER_PHONE ?? '+242066000111';
const DRIVER_PASSWORD = process.env.DRIVER_PASSWORD ?? 'Driver123!';
const PARTNER_PHONE = process.env.PARTNER_PHONE ?? '+242067000111';
const PARTNER_PASSWORD = process.env.PARTNER_PASSWORD ?? 'Partner123!';

const PASSWORD = 'HardenPass123';

async function newClient(app: INestApplication, suffix: string) {
  const phone = uniquePhone(suffix);
  await registerUser(app, {
    phone,
    password: PASSWORD,
    firstName: 'Hard',
    lastName: `Client${suffix}`,
  });
  const token = await loginAs(app, phone, PASSWORD);
  return { phone, token };
}

async function tryLogin(
  app: INestApplication,
  phone: string,
  password: string,
) {
  try {
    return await loginAs(app, phone, password);
  } catch {
    return null;
  }
}

describe('Hardening — correctifs audit (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createE2eApp();
  });

  afterAll(async () => {
    await app.close();
  });

  describe('Colis — lecture limitée (IDOR)', () => {
    let parcelId: string;

    beforeAll(async () => {
      const sender = await newClient(app, '301');
      const created = await gql<{ createParcel: { id: string } }>(
        app,
        `mutation Create($input: CreateParcelInput!) {
          createParcel(input: $input) { id }
        }`,
        {
          input: {
            receiverName: 'Destinataire Test',
            receiverPhone: '+242069999999',
            receiverAddress: '12 rue du Test, Brazzaville',
          },
        },
        sender.token,
      );
      expectGqlOk(created);
      parcelId = created.data.createParcel.id;
    });

    const PARCEL_QUERY = `query Parcel($id: ID!) {
      parcel(id: $id) { id receiverPhone receiverAddress }
    }`;

    it('un autre client ne peut pas lire le colis', async () => {
      const other = await newClient(app, '302');
      const body = await gql(app, PARCEL_QUERY, { id: parcelId }, other.token);
      expect(body.errors?.length).toBeGreaterThan(0);
    });

    it('un partenaire ne peut pas lire le colis', async () => {
      const partner = await tryLogin(app, PARTNER_PHONE, PARTNER_PASSWORD);
      if (!partner) return console.warn('Skip: partenaire seed absent');
      const body = await gql(app, PARCEL_QUERY, { id: parcelId }, partner);
      expect(body.errors?.length).toBeGreaterThan(0);
    });

    it('un livreur NON assigné ne peut pas lire le colis', async () => {
      const driver = await tryLogin(app, DRIVER_PHONE, DRIVER_PASSWORD);
      if (!driver) return console.warn('Skip: livreur seed absent');
      const body = await gql(app, PARCEL_QUERY, { id: parcelId }, driver);
      expect(body.errors?.length).toBeGreaterThan(0);
    });
  });

  describe('Livreurs — pas de PII pour les clients', () => {
    it('availableDrivers : téléphone et email masqués pour un client', async () => {
      const client = await newClient(app, '311');
      const body = await gql<{
        availableDrivers: Array<{
          user: { phone: string; email: string | null } | null;
        }>;
      }>(
        app,
        `query { availableDrivers { user { phone email } } }`,
        undefined,
        client.token,
      );
      expectGqlOk(body);
      for (const d of body.data.availableDrivers) {
        expect(d.user?.phone ?? '').toBe('');
        expect(d.user?.email ?? null).toBeNull();
      }
    });
  });

  describe('Profil — changement de mot de passe / numéro', () => {
    const UPDATE = `mutation Update($input: UpdateProfileInput!) {
      updateProfile(input: $input) { id phone }
    }`;

    it('changer le mot de passe sans l’ancien → refusé', async () => {
      const client = await newClient(app, '321');
      const body = await gql(
        app,
        UPDATE,
        { input: { password: 'NewPass12345' } },
        client.token,
      );
      expect(body.errors?.length).toBeGreaterThan(0);
    });

    it('avec l’ancien → accepté, et l’ancien jeton est révoqué', async () => {
      const client = await newClient(app, '322');
      // iat est à la seconde : on s'assure que le changement est postérieur.
      await new Promise((r) => setTimeout(r, 1100));
      const body = await gql(
        app,
        UPDATE,
        { input: { password: 'NewPass12345', currentPassword: PASSWORD } },
        client.token,
      );
      expectGqlOk(body);

      const me = await gql(app, `query { me { id } }`, undefined, client.token);
      expect(me.errors?.length).toBeGreaterThan(0);

      expect(await tryLogin(app, client.phone, 'NewPass12345')).toBeTruthy();
    });

    it('changer de numéro sans vérification OTP → refusé', async () => {
      const client = await newClient(app, '323');
      const body = await gql(
        app,
        UPDATE,
        { input: { phone: uniquePhone('324') } },
        client.token,
      );
      expect(body.errors?.length).toBeGreaterThan(0);
    });

    it('changer de numéro avec le jeton OTP du nouveau numéro → accepté', async () => {
      const client = await newClient(app, '325');
      const newPhone = uniquePhone('326');
      const token = await getPhoneVerificationToken(app, newPhone);
      const body = await gql<{ updateProfile: { phone: string } }>(
        app,
        UPDATE,
        { input: { phone: newPhone, phoneVerificationToken: token } },
        client.token,
      );
      expectGqlOk(body);
      expect(body.data.updateProfile.phone).toBe(newPhone);
    });

    it('avatarUrl javascript: → refusé', async () => {
      const client = await newClient(app, '327');
      const body = await gql(
        app,
        UPDATE,
        { input: { avatarUrl: 'javascript:alert(1)' } },
        client.token,
      );
      expect(body.errors?.length).toBeGreaterThan(0);
    });
  });

  describe('Réinitialisation du mot de passe', () => {
    it('révoque les jetons existants', async () => {
      const client = await newClient(app, '331');
      await new Promise((r) => setTimeout(r, 1100));

      const requested = await gql<{ requestOtp: { devCode: string } }>(
        app,
        `mutation R($input: RequestOtpInput!) { requestOtp(input: $input) { devCode } }`,
        { input: { phone: client.phone } },
      );
      expectGqlOk(requested);
      const reset = await gql(
        app,
        `mutation Reset($input: ResetPasswordInput!) { resetPassword(input: $input) }`,
        {
          input: {
            phone: client.phone,
            code: requested.data.requestOtp.devCode,
            password: 'ResetPass12345',
          },
        },
      );
      expectGqlOk(reset);

      const me = await gql(app, `query { me { id } }`, undefined, client.token);
      expect(me.errors?.length).toBeGreaterThan(0);
    });

    it('le code universel 123456 est refusé (ALLOW_TEST_OTP=false)', async () => {
      const client = await newClient(app, '332');
      await gql(
        app,
        `mutation R($input: RequestOtpInput!) { requestOtp(input: $input) { phone } }`,
        { input: { phone: client.phone } },
      );
      const reset = await gql(
        app,
        `mutation Reset($input: ResetPasswordInput!) { resetPassword(input: $input) }`,
        {
          input: {
            phone: client.phone,
            code: '123456',
            password: 'Hacked12345',
          },
        },
      );
      // Le vrai code est aléatoire : 123456 ne doit passer que par hasard (1/900000).
      expect(reset.errors?.length).toBeGreaterThan(0);
    });
  });

  describe('Suppression de compte', () => {
    it('anonymise le compte et bloque la connexion', async () => {
      const client = await newClient(app, '341');
      const body = await gql<{
        deleteMyAccount: {
          firstName: string;
          phone: string;
          email: string | null;
        };
      }>(
        app,
        `mutation { deleteMyAccount { firstName phone email } }`,
        undefined,
        client.token,
      );
      expectGqlOk(body);
      expect(body.data.deleteMyAccount.phone).not.toBe(client.phone);
      expect(body.data.deleteMyAccount.email).toBeNull();

      expect(await tryLogin(app, client.phone, PASSWORD)).toBeNull();

      // Le numéro est libéré : on peut se réinscrire avec.
      await registerUser(app, {
        phone: client.phone,
        password: PASSWORD,
        firstName: 'Re',
        lastName: 'Inscrit',
      });
    });
  });

  describe('Uploads — signature réelle du fichier', () => {
    it('un HTML déclaré image/png est refusé', async () => {
      const client = await newClient(app, '351');
      await request(app.getHttpServer())
        .post('/uploads/image')
        .set('Authorization', `Bearer ${client.token}`)
        .attach('file', Buffer.from('<html><script>alert(1)</script></html>'), {
          filename: 'evil.png',
          contentType: 'image/png',
        })
        .expect(400);
    });
  });
});
