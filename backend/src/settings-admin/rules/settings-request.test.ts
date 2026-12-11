import { describe, expect, it } from 'vitest';
import { hasControlCharacter, nextStamp, normalizePatchBody, parseVersionInput, versionToIso } from './settings-request';
import { planSettingsPatch } from './settings-patch';

describe('versionToIso', () => {
  it('writes the instant as ISO text with milliseconds', () => {
    expect(versionToIso(Date.UTC(2026, 10, 25, 9, 30, 12, 480))).toBe('2026-11-25T09:30:12.480Z');
  });
  it('has no text for "no row yet" or for something that is not an instant', () => {
    expect(versionToIso(0)).toBeNull();
    expect(versionToIso(-5)).toBeNull();
    expect(versionToIso(1.5)).toBeNull();
    expect(versionToIso(Number.NaN)).toBeNull();
    expect(versionToIso(Number.MAX_SAFE_INTEGER)).toBeNull();
  });
});

describe('parseVersionInput', () => {
  it('reads null and 0 as "nothing saved yet"', () => {
    expect(parseVersionInput(null)).toEqual({ ok: true, ms: 0 });
    expect(parseVersionInput(0)).toEqual({ ok: true, ms: 0 });
  });
  it('reads the exact ISO text GET returned', () => {
    expect(parseVersionInput('2026-11-25T09:30:12.480Z')).toEqual({ ok: true, ms: Date.UTC(2026, 10, 25, 9, 30, 12, 480) });
  });
  it('round trips every millisecond value', () => {
    for (const ms of [1, 999, 1_700_000_000_000, 1_795_000_000_123, Date.UTC(2099, 11, 31, 23, 59, 59, 999)]) {
      const text = versionToIso(ms) as string;
      expect(parseVersionInput(text)).toEqual({ ok: true, ms });
    }
  });
  it.each([
    ['a plain number', 5],
    ['epoch milliseconds as a number', 1_795_000_000_123],
    ['a negative number', -1],
    ['a boolean', true],
    ['an object', {}],
    ['an array', []],
    ['undefined', undefined],
    ['empty text', ''],
    ['a date without milliseconds', '2026-11-25T09:30:12Z'],
    ['a date with an offset', '2026-11-25T14:30:12.480+05:00'],
    ['a date with a space', '2026-11-25 09:30:12.480Z'],
    ['an impossible day', '2026-02-30T09:30:12.480Z'],
    ['an impossible month', '2026-13-01T09:30:12.480Z'],
    ['text around a date', ' 2026-11-25T09:30:12.480Z'],
    ['a date followed by text', '2026-11-25T09:30:12.480Zx'],
    ['a line break after the date', '2026-11-25T09:30:12.480Z\n'],
    ['the word null', 'null'],
    ['the word 0', '0'],
  ])('refuses %s', (_name, input) => {
    expect(parseVersionInput(input)).toEqual({ ok: false });
  });
});

describe('nextStamp', () => {
  it('uses the clock when it is ahead of the previous stamp', () => {
    expect(nextStamp(2000, 1000)).toBe(2000);
  });
  it('never repeats or goes back: the same millisecond moves forward by one', () => {
    expect(nextStamp(1000, 1000)).toBe(1001);
    expect(nextStamp(500, 1000)).toBe(1001);
  });
  it('starts from the clock when there is no previous stamp', () => {
    expect(nextStamp(1234, 0)).toBe(1234);
  });
});

describe('hasControlCharacter', () => {
  it('finds line breaks, tabs, zero-width and direction marks', () => {
    for (const bad of ['a\nb', 'a\rb', 'a\tb', 'a\u0000b', 'a\u007fb', 'a\u0085b', 'a​b', 'a b', 'a‮b', 'a⁦b', 'a﻿b']) expect(hasControlCharacter(bad)).toBe(true);
  });
  it('lets ordinary text through, including other scripts', () => {
    for (const ok of ['Management decision', 'Aceva (Private) Limited', 'شرکت', 'Café 2026-11-25 / 5 - 3']) expect(hasControlCharacter(ok)).toBe(false);
  });
});

