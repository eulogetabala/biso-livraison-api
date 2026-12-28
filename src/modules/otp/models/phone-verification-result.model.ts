import { Field, Int, ObjectType } from '@nestjs/graphql';

@ObjectType()
export class PhoneVerificationResult {
  /** Numéro vérifié, normalisé au format E.164 (+24206XXXXXXX). */
  @Field()
  phone: string;

  /** Jeton à transmettre à `createUser` / `updateProfile` (changement de numéro). */
  @Field()
  verificationToken: string;

  /** Durée de validité du jeton, en secondes. */
  @Field(() => Int)
  expiresIn: number;
}
