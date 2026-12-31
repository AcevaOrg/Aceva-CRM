import { ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { Actor } from '../access/access.types';
import type { AuditEntry, AuditService } from '../access/audit.service';
import type { StepUpService } from '../auth/step-up.service';
import { Clock } from '../common/clock';
import { currentRequestContext, requestContextMiddleware } from '../common/request-context';
import { ExportRecorder } from './export-recorder.service';
import type { ExportBegin } from './export-rules';

const DIRECTOR: Actor = { id: 'uuid-director', empId: 'ACV-0003', fullName: 'Director', levelNumber: 2, roleKey: 'director' };
const CLIENT = { ip: '10.0.0.5', userAgent: 'vitest' };
// 12 Jan 2027 09:05 UTC is 14:05 in Pakistan.
const NOW = new Date('2027-01-12T09:05:00.000Z');

class FixedClock extends Clock {
  now(): Date {
    return NOW;
  }
}

function build(stepUp: (...args: unknown[]) => Promise<void> = async () => undefined) {
  const audit: AuditEntry[] = [];
  const stepUpService = { require: vi.fn(stepUp) };
  const auditService = { record: vi.fn(async (entry: AuditEntry) => void audit.push(entry)) };
  const recorder = new ExportRecorder(stepUpService as unknown as StepUpService, auditService as unknown as AuditService, new FixedClock());
  return { recorder, audit, stepUpService, auditService };
}

const request = (over: Partial<ExportBegin> = {}): ExportBegin => ({ action: 'finance.export', permissionChecked: true, target: { type: 'ledger', id: '2026-09-01..2026-09-30' }, cls: 'confidential', stepUp: true, ...over });

/** Runs a function inside a request context, the way the HTTP middleware does, and returns what was noted for the activity recorder. */
async function inRequest(work: () => Promise<void>) {
  let note: unknown;
  await new Promise<void>((resolve, reject) => {
    requestContextMiddleware({ } as never, { setHeader: () => undefined } as never, () => {
      work()
        .then(() => {
          note = currentRequestContext()?.activity;
          resolve();
        })
        .catch(reject);
    });
  });
  return note as { target?: string; description?: string; details?: Record<string, unknown> } | undefined;
}

describe('ExportRecorder.begin', () => {
  it('asks for confirm-again for the audit action and the target, then returns the watermark line in Pakistan time', async () => {
    const { recorder, stepUpService } = build();
    const out = await recorder.begin(DIRECTOR, 'session-1', request(), CLIENT);
    expect(stepUpService.require).toHaveBeenCalledWith(DIRECTOR, 'session-1', 'finance.export', { type: 'ledger', id: '2026-09-01..2026-09-30' }, CLIENT);
    expect(out.watermark).toBe('Confidential, exported by ACV-0003 on 12 Jan 2027 14:05 (Pakistan time)');
    expect(out.at).toEqual(NOW);
  });

  it('the class decides the first words of the watermark', async () => {
    const { recorder } = build();
    expect((await recorder.begin(DIRECTOR, 's', request({ cls: 'highly_confidential', action: 'audit.exported' }), CLIENT)).watermark).toBe(
      'HIGHLY CONFIDENTIAL, exported by ACV-0003 on 12 Jan 2027 14:05 (Pakistan time)',
    );
  });

  it('a refused confirm-again stops everything: no watermark, nothing else happens', async () => {
    const { recorder, auditService } = build(async () => {
      throw new ForbiddenException({ statusCode: 403, code: 'step_up_required', message: 'Confirm your password again to do this' });
    });
    await expect(recorder.begin(DIRECTOR, 's', request(), CLIENT)).rejects.toMatchObject({ response: { code: 'step_up_required' } });
    expect(auditService.record).not.toHaveBeenCalled(); // the refusal itself is audited by the step-up service
  });

  it('levels 1, 2 and 3 pass the level check, with no audit row of their own', async () => {
    for (const levelNumber of [1, 2, 3]) {
      const { recorder, auditService, stepUpService } = build();
      const out = await recorder.begin({ ...DIRECTOR, levelNumber }, 's', request(), CLIENT);
      expect(out.watermark).toContain('exported by ACV-0003');
      expect(stepUpService.require).toHaveBeenCalledTimes(1);
      expect(auditService.record).not.toHaveBeenCalled();
    }
  });

  it('a level above 3 is refused 403 export_level_not_allowed and audited ONCE as a denied access, before anybody is asked to confirm again', async () => {
    const { recorder, audit, stepUpService } = build();
    const finance: Actor = { ...DIRECTOR, id: 'uuid-finance', empId: 'ACV-0010', levelNumber: 4 };
    await expect(recorder.begin(finance, 's', request({ action: 'statements.export', target: { type: 'statement', id: 'balance-sheet:2026-09-01..2026-10-31' } }), CLIENT)).rejects.toMatchObject({
      status: 403,
      response: { statusCode: 403, code: 'export_level_not_allowed' },
    });
    expect(stepUpService.require).not.toHaveBeenCalled();
    expect(audit).toEqual([
      {
        actorId: 'uuid-finance',
        action: 'access.denied',
        targetType: 'statement',
        targetId: 'balance-sheet:2026-09-01..2026-10-31',
        outcome: 'denied',
        reason: 'export_level_not_allowed',
        details: { attempted: 'statements.export', level: 4 },
        ip: '10.0.0.5',
        userAgent: 'vitest',
      },
    ]);
  });

  it('a target without an id is audited with a null target id; a missing, zero or fractional level is refused too', async () => {
    for (const levelNumber of [0, 5, 1.5, Number.NaN, undefined as unknown as number]) {
      const { recorder, audit, stepUpService } = build();
      await expect(recorder.begin({ ...DIRECTOR, levelNumber }, 's', request({ target: { type: 'audit' } }), CLIENT)).rejects.toMatchObject({ response: { code: 'export_level_not_allowed' } });
      expect(stepUpService.require).not.toHaveBeenCalled();
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ targetType: 'audit', targetId: null, reason: 'export_level_not_allowed' });
    }
  });

  it('checks its arguments before it asks anybody to confirm', async () => {
    const { recorder, stepUpService } = build();
    await expect(recorder.begin(DIRECTOR, 's', request({ stepUp: false as never }), CLIENT)).rejects.toThrow(/confirm again/);
    await expect(recorder.begin(DIRECTOR, 's', request({ permissionChecked: false as never }), CLIENT)).rejects.toThrow(/permission/);
    await expect(recorder.begin(DIRECTOR, 's', request({ action: 'oops' }), CLIENT)).rejects.toThrow(/audit action/);
    expect(stepUpService.require).not.toHaveBeenCalled();
  });
});

