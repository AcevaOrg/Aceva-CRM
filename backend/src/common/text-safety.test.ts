import { describe, expect, it } from 'vitest';
import { csvCell, csvNumber, csvRow, csvText, escapeHtml, toCsv } from './text-safety';

// The copies this helper replaces, kept here word for word so the tests below pin "same output for every input they handled".
const legacyFinanceCsvCell = (value: string | null | undefined): string => {
  let v = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(v)) v = `'${v}`;
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
};
const legacyPayrollCsvCell = (value: string): string => {
  let v = value;
  if (/^[=+\-@\t\r]/.test(v)) v = `'${v}`;
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
};
const legacyEscapeHtml = (value: string): string => value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const legacyDocumentsEsc = (s: string | null | undefined) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Inputs that the old copies handled correctly: the new helper must give the same output. */
const SAME_AS_BEFORE: string[] = [
  '',
  'plain',
  'Acme Pvt Ltd',
  '12500.00',
  '0',
  'a,b',
  'Bills, Q1',
  'He said "hi"',
  '"',
  '","',
  ',',
  'line1\nline2',
  'cr\rhere',
  '\r\n',
  '\n',
  'ends with newline\n',
  '=SUM(A1)',
  '=HYPERLINK("http://x")',
  '=1+1,2',
  '+1',
  '+92 300 1234567',
  '-5',
  '-',
  '--',
  '-1,5',
  '@x',
  '@',
  '\t=1',
  '\ttab first',
  '\rfoo',
  'a=b',
  'a+b',
  'a-b',
  'name@example.com',
  "O'Brien",
  "'=already prefixed",
  ' plain with a leading space',
  'x\ty',
  'Zoë – café 東京 😀',
  '日本語,テスト',
  '<b onclick="x">&\'</b>',
];

/** Inputs the old copies got wrong: a formula character after leading spaces or control characters. */
const FORMULA_AFTER_BLANKS: string[] = ['  =1+1', ' +1', ' -5', ' @x', ' =1', '\u0001=1', '\u0000+1', '\n=1', ' \t =cmd', '﻿=1', '　@x'];

describe('escapeHtml', () => {
  it('escapes the five characters', () => {
    expect(escapeHtml(`<b onclick="x">&'`)).toBe('&lt;b onclick=&quot;x&quot;&gt;&amp;&#39;');
  });

  it('escapes the ampersand first and never twice', () => {
    expect(escapeHtml('&lt;')).toBe('&amp;lt;');
    expect(escapeHtml('a & b < c')).toBe('a &amp; b &lt; c');
  });

  it('leaves safe text, unicode and newlines alone', () => {
    expect(escapeHtml('Zoë – café 東京 😀\nline 2')).toBe('Zoë – café 東京 😀\nline 2');
    expect(escapeHtml('')).toBe('');
  });

  it('gives an empty string for a missing value', () => {
    expect(escapeHtml(null)).toBe('');
    expect(escapeHtml(undefined)).toBe('');
  });

  it('returns what every old copy returned (plain, mail, payslip, documents)', () => {
    for (const input of [...SAME_AS_BEFORE, ...FORMULA_AFTER_BLANKS, '<script>alert("x")</script>', "'; DROP TABLE x;--", '<b>"A" & \'B\'</b>']) {
      expect(escapeHtml(input)).toBe(legacyEscapeHtml(input));
      expect(escapeHtml(input)).toBe(legacyDocumentsEsc(input));
    }
    expect(escapeHtml(null)).toBe(legacyDocumentsEsc(null));
    expect(escapeHtml(undefined)).toBe(legacyDocumentsEsc(undefined));
  });

  it('works as an array callback (the task mail uses facts.map(escapeHtml))', () => {
    expect(['<a>', '"b"'].map(escapeHtml)).toEqual(['&lt;a&gt;', '&quot;b&quot;']);
  });
});

