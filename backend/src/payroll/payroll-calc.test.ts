import { describe, expect, it } from 'vitest';
import { lineFigures, totalsOf, totalsView } from './payroll-calc';

describe('the fixed salary rule: net = fixed - advance - income tax - other deductions', () => {
  it('pays the whole fixed salary when no deduction is entered', () => {
    const f = lineFigures({ fixedSalary: '85000', advance: 0, tax: 0, other: 0 });
    expect(f.deductions.toFixed(2)).toBe('0.00');
    expect(f.net.toFixed(2)).toBe('85000.00');
  });

  it('subtracts every deduction that is entered', () => {
    const f = lineFigures({ fixedSalary: '120000.00', advance: '20000', tax: '4500.50', other: '1500.25' });
    expect(f.deductions.toFixed(2)).toBe('26000.75');
    expect(f.net.toFixed(2)).toBe('93999.25');
  });

  it('treats an empty or missing deduction as zero', () => {
    const f = lineFigures({ fixedSalary: '50000', advance: '', tax: undefined as unknown as string, other: '2000' });
    expect(f.net.toFixed(2)).toBe('48000.00');
  });

  it('rounds each amount to the paisa, half up', () => {
    const f = lineFigures({ fixedSalary: '1000.005', advance: '0.004', tax: '0.005', other: 0 });
    expect(f.fixedSalary.toFixed(2)).toBe('1000.01');
    expect(f.advance.toFixed(2)).toBe('0.00');
    expect(f.tax.toFixed(2)).toBe('0.01');
    expect(f.net.toFixed(2)).toBe('1000.00');
  });

  it('reports a negative net so the caller can refuse it (it never hides it)', () => {
    expect(lineFigures({ fixedSalary: '10000', advance: '12000', tax: 0, other: 0 }).net.isNegative()).toBe(true);
  });

  it('has no overtime, bonus, commission or allowance in it: nothing but the four amounts matter', () => {
    const f = lineFigures({ fixedSalary: '70000', advance: 0, tax: 0, other: 0, bonus: '9999', allowances: '5000' } as never);
    expect(f.net.toFixed(2)).toBe('70000.00');
  });
});

describe('the totals of a month', () => {
  const lines = [
    { fixedSalary: '100000', advance: '10000', tax: '5000', other: '0', paid: true },
    { fixedSalary: '60000', advance: '0', tax: '0', other: '1000', paid: false },
    { fixedSalary: '40000.50', advance: '0', tax: '0', other: '0', paid: false },
  ];

  it('adds up the salaries, the deductions and the net payable', () => {
    const t = totalsOf(lines);
    expect(t.employees).toBe(3);
    expect(t.fixedSalary.toFixed(2)).toBe('200000.50');
    expect(t.deductions.toFixed(2)).toBe('16000.00');
    expect(t.net.toFixed(2)).toBe('184000.50');
    expect(t.net.equals(t.fixedSalary.minus(t.deductions))).toBe(true);
  });

  it('splits what is paid from what is still to pay', () => {
    const t = totalsOf(lines);
    expect([t.paidCount, t.unpaidCount]).toEqual([1, 2]);
    expect(t.paidAmount.toFixed(2)).toBe('85000.00');
    expect(t.unpaidAmount.toFixed(2)).toBe('99000.50');
    expect(t.paidAmount.plus(t.unpaidAmount).equals(t.net)).toBe(true);
  });

  it('gives zeros for an empty month and always two decimals in the API form', () => {
    const v = totalsView(totalsOf([]));
    expect(v).toMatchObject({ employees: 0, fixedSalary: '0.00', deductions: '0.00', net: '0.00', paidCount: 0, unpaidAmount: '0.00' });
    expect(totalsView(totalsOf(lines)).net).toBe('184000.50');
  });
});
