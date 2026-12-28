import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PrismaModule } from '../../prisma/prisma.module';
import { SmsModule } from '../sms/sms.module';
import { OtpService } from './otp.service';
import { OtpResolver } from './otp.resolver';
import { PhoneVerificationService } from './phone-verification.service';

@Module({
  // Secret fourni à chaque sign/verify par PhoneVerificationService.
  imports: [SmsModule, PrismaModule, JwtModule.register({})],
  providers: [OtpService, OtpResolver, PhoneVerificationService],
  exports: [OtpService, PhoneVerificationService],
})
export class OtpModule {}