describe('csvText: the rules of the shared design', () => {
  it.each([
    ['=SUM(A1)', "'=SUM(A1)"],
    ['+1', "'+1"],
    ['-cmd', "'-cmd"],
    ['@x', "'@x"],
    ['\t=1', "'\t=1"],
  ])('%j gets a leading apostrophe', (input, expected) => {
    expect(csvText(input)).toBe(expected);
  });

  it('a leading carriage return gets the apostrophe and is quoted because it holds a line break', () => {
    expect(csvText('\r=1')).toBe(`"'\r=1"`);
  });

  it('is quoted only when it also holds a comma, a quote or a line break', () => {
    expect(csvText('=A1,B1')).toBe(`"'=A1,B1"`);
    expect(csvText('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvText('=A1')).toBe("'=A1");
  });

  it.each(FORMULA_AFTER_BLANKS)('%j (a formula character after blanks or control characters) is neutralised too', (input) => {
    const out = csvText(input);
    expect(out.replace(/^"/, '').startsWith("'")).toBe(true);
    // the cell content is kept, only the apostrophe is added in front
    expect(out.replace(/^"|"$/g, '').replace(/""/g, '"')).toBe(`'${input}`);
  });

  // The full-width look-alikes of = + - @ (U+FF1D, U+FF0B, U+FF0D, U+FF20) and the Unicode minus sign (U+2212): a spreadsheet may read
  // them like their ASCII twins, so they are neutralised the same way.
  const LOOK_ALIKES = [0xff1d, 0xff0b, 0xff0d, 0xff20, 0x2212].map((code) => String.fromCodePoint(code));
  const ASCII_TWINS = ['=', '+', '-', '@', '-'];

  it.each(LOOK_ALIKES.map((c) => [c, c.codePointAt(0)!.toString(16).toUpperCase()]))('the look-alike %s (U+%s) at the start gets the apostrophe, like its ASCII twin', (char) => {
    expect(csvText(`${char}SUM(A1)`)).toBe(`'${char}SUM(A1)`);
    expect(csvText(char)).toBe(`'${char}`);
    expect(csvText(`${char}1,2`)).toBe(`"'${char}1,2"`); // still quoted when it holds a comma
  });

  it('a look-alike after blanks or control characters is neutralised too, and the content is kept', () => {
    for (const char of LOOK_ALIKES) {
      for (const prefix of [' ', '  ', '\t ', '\u0001', '　', '\n']) {
        const input = `${prefix}${char}cmd`;
        const out = csvText(input);
        expect(out.replace(/^"|"$/g, '').replace(/""/g, '"'), JSON.stringify(input)).toBe(`'${input}`);
      }
    }
  });

  it('every look-alike is treated exactly as its ASCII twin (same shape of output)', () => {
    LOOK_ALIKES.forEach((char, i) => {
      const twin = ASCII_TWINS[i];
      for (const rest of ['x', '1+1', '"q"', 'a,b']) {
        expect(csvText(`${char}${rest}`)).toBe(csvText(`${twin}${rest}`).replace(twin, char));
      }
    });
  });

  it('a look-alike in the middle or at the end is left alone (only a leading one starts a formula)', () => {
    for (const char of LOOK_ALIKES) {
      expect(csvText(`a${char}b`)).toBe(`a${char}b`);
      expect(csvText(`total${char}`)).toBe(`total${char}`);
    }
    expect(csvText('Zoë – café 東京 😀')).toBe('Zoë – café 東京 😀'); // the en dash is not a minus sign
  });

  it('quotes a comma, doubles a quote, keeps a line break inside quotes', () => {
    expect(csvText('Bills, Q1')).toBe('"Bills, Q1"');
    expect(csvText('He said "hi"')).toBe('"He said ""hi"""');
    expect(csvText('a\nb')).toBe('"a\nb"');
    expect(csvText('a\r\nb')).toBe('"a\r\nb"');
  });

  it('a missing value is empty', () => {
    expect(csvText(null)).toBe('');
    expect(csvText(undefined)).toBe('');
    expect(csvText('')).toBe('');
  });

  it('does not change ordinary text, spaces inside, unicode or a middle formula character', () => {
    expect(csvText('Acme Pvt Ltd')).toBe('Acme Pvt Ltd');
    expect(csvText('  indented text')).toBe('  indented text');
    expect(csvText('1 + 1 = 2')).toBe('1 + 1 = 2');
    expect(csvText('Zoë – café 東京 😀')).toBe('Zoë – café 東京 😀');
    expect(csvText('only spaces   ')).toBe('only spaces   ');
    expect(csvText('   ')).toBe('   ');
  });

  it('a cell that already starts with an apostrophe is left alone', () => {
    expect(csvText("'=1")).toBe("'=1");
  });

  it('csvCell is the same function under its old name', () => {
    expect(csvCell).toBe(csvText);
  });
});

describe('csvText equals the old helpers on everything they handled', () => {
  it.each(SAME_AS_BEFORE.map((s) => [s]))('%j', (input) => {
    expect(csvText(input)).toBe(legacyFinanceCsvCell(input));
    expect(csvText(input)).toBe(legacyPayrollCsvCell(input));
  });

  it('missing values match the finance copy', () => {
    expect(csvText(null)).toBe(legacyFinanceCsvCell(null));
    expect(csvText(undefined)).toBe(legacyFinanceCsvCell(undefined));
  });

  it('keeps the pins of finance-rules.test.ts', () => {
    expect(csvText('a,b')).toBe('"a,b"');
    expect(csvText('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvText('-5')).toBe("'-5");
    expect(csvText(null)).toBe('');
  });

  it('differs from the old helpers only for a formula character after blanks (the old ones missed it)', () => {
    for (const input of FORMULA_AFTER_BLANKS) {
      expect(csvText(input)).not.toBe(legacyFinanceCsvCell(input));
    }
  });
});

describe('csvNumber', () => {
  it.each(['-1250.00', '1250.00', '0.00', '0', '5', '-5', '12.5', '-0.50', '1000000000.99'])('%s stays a number', (input) => {
    expect(csvNumber(input)).toBe(input);
  });

  it.each([
    ['-1250.00 = x', "'-1250.00 = x"],
    ['-abc', "'-abc"],
    ['=1', "'=1"],
    ['+5', "'+5"],
    ['@1', "'@1"],
    ['--5', "'--5"],
    ['1.234', '1.234'],
    ['-1.234', "'-1.234"],
    ['1,250.00', '"1,250.00"'],
    ['-1,250.00', `"'-1,250.00"`],
    [' -5', "' -5"],
    ['-5 ', "'-5 "],
    ['-5\n', `"'-5\n"`],
    ['1e5', '1e5'],
    ['-', "'-"],
    ['.5', '.5'],
    ['-.5', "'-.5"],
  ])('%j is not a plain number: handled as text', (input, expected) => {
    expect(csvNumber(input)).toBe(expected);
  });

  it('real numbers are not touched by the look-alike rule, and a number written with a look-alike sign is text, not a number', () => {
    for (const input of ['-1250.00', '1250.00', '0.00', '-0.01', '1000000000.99']) expect(csvNumber(input)).toBe(input);
    const minus = String.fromCodePoint(0x2212);
    const fullMinus = String.fromCodePoint(0xff0d);
    const fullEquals = String.fromCodePoint(0xff1d);
    expect(csvNumber(`${minus}1250.00`)).toBe(`'${minus}1250.00`);
    expect(csvNumber(`${fullMinus}5`)).toBe(`'${fullMinus}5`);
    expect(csvNumber(`${fullEquals}1`)).toBe(`'${fullEquals}1`);
    expect(csvRow([{ number: '-1250.00' }, { number: `${minus}1250.00` }])).toBe(`-1250.00,'${minus}1250.00`);
  });

  it('a missing value is empty', () => {
    expect(csvNumber(null)).toBe('');
    expect(csvNumber(undefined)).toBe('');
    expect(csvNumber('')).toBe('');
  });
});

describe('csvRow', () => {
  it('writes an all-text row with commas and no line ending', () => {
    expect(csvRow(['a', 'b,c', 'd'])).toBe('a,"b,c",d');
    expect(csvRow([])).toBe('');
    expect(csvRow([''])).toBe('');
    expect(csvRow(['', ''])).toBe(',');
  });

  it('keeps tagged number cells as numbers and tagged text cells as text', () => {
    expect(csvRow([{ text: '=1' }, { number: '-1250.00' }, { number: '=1' }, 'x'])).toBe("'=1,-1250.00,'=1,x");
  });

  it('a plain string is a text cell (a negative looking string is prefixed)', () => {
    expect(csvRow(['-5'])).toBe("'-5");
    expect(csvRow([{ number: '-5' }])).toBe('-5');
  });

  it('null and undefined cells are empty', () => {
    expect(csvRow(['a', null, undefined, { text: null }, { number: undefined }, 'b'])).toBe('a,,,,,b');
  });
});

describe('toCsv', () => {
  it('puts CRLF after every row, the last one included', () => {
    expect(toCsv([['a', 'b'], ['c', 'd']])).toBe('a,b\r\nc,d\r\n');
    expect(toCsv([['only']])).toBe('only\r\n');
  });

  it('no rows gives an empty string', () => {
    expect(toCsv([])).toBe('');
  });

  it('adds no byte-order mark', () => {
    const out = toCsv([['Name'], ['x']]);
    expect(out.charCodeAt(0)).toBe('N'.charCodeAt(0));
    expect(out.includes('﻿')).toBe(false);
  });

  it('matches the payroll bank sheet and the finance ledger export line building', () => {
    const rows = [['HIGHLY CONFIDENTIAL - PR-1 bank transfer sheet'], ['Emp-ID', 'Name', 'Net pay (PKR)'], ['ACV-0001', 'Ali, Khan', '12500.00'], ['', '', 'Total', '=1']];
    const payroll = rows.map((r) => r.map(legacyPayrollCsvCell).join(',')).join('\r\n') + '\r\n';
    const finance = rows.map((r) => r.map(legacyFinanceCsvCell).join(',')).join('\r\n') + '\r\n';
    expect(toCsv(rows)).toBe(payroll);
    expect(toCsv(rows)).toBe(finance);
  });

  it('mixes text and number cells', () => {
    expect(
      toCsv([
        ['account', 'amount'],
        ['Cash, bank', { number: '-1250.00' }],
        ['=evil', { number: '99.5' }],
      ]),
    ).toBe(`account,amount\r\n"Cash, bank",-1250.00\r\n'=evil,99.5\r\n`);
  });

  it('a cell with a line break stays one cell: the CSV has quoted breaks, not extra rows', () => {
    expect(toCsv([['a\nb', 'c']])).toBe('"a\nb",c\r\n');
  });
});
