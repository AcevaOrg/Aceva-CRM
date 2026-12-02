import { Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { IdentityProvider, type ResolvedIdentity, type ResolveOptions } from '../../identity/identity.provider';
import { AuthStateService } from '../auth-state.service';
import { SESSION_COOKIE } from './session-cookie';
import { SessionService } from './session.service';
import type { CachedSession } from './session-store';

/**
 * The real "who is calling": reads the HttpOnly session cookie and verifies the session on EVERY request
 * (not expired, not ended, within the idle and maximum limits), then works out how far the login has got.
 */
@Injectable()
export class SessionIdentityProvider extends IdentityProvider {
  /** One look at the session per request, whether peek() or resolve() asks first. */
  private readonly looked = new WeakMap<Request, Promise<CachedSession | null>>();

  constructor(
    private readonly sessions: SessionService,
    private readonly state: AuthStateService,
  ) {
    super();
  }

  private look(request: Request, token: string): Promise<CachedSession | null> {
    let promise = this.looked.get(request);
    if (!promise) {
      promise = this.sessions.peek(token);
      this.looked.set(request, promise);
    }
    return promise;
  }

  private tokenOf(request: Request): string | null {
    const token = (request.cookies as Record<string, string> | undefined)?.[SESSION_COOKIE];
    return token && typeof token === 'string' ? token : null;
  }

  async peek(request: Request): Promise<{ empId: string; employeeId: string } | null> {
    const token = this.tokenOf(request);
    const known = token ? await this.look(request, token) : null;
    return known ? { empId: known.empId, employeeId: known.employeeId } : null;
  }

  async resolve(request: Request, options: ResolveOptions): Promise<ResolvedIdentity | null> {
    const token = this.tokenOf(request);
    if (!token) return null;

    const known = await this.look(request, token);
    if (!known) return null;
    // The session check (its permanent record, expiry, activity) and the person's login state are independent reads of
    // different data: asking them together saves a whole round trip to the database on every request. The decision is the
    // same as before: an invalid session is refused whatever the state says, and nothing is recorded as activity unless the session is valid.
    const [check, state] = await Promise.all([this.sessions.authenticate(token, { ...options, known }), this.state.get(known.employeeId)]);
    if (!check.ok) return null;
    const { session } = check;

    if (!state || !state.canLogIn) {
      await this.sessions.end(session.id, 'employee_left');
      return null;
    }
    return {
      empId: session.empId,
      employeeId: session.employeeId,
      stage: this.state.stage(state, session.twoFactorVerified),
      sessionId: session.id,
      csrfHash: session.csrfHash,
    };
  }
}
