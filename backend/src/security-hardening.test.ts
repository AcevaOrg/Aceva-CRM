import type { NextFunction, Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { API_CSP, DOCS_CSP, securityHeaders } from './app.setup';
import { apiDocsOn, loadEnv } from './config/env';
import { csvCell, startsLikeFormula } from './finance/finance-export.service';

/** The headers the middleware sets for one request path. */
function headersFor(path: string, options: { production: boolean; docs: boolean }): Record<string, string> {
  const set: Record<string, string> = {};
  const res = { setHeader: (name: string, value: string) => { set[name] = value; } } as unknown as Response;
  const next = vi.fn() as unknown as NextFunction;
  securityHeaders(options)({ path } as Request, res, next);
  expect(next).toHaveBeenCalledOnce();
  return set;
}

describe('HTTP security headers (no extra package)', () => {
  it('every API answer: strict policy, nosniff, no framing, no Referer, not cached; no HSTS outside production', () => {
    expect(headersFor('/api/v1/auth/me', { production: false, docs: true })).toEqual({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': API_CSP,
      'Cache-Control': 'no-store',
    });
    expect(API_CSP).toContain("default-src 'none'");
    expect(API_CSP).toContain("frame-ancestors 'none'");
  });

  it('HSTS in production', () => {
    expect(headersFor('/api/v1/health', { production: true, docs: false })['Strict-Transport-Security']).toBe('max-age=31536000; includeSubDomains');
  });

  it('the documentation gets its own policy (its own scripts may run) only while it is served, and only on its paths', () => {
    for (const path of ['/api/docs', '/api/docs/', '/api/docs/swagger-ui-init.js', '/api/docs-json']) {
      const set = headersFor(path, { production: false, docs: true });
      expect(set['Content-Security-Policy'], path).toBe(DOCS_CSP);
      expect(set['Cache-Control'], path).toBeUndefined();
    }
    expect(DOCS_CSP).toContain("script-src 'self'");
    expect(DOCS_CSP).not.toContain('unsafe-eval');
    expect(headersFor('/api/docs', { production: true, docs: false })['Content-Security-Policy']).toBe(API_CSP);
    expect(headersFor('/api/docsearch', { production: false, docs: true })['Content-Security-Policy']).toBe(API_CSP);
  });
});

describe('API documentation switch', () => {
  const base = {
    DATABASE_URL: 'postgresql://u:p@localhost:5432/aceva_unit',
    REDIS_URL: 'redis://127.0.0.1:6379',
    DATA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
    SALES_DNC_HMAC_KEY: Buffer.alloc(32, 8).toString('base64'),
  };

  it('is off in production unless explicitly switched on, and on elsewhere unless switched off', () => {
    expect(apiDocsOn(loadEnv({ ...base, NODE_ENV: 'production' }))).toBe(false);
    expect(apiDocsOn(loadEnv({ ...base, NODE_ENV: 'production', API_DOCS: 'on' }))).toBe(true);
    expect(apiDocsOn(loadEnv({ ...base, NODE_ENV: 'development' }))).toBe(true);
    expect(apiDocsOn(loadEnv({ ...base, NODE_ENV: 'test' }))).toBe(true);
    expect(apiDocsOn(loadEnv({ ...base, NODE_ENV: 'development', API_DOCS: 'off' }))).toBe(false);
  });

  it('accepts only on or off', () => {
    expect(() => loadEnv({ ...base, API_DOCS: 'yes' })).toThrow(/API_DOCS/);
  });
});

describe('CSV cells a spreadsheet will not run as formulas (ledger, invoice and bank-sheet exports)', () => {
  it('neutralises a formula character at the start, also behind spaces, control or invisible characters', () => {
    expect(csvCell('=1+1')).toBe("'=1+1");
    expect(csvCell(' =1+1')).toBe("' =1+1");
    expect(csvCell('   @SUM(A1)')).toBe("'   @SUM(A1)");
    expect(csvCell('\u00a0=HYPERLINK("x")')).toBe(`"'\u00a0=HYPERLINK(""x"")"`); // no-break space
    expect(csvCell('　+1')).toBe("'　+1"); // ideographic space
    expect(csvCell('​-2')).toBe("'​-2"); // zero-width space
    expect(csvCell('﻿=1')).toBe("'﻿=1"); // byte order mark
    expect(csvCell('\u0001=1')).toBe("'\u0001=1"); // control character
    expect(csvCell('\n=1')).toBe(`"'\n=1"`);
    expect(csvCell('\tanything')).toBe("'\tanything");
    expect(csvCell('\ranything')).toBe(`"'\ranything"`);
    expect(csvCell('-5')).toBe("'-5");
  });

  it('leaves ordinary values alone', () => {
    for (const v of ['a=b', ' hello', 'Total', '12.50', 'ACV-0006', 'PK11HABB0000000000001234', '']) expect(csvCell(v)).toBe(v);
    expect(csvCell(null)).toBe('');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(startsLikeFormula('5-')).toBe(false);
    expect(startsLikeFormula('  -5')).toBe(true);
  });
});
