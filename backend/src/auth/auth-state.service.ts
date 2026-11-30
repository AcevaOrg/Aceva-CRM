import { Inject, Injectable, Logger } from '@nestjs/common';
import { ENV } from '../config/config.module';
import { twoFactorOn, type Env } from '../config/env';
import type { SessionStage } from '../identity/identity.provider';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

type Db = PrismaService | Prisma.TransactionClient;

export interface AuthState {
  /** false when the person has left, the login is disabled, or there is no credential */
  canLogIn: boolean;
  locked: boolean;
  mustChangePassword: boolean;
  /** 2FA is mandatory for this person: levels 1 to 3, or a duty that requires it (Finance). Never when TWO_FACTOR=off. */
  twoFactorRequired: boolean;
  /** An authenticator app is set up and confirmed, and codes are in use (TWO_FACTOR is not off). */
  twoFactorEnabled: boolean;
  hasFinanceDuty: boolean;
}

/**
 * What a person still has to do before they may use the app. Always read fresh from the database,
 * so a change (new duty, temporary password) applies on the very next request.
 */
@Injectable()
export class AuthStateService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ENV) private readonly env: Env,
  ) {
    if (!twoFactorOn(env)) new Logger('Auth').warn('TWO_FACTOR=off: a correct password signs in without an authenticator code');
  }

  async get(employeeId: string, db: Db = this.prisma): Promise<AuthState | null> {
    const e = await db.employee.findUnique({
      where: { id: employeeId },
      select: {
        status: true,
        level: { select: { number: true } },
        credential: { select: { mustChangePassword: true, loginDisabledAt: true, lockedAt: true, mustEnrollTwoFactor: true } },
        totpSecret: { select: { confirmedAt: true } },
        duties: { where: { endedAt: null }, select: { duty: { select: { key: true, requiresTwoFactor: true } } } },
      },
    });
    if (!e) return null;
    const dutyNeeds2fa = e.duties.some((d) => d.duty.requiresTwoFactor);
    const codesOn = twoFactorOn(this.env);
    const enabled = codesOn && !!e.totpSecret?.confirmedAt;
    return {
      canLogIn: !!e.credential && !e.credential.loginDisabledAt && e.status !== 'left',
      locked: !!e.credential?.lockedAt,
      mustChangePassword: e.credential?.mustChangePassword ?? false,
      // Plan section 6: mandatory for levels 1 to 3 and for anyone with Finance duty; optional for others.
      twoFactorRequired: codesOn && (e.level.number <= 3 || dutyNeeds2fa || !!e.credential?.mustEnrollTwoFactor),
      twoFactorEnabled: enabled,
      hasFinanceDuty: e.duties.some((d) => d.duty.key === 'finance'),
    };
  }

  stage(state: AuthState, twoFactorVerified: boolean): SessionStage {
    if (state.mustChangePassword) return 'password_change_required';
    if ((state.twoFactorRequired || state.twoFactorEnabled) && !twoFactorVerified) {
      return state.twoFactorEnabled ? '2fa_required' : '2fa_setup_required';
    }
    return 'ok';
  }
}
