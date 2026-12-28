import { Field, Float, InputType } from '@nestjs/graphql';
import {
  IsLatitude,
  IsLongitude,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';

@InputType()
export class CreateParcelInput {
  @Field()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  receiverName: string;

  @Field()
  @IsString()
  @IsNotEmpty()
  @Matches(/^\+?[0-9\s.-]{6,20}$/, {
    message: 'receiverPhone must be a valid phone number',
  })
  receiverPhone: string;

  @Field()
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  receiverAddress: string;

  @Field(() => Float, { nullable: true })
  @IsOptional()
  @IsNumber()
  @IsLatitude({ message: 'receiverLatitude must be between -90 and 90' })
  receiverLatitude?: number;

  @Field(() => Float, { nullable: true })
  @IsOptional()
  @IsNumber()
  @IsLongitude({ message: 'receiverLongitude must be between -180 and 180' })
  receiverLongitude?: number;

  @Field({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  pickupAddress?: string;

  @Field(() => Float, { nullable: true })
  @IsOptional()
  @IsNumber()
  @IsLatitude({ message: 'pickupLatitude must be between -90 and 90' })
  pickupLatitude?: number;

  @Field(() => Float, { nullable: true })
  @IsOptional()
  @IsNumber()
  @IsLongitude({ message: 'pickupLongitude must be between -180 and 180' })
  pickupLongitude?: number;

  @Field({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @Field(() => Float, { nullable: true })
  @IsOptional()
  @IsNumber()
  @Min(0)
  weight?: number;
}
