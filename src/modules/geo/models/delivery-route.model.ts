import { Field, Float, Int, ObjectType } from '@nestjs/graphql';

@ObjectType()
export class RoutePointModel {
  @Field(() => Float)
  latitude: number;

  @Field(() => Float)
  longitude: number;
}

@ObjectType({
  description: 'Road route from the live driver position to the delivery point',
})
export class DeliveryRouteModel {
  @Field(() => [RoutePointModel])
  path: RoutePointModel[];

  @Field(() => Int, { description: 'Road distance to the next stop' })
  nextStopDistanceMeters: number;

  @Field(() => Int, { description: 'Travel time to the next stop' })
  nextStopDurationSeconds: number;

  @Field(() => Int, {
    nullable: true,
    description:
      'Travel time to the delivery point, pickup included. Null when that point is unknown',
  })
  arrivalDurationSeconds?: number;
}
