import { Field, InputType } from '@nestjs/graphql';
import {
  IsEmail,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

@InputType()
export class UpdateProfileInput {
  @Field({ nullable: true })
  @IsOptional()
  @IsEmail()
  email?: string;

  @Field({ nullable: true })
  @IsOptional()
  @IsString()
  @MinLength(6)
  @MaxLength(72)
  password?: string;

  /** Obligatoire pour changer de mot de passe. */
  @Field({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(72)
  currentPassword?: string;

  @Field({ nullable: true })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  firstName?: string;

  @Field({ nullable: true })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  lastName?: string;

  @Field({ nullable: true })
  @IsOptional()
  @IsString()
  @Matches(/^\+?[0-9\s.-]{6,20}$/, {
    message: 'phone must be a valid phone number',
  })
  phone?: string;

  /** Jeton `verifyPhone` du NOUVEAU numéro, obligatoire pour en changer. */
  @Field({ nullable: true })
  @IsOptional()
  @IsString()
  phoneVerificationToken?: string;

  @Field({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  @Matches(/^(https?:\/\/|\/uploads\/)/, {
    message: 'avatarUrl must be an http(s) URL or an uploaded file path',
  })
  avatarUrl?: string;
}