describe('normalizePatchBody', () => {
  const good = { reason: 'Quarterly review', version: '2026-11-25T09:30:12.480Z', value: { largeExportRows: 800 } };

  it('turns the version text into milliseconds and leaves the rest', () => {
    const out = normalizePatchBody(good);
    expect(out).toEqual({ ok: true, body: { reason: 'Quarterly review', version: Date.UTC(2026, 10, 25, 9, 30, 12, 480), value: { largeExportRows: 800 } } });
  });
  it('does not change its input', () => {
    const copy = JSON.parse(JSON.stringify(good)) as typeof good;
    normalizePatchBody(copy);
    expect(copy).toEqual(good);
  });
  it('accepts null as "no row yet"', () => {
    expect(normalizePatchBody({ ...good, version: null })).toMatchObject({ ok: true, body: { version: 0 } });
  });
  it('refuses a version that is not the exact text, naming the field', () => {
    const out = normalizePatchBody({ ...good, version: 7 });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.issues).toMatchObject([{ path: 'version', code: 'invalid' }]);
  });
  it('refuses a reason with a line break or other control character', () => {
    for (const reason of ['Line one\nline two', 'Tab\there', 'Null\u0000byte', 'Mark‮flip']) {
      const out = normalizePatchBody({ ...good, reason });
      expect(out.ok, reason).toBe(false);
      if (!out.ok) expect(out.issues.map((i) => i.path)).toEqual(['reason']);
    }
  });
  it('refuses markup in any text value, however deep, naming the path', () => {
    const out = normalizePatchBody({ ...good, value: { legalName: '<script>alert(1)</script>', address: { line: ['ok', 'a > b'] } } });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.issues.map((i) => i.path).sort()).toEqual(['value.address.line.1', 'value.legalName']);
  });
  it('refuses hidden and text-direction characters in a text value (it is printed on invoices), and keeps other scripts', () => {
    for (const text of ['Aceva‮ Ltd', 'Ace​va', 'Line\nbreak', 'Aceva⁦', 'Aceva﻿']) {
      const out = normalizePatchBody({ ...good, value: { tradingName: text } });
      expect(out.ok, JSON.stringify(text)).toBe(false);
      if (!out.ok) expect(out.issues).toEqual([{ path: 'value.tradingName', code: 'invalid', message: 'Remove line breaks and other control characters' }]);
    }
    expect(normalizePatchBody({ ...good, value: { tradingName: 'ایسیوا Aceva' } }).ok).toBe(true);
  });
  it('reports every problem at once', () => {
    const out = normalizePatchBody({ reason: 'x\ny', version: 'nope', value: { website: '<b>' } });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.issues.map((i) => i.path).sort()).toEqual(['reason', 'value.website', 'version']);
  });
  it('refuses a body that is not an object', () => {
    for (const raw of [null, undefined, 5, 'text', [1, 2]]) {
      const out = normalizePatchBody(raw);
      expect(out.ok, String(raw)).toBe(false);
      if (!out.ok) expect(out.issues.length).toBeGreaterThan(0);
    }
  });
  it('names an unknown key and a missing version, like the planner does', () => {
    const out = normalizePatchBody({ reason: 'Check it', value: { a: 1 }, extra: 1 });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.issues.map((i) => [i.path, i.code]).sort()).toEqual([['extra', 'unknown_key'], ['version', 'invalid']]);
  });
  it('refuses a reason that is too short or too long, a missing reason, an empty value and a value that is not an object', () => {
    for (const bad of [{ version: null, value: { a: 1 } }, { reason: 'abcd', version: null, value: { a: 1 } }, { reason: 'x'.repeat(501), version: null, value: { a: 1 } }, { reason: 'Check it', version: null, value: {} }, { reason: 'Check it', version: null, value: [1] }, { reason: 'Check it', version: null }, { reason: 'Check it', version: null, value: 'a=1' }]) {
      expect(normalizePatchBody(bad).ok, JSON.stringify(bad)).toBe(false);
    }
  });
  it('refuses a value larger than 8 KB', () => {
    expect(normalizePatchBody({ reason: 'Check it', version: null, value: { address: 'x'.repeat(9000) } }).ok).toBe(false);
  });
  it('names a __proto__ key from JSON (a schema would drop it silently), at the top and inside the value', () => {
    const inside = normalizePatchBody(JSON.parse('{"reason":"Check it","version":null,"value":{"__proto__":{"largeExportRows":1},"financeAttempts":9}}') as unknown);
    expect(inside.ok).toBe(false);
    if (!inside.ok) expect(inside.issues.map((i) => i.path)).toContain('value.__proto__');
    const top = normalizePatchBody(JSON.parse('{"__proto__":{"a":1},"reason":"Check it","version":null,"value":{"financeAttempts":9}}') as unknown);
    expect(top.ok).toBe(false);
    if (!top.ok) expect(top.issues.map((i) => i.path)).toContain('__proto__');
  });
  it('leaves non-text values alone (numbers, booleans, null)', () => {
    expect(normalizePatchBody({ ...good, value: { largeExportRows: 5, newCity: false, other: null } })).toMatchObject({ ok: true });
  });
  it('handles a __proto__ key from JSON without touching the prototype', () => {
    const raw = JSON.parse('{"reason":"Check it","version":null,"value":{"__proto__":{"polluted":"<x>"}}}') as unknown;
    const out = normalizePatchBody(raw);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.issues.map((i) => i.path).sort()).toEqual(['value.__proto__', 'value.__proto__.polluted']);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
  it('does not scan deeper than six levels (the schemas refuse such values anyway)', () => {
    const deep = { a: { b: { c: { d: { e: { f: { g: { h: '<x>' } } } } } } } };
    expect(normalizePatchBody({ ...good, value: deep })).toMatchObject({ ok: true });
  });
});

