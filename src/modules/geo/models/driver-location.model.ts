import { Field, Float, ID, Int, ObjectType } from '@nestjs/graphql';

@ObjectType()
export class DriverLocationModel {
  @Field(() => ID)
  id: string;

  @Field(() => ID)
  driverId: string;

  @Field(() => Float)
  latitude: number;

  @Field(() => Float)
  longitude: number;

  @Field(() => ID, { nullable: true })
  deliveryId?: string;

  @Field()
  updatedAt: Date;

  @Field(() => Int, {
    description: 'Seconds since this GPS position was received',
  })
  ageSeconds?: number;
}