describe('ExportRecorder.record', () => {
  it('writes one audit row with the format and the row count, and never the data', async () => {
    const { recorder, audit } = build();
    await recorder.record(DIRECTOR, { action: 'finance.export', target: { type: 'ledger', id: '2026-09-01..2026-09-30' }, format: 'csv', rows: 42 }, CLIENT);
    expect(audit).toEqual([
      { actorId: 'uuid-director', action: 'finance.export', targetType: 'ledger', targetId: '2026-09-01..2026-09-30', details: { format: 'csv', rows: 42 }, ip: '10.0.0.5', userAgent: 'vitest' },
    ]);
  });

  it('keeps small extra facts in the details, and a target without an id has a null target id', async () => {
    const { recorder, audit } = build();
    await recorder.record(DIRECTOR, { action: 'audit.exported', target: { type: 'audit' }, format: 'html', rows: 0, extra: { from: '2026-10-01', to: '2026-10-31' } }, CLIENT);
    expect(audit[0]).toMatchObject({ action: 'audit.exported', targetType: 'audit', targetId: null, details: { format: 'html', rows: 0, from: '2026-10-01', to: '2026-10-31' } });
  });

  it('tells the activity recorder the row count of this request (the large-export alert reads details.rows)', async () => {
    const { recorder } = build();
    const note = await inRequest(() => recorder.record(DIRECTOR, { action: 'finance.export', target: { type: 'ledger', id: '2026-09-01..2026-09-30' }, format: 'csv', rows: 1240 }, CLIENT));
    expect(note).toEqual({ target: 'ledger 2026-09-01..2026-09-30', description: 'Exported 1,240 rows of ledger (CSV)', details: { rows: 1240, format: 'csv' } });
  });

  it('outside a request (a scheduled job) the note is simply ignored', async () => {
    const { recorder, audit } = build();
    await recorder.record(DIRECTOR, { action: 'finance.export', target: { type: 'ledger' }, format: 'csv', rows: 1 }, CLIENT);
    expect(audit).toHaveLength(1);
  });

  it('refuses a bad record before writing anything', async () => {
    const { recorder, auditService } = build();
    await expect(recorder.record(DIRECTOR, { action: 'finance.export', target: { type: 'ledger' }, format: 'csv', rows: -1 }, CLIENT)).rejects.toThrow(/row count/);
    await expect(recorder.record(DIRECTOR, { action: 'finance.export', target: { type: 'ledger' }, format: 'csv', rows: 1, extra: { rows: 5 } }, CLIENT)).rejects.toThrow(/written by the recorder/);
    expect(auditService.record).not.toHaveBeenCalled();
  });
});

describe('ExportRecorder.fileHeaders', () => {
  it('gives the headers of the format', () => {
    const { recorder } = build();
    expect(recorder.fileHeaders('csv', 'ledger-2026-09-01-2026-09-30.csv')['Content-Type']).toBe('text/csv; charset=utf-8');
    expect(recorder.fileHeaders('html', 'x.html')['Content-Security-Policy']).toBe("default-src 'none'; style-src 'unsafe-inline'; img-src data:");
  });
});
