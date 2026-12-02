import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequirePermission } from '../access/decorators';
import { HealthDetails, HealthDetailsService } from './health-details.service';

@ApiTags('health')
@Controller('health/details')
export class HealthDetailsController {
  constructor(private readonly details: HealthDetailsService) {}

  @Get()
  @RequirePermission('backup.view')
  @ApiOperation({ summary: 'How the server is doing: database pool, Redis, waiting events and jobs, request timings, slow statements.' })
  @ApiOkResponse({ description: 'Counts and times only, with an overall level (ok, warning or problem) and the reasons.' })
  collect(): Promise<HealthDetails> {
    return this.details.collect();
  }
}
