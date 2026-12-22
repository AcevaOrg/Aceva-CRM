import { describe, expect, it } from 'vitest';
import { fitText, PdfDocument, textWidth, winAnsi } from './pdf-lite';

describe('pdf-lite', () => {
  it('writes a valid single page PDF whose cross-reference table points at every object', () => {
    const doc = new PdfDocument('Payslip');
    doc.addPage().text(40, 60, 'Net salary', { size: 14, bold: true }).line(40, 70, 300, 70).rect(40, 80, 100, 20, { fill: [0.1, 0.3, 0.8] });
    const bytes = doc.toBuffer();
    const text = bytes.toString('latin1');
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
    expect(text).toContain('(Net salary) Tj');
    expect(text).toContain('/Count 1');
    const start = Number(/startxref\n(\d+)\n/.exec(text)![1]);
    expect(text.slice(start, start + 4)).toBe('xref');
    const entries = [...text.slice(start).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
    expect(entries.length).toBe(Number(/\/Size (\d+)/.exec(text)![1]) - 1);
    entries.forEach((offset, i) => expect(text.slice(offset, offset + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`));
  });

  it('declares the content length of every page exactly', () => {
    const doc = new PdfDocument();
    doc.addPage().text(10, 10, 'one');
    doc.addPage().text(10, 10, 'two (with brackets) and a \\ backslash');
    const text = doc.toBuffer().toString('latin1');
    expect(doc.pageCount).toBe(2);
    expect(text).toContain('/Count 2');
    for (const m of text.matchAll(/<< \/Length (\d+) >>\nstream\n([\s\S]*?)\nendstream/g)) expect(Buffer.byteLength(m[2]!, 'latin1')).toBe(Number(m[1]));
    expect(text).toContain('\\(with brackets\\)');
    expect(text).toContain('\\\\ backslash');
  });

  it('keeps Latin-1 letters and replaces what the font cannot show', () => {
    expect(winAnsi('Muñoz Zoë')).toBe('Muñoz Zoë');
    expect(winAnsi('عمر')).toBe('???');
    expect(winAnsi('a\tb\nc')).toBe('a b c');
    expect(winAnsi('A \u2013 B \u201cquoted\u201d')).toBe('A - B "quoted"');
  });

  it('measures text and shortens what does not fit', () => {
    expect(textWidth('', 10)).toBe(0);
    expect(textWidth('iii', 10)).toBeLessThan(textWidth('WWW', 10));
    expect(textWidth('Total', 10, true)).toBeGreaterThan(textWidth('Total', 10, false));
    const cut = fitText('A very long department name that cannot fit', 80, 10);
    expect(cut.endsWith('...')).toBe(true);
    expect(textWidth(cut, 10)).toBeLessThanOrEqual(80);
    expect(fitText('Short', 80, 10)).toBe('Short');
  });

  it('aligns right and centred text from the given x', () => {
    const doc = new PdfDocument();
    const page = doc.addPage();
    page.text(200, 50, '1,000.00', { align: 'right', size: 10 });
    const w = textWidth('1,000.00', 10);
    expect(page.content()).toContain(`${Math.round((200 - w) * 100) / 100} `);
  });
});
