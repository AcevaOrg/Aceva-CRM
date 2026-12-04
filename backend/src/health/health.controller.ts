import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiServiceUnavailableResponse, ApiTags } from '@nestjs/swagger';
import type { HealthResponse } from '@aceva/contracts';
import type { Response } from 'express';
import { Public } from '../access/decorators';
import { PrismaService } from '../prisma/prisma.service';

const API_VERSION = '0.1.0';

@ApiTags('health')
@Public()
@Controller('health')
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @ApiOperation({ summary: 'Is the API running, and can it reach PostgreSQL?' })
  @ApiOkResponse({
    description: 'status "ok" when the database answers.',
    schema: {
      example: { status: 'ok', database: 'up', time: '2026-11-10T10:00:00.000Z', version: API_VERSION },
    },
  })
  @ApiServiceUnavailableResponse({ description: 'Status 503 with status "degraded" (database "down") when the database does not answer.' })
  async check(@Res({ passthrough: true }) response: Response): Promise<HealthResponse> {
    let database: HealthResponse['database'] = 'up';
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      database = 'down';
      // 503, not 200: an outside uptime monitor judges by the status code alone, and a 200 would hide a dead database.
      response.status(HttpStatus.SERVICE_UNAVAILABLE);
    }
    return {
      status: database === 'up' ? 'ok' : 'degraded',
      database,
      time: new Date().toISOString(),
      version: API_VERSION,
    };
  }
}
