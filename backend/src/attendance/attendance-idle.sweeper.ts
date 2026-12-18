import { Inject, Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { ENV } from '../config/config.module';
import { backgroundWorkersOn, type Env } from '../config/env';
import { AttendanceIdleService } from './attendance-idle.service';

/**
 * Once a minute, closes the attendance sessions of people who have been inactive for more than 30 minutes (at their last
 * activity: see AttendanceIdleService). Off when background workers are off (BACKGROUND_WORKERS=off, and in tests unless switched
 * on); the sign-in, idle-logout and check-in hooks still run for the person's own requests. Tests call `sweep()` directly.
 */
@Injectable()
export class AttendanceIdleSweeper {
  private readonly logger = new Logger('AttendanceIdleSweeper');
  private running = false;

  constructor(
    private readonly idle: AttendanceIdleService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Interval(60_000)
  async run(): Promise<void> {
    if (!backgroundWorkersOn(this.env) || this.running) return; // never overlap
    this.running = true;
    try {
      await this.idle.sweep();
    } catch (error) {
      this.logger.error(`Idle sweep failed: ${(error as Error).message}`);
    } finally {
      this.running = false;
    }
  }
}
