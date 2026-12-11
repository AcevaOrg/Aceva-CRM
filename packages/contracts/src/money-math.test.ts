import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MONEY_AGG_FNS,
  MONEY_MATH_VECTORS,
  aggregate,
  avgMoney,
  countMoney,
  fromPaisa,
  maxMoney,
  minMoney,
  sumMoney,
  toPaisa,
  type AggFn,
} from './index';

/** A small deterministic random source (a linear congruential generator), so a failing case can be replayed. */
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

describe('the vector table the frontend copy also runs', () => {
  it('survives JSON unchanged (strings, null and lists only)', () => {
    expect(JSON.parse(JSON.stringify(MONEY_MATH_VECTORS))).toEqual(MONEY_MATH_VECTORS);
  });

  it('toPaisa gives the paisa of every accepted spelling', () => {
    expect(MONEY_MATH_VECTORS.toPaisa.length).toBeGreaterThan(10);
    for (const { input, paisa } of MONEY_MATH_VECTORS.toPaisa) expect(toPaisa(input).toString(), input).toBe(paisa);
  });

  it('toPaisa throws a RangeError for every rejected spelling', () => {
    expect(MONEY_MATH_VECTORS.toPaisaRejected.length).toBeGreaterThan(20);
    for (const input of MONEY_MATH_VECTORS.toPaisaRejected) expect(() => toPaisa(input), JSON.stringify(input)).toThrow(RangeError);
  });

  it('fromPaisa prints every vector with exactly two decimals', () => {
    for (const { paisa, money } of MONEY_MATH_VECTORS.fromPaisa) expect(fromPaisa(BigInt(paisa)), paisa).toBe(money);
  });

  it('aggregate gives every vector for all five functions', () => {
    expect(MONEY_MATH_VECTORS.aggregate.length).toBeGreaterThan(10);
    for (const v of MONEY_MATH_VECTORS.aggregate) {
      expect(aggregate(v.list, 'sum'), `${v.name}: sum`).toBe(v.sum);
      expect(aggregate(v.list, 'avg'), `${v.name}: avg`).toBe(v.avg);
      expect(aggregate(v.list, 'count'), `${v.name}: count`).toBe(v.count);
      expect(aggregate(v.list, 'min'), `${v.name}: min`).toBe(v.min);
      expect(aggregate(v.list, 'max'), `${v.name}: max`).toBe(v.max);
    }
  });

  it('every vector has the five results and a unique name', () => {
    const names = MONEY_MATH_VECTORS.aggregate.map((v) => v.name);
    expect(new Set(names).size).toBe(names.length);
    for (const v of MONEY_MATH_VECTORS.aggregate) expect(Object.keys(v).sort()).toEqual(['avg', 'count', 'list', 'max', 'min', 'name', 'sum']);
  });
});

describe('toPaisa and fromPaisa', () => {
  it('read 1250.5 as 125050 paisa and print it as 1250.50', () => {
    expect(toPaisa('1250.5')).toBe(125050n);
    expect(fromPaisa(125050n)).toBe('1250.50');
  });

  it('round trip every amount of a thousand random ones to the same paisa and the same two-decimal text', () => {
    const next = random(7);
    for (let i = 0; i < 1000; i++) {
      const cents = BigInt(Math.floor(next() * 2e12) - 1e12);
      const text = fromPaisa(cents);
      expect(text).toMatch(/^-?\d+\.\d{2}$/);
      expect(toPaisa(text)).toBe(cents);
    }
  });

  it('keep the minus sign but never print -0.00', () => {
    expect(toPaisa('-0.00')).toBe(0n);
    expect(toPaisa('-0')).toBe(0n);
    expect(fromPaisa(0n)).toBe('0.00');
    expect(fromPaisa(-5n)).toBe('-0.05');
    expect(fromPaisa(toPaisa('-0.00'))).toBe('0.00');
    expect(sumMoney(['-0.00'])).toBe('0.00');
    expect(sumMoney(['0.01', '-0.01'])).toBe('0.00');
  });

  it('are exact above the largest whole number a float holds', () => {
    // 2^53 + 1 paisa: a float cannot hold it, a BigInt can.
    expect(Number.isSafeInteger(9007199254740993)).toBe(false);
    expect(toPaisa('90071992547409.93')).toBe(9007199254740993n);
    expect(fromPaisa(9007199254740993n)).toBe('90071992547409.93');
    const huge = `1${'0'.repeat(40)}.01`;
    expect(fromPaisa(toPaisa(huge))).toBe(huge);
  });

  it('throw a RangeError for anything that is not a string or not a BigInt', () => {
    for (const bad of [5, 5.5, null, undefined, 10n, {}, [], true, NaN]) expect(() => toPaisa(bad as unknown as string)).toThrow(RangeError);
    for (const bad of [5, '5', null, undefined, 5.5, {}, NaN]) expect(() => fromPaisa(bad as unknown as bigint)).toThrow(RangeError);
  });

  it('accept leading zeros and a minus, nothing else', () => {
    expect(toPaisa('000.10')).toBe(10n);
    expect(toPaisa('-000.10')).toBe(-10n);
    expect(() => toPaisa('- 1.00')).toThrow(RangeError);
    expect(() => toPaisa('1.00 ')).toThrow(RangeError);
    expect(() => toPaisa('1.00\n')).toThrow(RangeError);
  });
});