describe('with the planner', () => {
  const director = new Set(['settings.view', 'settings.manage']);
  const updatedAt = Date.UTC(2026, 10, 25, 9, 30, 12, 480);
  const stored = { values: { largeExportRows: 500 }, version: updatedAt };

  it('a body with the stored version is accepted and the planner sees the same number', () => {
    const body = normalizePatchBody({ reason: 'Raise the limit', version: versionToIso(updatedAt), value: { largeExportRows: 800 } });
    expect(body.ok).toBe(true);
    if (!body.ok) return;
    const plan = planSettingsPatch({ permissions: director, section: 'alert-rules', body: body.body, stored });
    expect(plan.ok).toBe(true);
  });
  it('a body with an older version is a conflict that carries the stored number', () => {
    const body = normalizePatchBody({ reason: 'Raise the limit', version: versionToIso(updatedAt - 1000), value: { largeExportRows: 800 } });
    expect(body.ok).toBe(true);
    if (!body.ok) return;
    const plan = planSettingsPatch({ permissions: director, section: 'alert-rules', body: body.body, stored });
    expect(plan).toMatchObject({ ok: false, status: 409, code: 'version_conflict', currentVersion: updatedAt });
    if (!plan.ok && plan.code === 'version_conflict') expect(versionToIso(plan.currentVersion)).toBe('2026-11-25T09:30:12.480Z');
  });
  it('null against a stored row is a conflict, null against no row is accepted', () => {
    const body = normalizePatchBody({ reason: 'Raise the limit', version: null, value: { largeExportRows: 800 } });
    expect(body.ok).toBe(true);
    if (!body.ok) return;
    expect(planSettingsPatch({ permissions: director, section: 'alert-rules', body: body.body, stored })).toMatchObject({ ok: false, code: 'version_conflict' });
    expect(planSettingsPatch({ permissions: director, section: 'alert-rules', body: body.body, stored: null }).ok).toBe(true);
  });
});
