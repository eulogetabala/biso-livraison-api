import {
  Controller,
  Get,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { PrismaService } from '../../prisma/prisma.service';
import { SKIP_ALL_THROTTLES } from '../../common/constants/throttle.constants';
import { HealthResponseDto } from './dto/health-response.dto';

@ApiTags('Health')
@Controller('health')
@SkipThrottle(SKIP_ALL_THROTTLES)
export class HealthController {
  private readonly logger = new Logger(HealthController.name);

  constructor(private readonly prisma: PrismaService) {}

  private info() {
    return {
      service: 'biso-livraison-api',
      version: process.env.npm_package_version ?? '0.0.1',
      timestamp: new Date().toISOString(),
    };
  }

  private async probe(): Promise<HealthResponseDto> {
    let database: HealthResponseDto['database'] = 'ok';

    try {
      await this.prisma.ping();
    } catch (error) {
      database = 'down';
      this.logger.error(
        `Health check: base de données injoignable — ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    return {
      status: database === 'ok' ? 'ok' : 'degraded',
      ...this.info(),
      database,
    };
  }

  @Get()
  @ApiOperation({
    summary: 'Liveness (load balancer)',
    description:
      'HTTP 200 si le process Nest écoute. N’interroge volontairement pas Postgres : ' +
      'Render appelle cette route en continu, ce qui empêcherait la base Neon de se ' +
      'mettre en veille et épuiserait son quota. Pour tester la base : /health/ready.',
  })
  @ApiOkResponse({ type: HealthResponseDto })
  check(): HealthResponseDto {
    return { status: 'ok', ...this.info() };
  }

  @Get('ready')
  @ApiOperation({
    summary: 'Readiness (base obligatoire)',
    description:
      'HTTP 200 seulement si Postgres répond. Utiliser pour CI / monitoring profond.',
  })
  @ApiOkResponse({ type: HealthResponseDto })
  async ready(): Promise<HealthResponseDto> {
    const payload = await this.probe();
    if (payload.database !== 'ok') {
      throw new ServiceUnavailableException(payload);
    }
    return payload;
  }
}