describe('the totals bar functions', () => {
  it('design example A: November expenses', () => {
    const list = ['15000.00', '42000.00', '8000.00', '3500.00', '0.10', '0.20'];
    expect(sumMoney(list)).toBe('68500.30');
    expect(countMoney(list)).toBe(6);
    expect(avgMoney(list)).toBe('11416.72');
    expect(minMoney(list)).toBe('0.10');
    expect(maxMoney(list)).toBe('42000.00');
    // The reason for all of this: floats cannot hold amounts such as 0.10, so a sum can drift.
    expect(0.1 + 0.2).not.toBe(0.3);
    expect(sumMoney(['0.10', '0.20'])).toBe('0.30');
  });

  it('the half-up rule on a half paisa, positive and negative (away from zero)', () => {
    expect(avgMoney(['0.03', '0.04'])).toBe('0.04'); // 3.5 paisa
    expect(avgMoney(['-0.03', '-0.04'])).toBe('-0.04');
    expect(avgMoney(['0.01', '0.01', '0.01', '0.02'])).toBe('0.01'); // 1.25
    expect(avgMoney(['0.01', '0.01', '0.02', '0.02'])).toBe('0.02'); // 1.5
    expect(avgMoney(['0.01', '0.01', '0.01', '0.03'])).toBe('0.02'); // 1.5
    expect(avgMoney(['-0.01', '-0.01', '-0.02', '-0.02'])).toBe('-0.02');
    expect(avgMoney(['0.01', '0.00', '-0.01'])).toBe('0.00'); // two values that cancel
  });

  it('ignores zeros for count, average, smallest and largest but not for the sum', () => {
    const list = ['0.00', '10.00', '0.00', '30.00', '-0.00'];
    expect(sumMoney(list)).toBe('40.00');
    expect(countMoney(list)).toBe(2);
    expect(avgMoney(list)).toBe('20.00');
    expect(minMoney(list)).toBe('10.00');
    expect(maxMoney(list)).toBe('30.00');
  });

  it('empty lists and lists of zeros', () => {
    for (const list of [[], ['0.00'], ['0.00', '-0.00', '0']]) {
      expect(sumMoney(list)).toBe('0.00');
      expect(countMoney(list)).toBe(0);
      expect(avgMoney(list)).toBeNull();
      expect(minMoney(list)).toBeNull();
      expect(maxMoney(list)).toBeNull();
      expect(aggregate(list, 'count')).toBe('0');
    }
  });

  it('twenty thousand rows of the largest amount do not overflow and stay exact', () => {
    const list = Array.from({ length: 20_000 }, () => '99999999999.99');
    expect(sumMoney(list)).toBe('1999999999999800.00');
    expect(avgMoney(list)).toBe('99999999999.99');
    expect(countMoney(list)).toBe(20_000);
    expect(aggregate(list, 'max')).toBe('99999999999.99');
  });

  it('ten thousand cents add up to exactly 100.00 (floats come out a hair off)', () => {
    const list = Array.from({ length: 10_000 }, () => '0.01');
    expect(sumMoney(list)).toBe('100.00');
    expect(list.reduce((a, b) => a + Number(b), 0)).not.toBe(100);
  });

  it('many rows of mixed signs cancel to zero', () => {
    const list: string[] = [];
    for (let i = 1; i <= 7000; i++) list.push(`${i}.${String(i % 100).padStart(2, '0')}`, `-${i}.${String(i % 100).padStart(2, '0')}`);
    expect(sumMoney(list)).toBe('0.00');
    expect(countMoney(list)).toBe(14_000);
    expect(avgMoney(list)).toBe('0.00');
    expect(minMoney(list)).toBe('-7000.00');
    expect(maxMoney(list)).toBe('7000.00');
  });

  it('agrees with a plain integer calculation on two thousand random lists (small enough for floats to hold the integers)', () => {
    const next = random(2026);
    for (let run = 0; run < 2000; run++) {
      const size = Math.floor(next() * 40);
      const cents = Array.from({ length: size }, () => (next() < 0.25 ? 0 : Math.floor(next() * 2_000_000) - 1_000_000));
      const list = cents.map((c) => (c < 0 ? '-' : '') + `${Math.floor(Math.abs(c) / 100)}.${String(Math.abs(c) % 100).padStart(2, '0')}`);
      const nonZero = cents.filter((c) => c !== 0);
      const text = (c: number) => (c < 0 ? '-' : '') + `${Math.floor(Math.abs(c) / 100)}.${String(Math.abs(c) % 100).padStart(2, '0')}`;

      expect(sumMoney(list)).toBe(text(cents.reduce((a, b) => a + b, 0)));
      expect(countMoney(list)).toBe(nonZero.length);
      expect(minMoney(list)).toBe(nonZero.length ? text(Math.min(...nonZero)) : null);
      expect(maxMoney(list)).toBe(nonZero.length ? text(Math.max(...nonZero)) : null);
      if (nonZero.length === 0) expect(avgMoney(list)).toBeNull();
      else {
        const sum = nonZero.reduce((a, b) => a + b, 0);
        const abs = Math.abs(sum);
        let q = Math.floor(abs / nonZero.length);
        if ((abs - q * nonZero.length) * 2 >= nonZero.length) q += 1;
        expect(avgMoney(list), JSON.stringify(list)).toBe(text(sum < 0 ? -q : q));
      }
    }
  });

  it('does not change the list it is given', () => {
    const list = Object.freeze(['3.00', '1.00', '2.00']);
    expect(sumMoney(list)).toBe('6.00');
    expect(minMoney(list)).toBe('1.00');
    expect(list).toEqual(['3.00', '1.00', '2.00']);
  });

  it('every function refuses a malformed value anywhere in the list', () => {
    const bad = ['1.00', '1,250.00', '2.00'];
    expect(() => sumMoney(bad)).toThrow(RangeError);
    expect(() => countMoney(bad)).toThrow(RangeError);
    expect(() => avgMoney(bad)).toThrow(RangeError);
    expect(() => minMoney(bad)).toThrow(RangeError);
    expect(() => maxMoney(bad)).toThrow(RangeError);
    for (const fn of MONEY_AGG_FNS) expect(() => aggregate(['1.234'], fn)).toThrow(RangeError);
    expect(() => sumMoney([5 as unknown as string])).toThrow(RangeError);
    expect(() => sumMoney([null as unknown as string])).toThrow(RangeError);
  });

  it('aggregate knows the five functions and refuses a sixth', () => {
    expect([...MONEY_AGG_FNS]).toEqual(['sum', 'avg', 'count', 'min', 'max']);
    const asFn = (name: string) => name as AggFn;
    expect(() => aggregate(['1.00'], asFn('median'))).toThrow(RangeError);
    expect(() => aggregate(['1.00'], asFn('SUM'))).toThrow(RangeError);
    expect(() => aggregate(['1.00'], asFn(''))).toThrow(RangeError);
  });
});

describe('the file can be copied into the website as it is', () => {
  const source = readFileSync(join(__dirname, 'money-math.ts'), 'utf8');

  it('has no import, no require and no dependency', () => {
    expect(source).not.toMatch(/^\s*import\s/m);
    expect(source).not.toMatch(/\brequire\s*\(/);
    expect(source).not.toMatch(/\bfrom\s+['"]/);
  });

  it('does no float arithmetic on money (no Number(), parseFloat, toFixed or Math. call in the code)', () => {
    const code = source
      .split('\n')
      .filter((line) => !line.trim().startsWith('*') && !line.trim().startsWith('/*') && !line.trim().startsWith('//'))
      .join('\n');
    expect(code).not.toMatch(/\bNumber\s*\(/);
    expect(code).not.toMatch(/parseFloat|\.toFixed\(|Math\./);
  });
});
