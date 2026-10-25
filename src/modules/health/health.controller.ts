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
      service: 'biso-livraison-api',
      version: process.env.npm_package_version ?? '0.0.1',
      timestamp: new Date().toISOString(),
      database,
    };
  }

  @Get()
  @ApiOperation({
    summary: 'Liveness (load balancer)',
    description:
      'Toujours HTTP 200 si le process Nest écoute — même si Postgres est down ' +
      '(`status: degraded`). Requis par Render free : un 503 ici bloque le réveil ' +
      'sur l’écran « APPLICATION LOADING ».',
  })
  @ApiOkResponse({ type: HealthResponseDto })
  async check(): Promise<HealthResponseDto> {
    return this.probe();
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
