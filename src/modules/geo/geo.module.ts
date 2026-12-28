import { Module } from '@nestjs/common';
import { GeoService } from './geo.service';
import { RoutingService } from './routing.service';
import { GeoResolver } from './geo.resolver';
import { AuthModule } from '../auth/auth.module';

@Module({
  imports: [AuthModule],
  providers: [GeoService, RoutingService, GeoResolver],
  exports: [GeoService],
})
export class GeoModule {}
