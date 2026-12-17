import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MALWARE_SCANNER, type MalwareScanner, type ScanResult } from '../src/storage/malware-scanner';
import { createTestApp, type TestApp } from './helpers/app';
import { resetTestDatabase } from './helpers/reset-db';

/** ZIP and Excel files in every place that takes attachments, and the virus check that goes with them. */
const API = '/api/v1';
const FINANCE = 'ACV-0010';
const DEV1 = 'ACV-0006';
const DEV2 = 'ACV-0007';

const PDF = Buffer.from('%PDF-1.4\n%%EOF\n');
const ZIP = Buffer.from('UEsDBBQAAAAIAAWzjl2CUpQiDgAAAAwAAAANAAAAc3ViXG5vdGVzLnR4dMtLLS5JTVFIy8xJ5QIAUEsDBBQAAAAIAAWzjl0oKWZFDwAAAA0AAAAKAAAAcmVwb3J0LnR4dMtIzcnJVyhKLcgvKuECAFBLAQIUABQAAAAIAAWzjl2CUpQiDgAAAAwAAAANAAAAAAAAAAAAAAAAAAAAAABzdWJcbm90ZXMudHh0UEsBAhQAFAAAAAgABbOOXSgpZkUPAAAADQAAAAoAAAAAAAAAAAAAAAAAOQAAAHJlcG9ydC50eHRQSwUGAAAAAAIAAgBzAAAAcAAAAAAA', 'base64');
const CSV = Buffer.from('Name,Amount\r\nRent,85000\r\n');
/** An old .xls as far as the check looks: the older Office container with a "Workbook" inside. */
const XLS = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(64, 0), Buffer.from('Workbook', 'utf16le')]);

let verdict: ScanResult = { verdict: 'clean' };
const scanner: MalwareScanner = { scan: async () => verdict };

let t: TestApp;
const as = (empId: string) => t.as(empId);
const send = (who: string, path: string, data: Buffer, name: string, fields: Record<string, string> = {}) => {
  let request = as(who).post(`${API}${path}`);
  for (const [k, v] of Object.entries(fields)) request = request.field(k, v);
  return request.attach('file', data, name);
};

let chat = '';
let task = '';
let bill = '';
let expense = '';

beforeAll(async () => {
  t = await createTestApp({ overrides: [{ provide: MALWARE_SCANNER, useValue: scanner }] });
  await t.signInAll();
  chat = (await as(DEV1).post(`${API}/comms/conversations`).send({ kind: 'group', name: 'Attachment kinds', memberEmpIds: [DEV2] }).expect(201)).body.conversation.id;
  const now = t.clock.now();
  task = (
    await as(DEV1)
      .post(`${API}/tasks`)
      .send({ title: 'My own list', description: '', priority: 'low', size: 'XS', estimatedHours: 1, startDate: now.toISOString(), deadline: new Date(now.getTime() + 3 * 86_400_000).toISOString(), checklist: [], personal: true })
      .expect(201)
  ).body.id;
  const vendor = (await as(FINANCE).post(`${API}/parties`).send({ kind: 'vendor', name: 'Stationery shop', currency: 'PKR' }).expect(201)).body.id;
  const day = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
  bill = (await as(FINANCE).post(`${API}/bills`).send({ partyId: vendor, billDate: day, dueDate: day, accountCode: '5300', description: 'Paper', total: '1200.00' }).expect(201)).body.id;
  expense = (await as(FINANCE).post(`${API}/daily-expenses`).send({ date: day, title: 'Tea', amount: '250' }).expect(201)).body.id;
}, 180000);

afterAll(async () => {
  await t.close();
  await resetTestDatabase();
}, 120000);

beforeEach(() => {
  verdict = { verdict: 'clean' };
});

/** [place, who, path, extra fields] */
const places = (): Array<[string, string, string, Record<string, string>]> => [
  ['a message', DEV1, `/comms/conversations/${chat}/files`, {}],
  ['a task', DEV1, `/tasks/${task}/attachments`, {}],
  ['a personal file', DEV1, `/employees/${DEV1}/documents`, { type: 'certificate' }],
  ['a bill receipt', FINANCE, `/bills/${bill}/receipt`, {}],
  ['a daily expense invoice', FINANCE, `/daily-expenses/${expense}/invoice`, {}],
];

const KINDS: Array<[string, Buffer, string]> = [
  ['files.zip', ZIP, 'application/zip'],
  ['rows.csv', CSV, 'text/csv'],
  ['old.xls', XLS, 'application/vnd.ms-excel'],
];

describe('ZIP and Excel files', () => {
  it('are taken everywhere an attachment can be added', async () => {
    for (const [place, who, path, fields] of places()) {
      for (const [name, data, mime] of KINDS) {
        const res = await send(who, path, data, name, fields);
        expect(res.status, `${place} ${name} ${JSON.stringify(res.body)}`).toBe(201);
        expect(res.body.invoice?.mimeType ?? res.body.mimeType, `${place} ${name}`).toBe(mime);
      }
    }
  });

  it('outside the chat: refused when malware is found, and while the virus check is down', async () => {
    for (const [place, who, path, fields] of places().slice(1)) {
      verdict = { verdict: 'infected', signature: 'Eicar-Test' };
      const bad = await send(who, path, ZIP, 'bad.zip', fields);
      expect([bad.status, bad.body.code], place).toEqual([400, 'file_infected']);
      verdict = { verdict: 'unavailable', reason: 'timeout' };
      const down = await send(who, path, CSV, 'later.csv', fields);
      expect([down.status, down.body.code], place).toEqual([503, 'scan_unavailable']);
      // a PDF is taken as before
      expect((await send(who, path, PDF, 'paper.pdf', fields)).status, place).toBe(201);
    }
  });

  it('a profile photo is still a picture only', async () => {
    const res = await send(DEV1, `/employees/${DEV1}/photo`, ZIP, 'me.png');
    expect([res.status, res.body.code]).toEqual([400, 'file_type_not_allowed']);
  });
});
