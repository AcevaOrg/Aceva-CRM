import { Injectable } from '@nestjs/common';
import type { EntryLinkView, LedgerRefView, LinkableRecordView, LinkedRecordType, RecordLinkInput } from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import { AuditService } from '../access/audit.service';
import type { RequestInfo } from '../access/decorators';
import { money } from '../common/money';
import { dayOf, monthOf } from '../common/pakistan-time';
import type { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { conflict, notFound } from './finance-errors';
import { entryStandings } from './ledger-query.service';

type Db = Prisma.TransactionClient | PrismaService;

export interface LinkedRecord {
  id: string;
  /** DR-2026-0001, INV-2026-0001, BILL-2026-0001, SUB-2026-0001. */
  reference: string;
  title: string;
  date: string;
  amount: string;
}

/** What people call each kind of record, for messages. */
const RECORD_NAME: Record<LinkedRecordType, string> = { daily_record: 'daily record', invoice: 'invoice', bill: 'bill', subscription: 'subscription' };

/** The newest records offered when choosing one to link. */
const OFFERED = 50;

/**
 * The link between a journal entry and the daily record, invoice, bill or subscription it was entered for
 * (docs/FINANCE-MODULE.md). It is a reference only: nothing here posts, changes an amount or changes a record. Each record has
 * one reference number, so a record that is already in the books is noticed before it is entered a second time.
 */
@Injectable()
export class LedgerLinksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** The record itself, or 404. */
  async record(db: Db, type: LinkedRecordType, id: string): Promise<LinkedRecord> {
    const found = (await this.records(db, type, { ids: [id] }))[0];
    if (!found) throw notFound(`The ${RECORD_NAME[type]}`);
    return found;
  }

  private async records(db: Db, type: LinkedRecordType, filter: { ids?: string[]; q?: string }): Promise<LinkedRecord[]> {
    const q = filter.q?.trim();
    const like = q ? { contains: q, mode: 'insensitive' as const } : undefined;
    const byIds = filter.ids ? { id: { in: filter.ids } } : {};
    const take = filter.ids ? undefined : OFFERED;
    if (type === 'daily_record') {
      const rows = await db.dailyExpense.findMany({ where: { removedAt: null, ...byIds, ...(like ? { OR: [{ title: like }, { number: like }] } : {}) }, orderBy: [{ expenseDate: 'desc' }, { createdAt: 'desc' }], take });
      return rows.map((r) => ({ id: r.id, reference: r.number, title: r.title, date: dayOf(r.expenseDate), amount: money(r.amount) }));
    }
    if (type === 'invoice') {
      const rows = await db.invoice.findMany({
        where: { status: { not: 'cancelled' }, ...byIds, ...(like ? { OR: [{ number: like }, { party: { name: like } }] } : {}) },
        include: { party: { select: { name: true } } },
        orderBy: [{ issueDate: 'desc' }, { number: 'desc' }],
        take,
      });
      return rows.map((r) => ({ id: r.id, reference: r.number, title: r.party.name, date: dayOf(r.issueDate), amount: money(r.total) }));
    }
    if (type === 'bill') {
      const rows = await db.bill.findMany({
        where: { cancelledAt: null, ...byIds, ...(like ? { OR: [{ number: like }, { description: like }, { party: { name: like } }] } : {}) },
        include: { party: { select: { name: true } } },
        orderBy: [{ billDate: 'desc' }, { number: 'desc' }],
        take,
      });
      return rows.map((r) => ({ id: r.id, reference: r.number, title: `${r.party.name}: ${r.description}`, date: dayOf(r.billDate), amount: money(r.total) }));
    }
    const rows = await db.subscription.findMany({
      where: { removedAt: null, ...byIds, ...(like ? { OR: [{ number: like }, { vendor: like }, { product: like }] } : {}) },
      orderBy: [{ renewalDate: 'desc' }, { number: 'desc' }],
      take,
    });
    return rows.map((r) => ({ id: r.id, reference: r.number, title: `${r.vendor} ${r.product}`, date: dayOf(r.renewalDate), amount: money(r.cost) }));
  }

  /** The entries each record is already in: deleted drafts and rejected entries do not count. */
  async refsFor(type: LinkedRecordType, recordIds: string[], db: Db = this.prisma, period?: string): Promise<Map<string, LedgerRefView[]>> {
    const map = new Map<string, LedgerRefView[]>();
    if (!recordIds.length) return map;
    const links = await db.journalEntryLink.findMany({
      where: { recordType: type, recordId: { in: recordIds }, ...(period !== undefined ? { period } : {}), entry: { status: { not: 'rejected' } } },
      select: { recordId: true, entry: { select: { id: true, number: true } } },
      orderBy: { createdAt: 'asc' },
    });
    const standings = await entryStandings(db, links.map((l) => l.entry.id));
    for (const l of links) {
      const status = standings.get(l.entry.id)?.standing;
      if (!status) continue;
      const list = map.get(l.recordId) ?? [];
      list.push({ entryId: l.entry.id, number: l.entry.number, status });
      map.set(l.recordId, list);
    }
    return map;
  }

  /** The links of each entry, with the record's title. */
  async linksOf(entryIds: string[]): Promise<Map<string, EntryLinkView[]>> {
    const map = new Map<string, EntryLinkView[]>();
    if (!entryIds.length) return map;
    const links = await this.prisma.journalEntryLink.findMany({ where: { entryId: { in: entryIds } }, orderBy: { createdAt: 'asc' } });
    const titles = new Map<string, string>();
    for (const type of [...new Set(links.map((l) => l.recordType as LinkedRecordType))]) {
      const ids = links.filter((l) => l.recordType === type).map((l) => l.recordId);
      for (const r of await this.records(this.prisma, type, { ids })) titles.set(`${type}:${r.id}`, r.title);
    }
    for (const l of links) {
      const list = map.get(l.entryId) ?? [];
      list.push({
        id: l.id,
        type: l.recordType as LinkedRecordType,
        recordId: l.recordId,
        reference: l.reference,
        period: l.period,
        // A deleted or cancelled record keeps its link and reference; only its title is gone.
        title: titles.get(`${l.recordType}:${l.recordId}`) ?? 'Deleted or cancelled record',
      });
      map.set(l.entryId, list);
    }
    return map;
  }

  /** Records that can be linked, newest first, with the entries they are already in. */
  async linkable(type: LinkedRecordType, q?: string): Promise<LinkableRecordView[]> {
    const rows = await this.records(this.prisma, type, { q });
    const refs = await this.refsFor(type, rows.map((r) => r.id));
    return rows.map((r) => ({ type, id: r.id, reference: r.reference, title: r.title, date: r.date, amount: r.amount, postedIn: refs.get(r.id) ?? [] }));
  }

  /**
   * Links one record to an entry, inside the caller's transaction. A record that another standing entry already holds (for a
   * subscription: for the same month) is refused unless `confirmDuplicate` says it really is a second posting.
   */
  async linkTx(
    tx: Prisma.TransactionClient,
    actorId: string,
    entry: { id: string; number: string; entryDate: string },
    link: RecordLinkInput,
    confirmDuplicate: boolean,
    client: RequestInfo,
  ): Promise<void> {
    const record = await this.record(tx, link.type, link.id);
    const period = link.type === 'subscription' ? monthOf(entry.entryDate) : '';
    // Two people linking the same record at the same moment: the second one waits and then sees the first link.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`ledger-link:${link.type}:${link.id}:${period}`}))`;
    if (await tx.journalEntryLink.findUnique({ where: { entryId_recordType_recordId: { entryId: entry.id, recordType: link.type, recordId: link.id } }, select: { id: true } })) return;
    const elsewhere = ((await this.refsFor(link.type, [link.id], tx, period)).get(link.id) ?? []).filter((r) => r.entryId !== entry.id && r.status !== 'reversed');
    if (elsewhere.length && !confirmDuplicate) {
      const numbers = elsewhere.map((r) => r.number).join(', ');
      throw conflict('already_posted', `${record.reference} is already entered in ${numbers}. Link it again only if this really is a second entry for it.`, { entries: elsewhere, reference: record.reference });
    }
    await tx.journalEntryLink.create({ data: { entryId: entry.id, recordType: link.type, recordId: link.id, reference: record.reference, period, createdBy: actorId } });
    await this.audit.record(
      { actorId, action: 'finance.entry.linked', targetType: 'journal_entry', targetId: entry.number, details: { reference: record.reference, type: link.type, duplicate: elsewhere.length > 0 }, ...client },
      tx,
    );
  }

  async unlink(actor: Actor, entryId: string, linkId: string, client: RequestInfo): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const link = await tx.journalEntryLink.findFirst({ where: { id: linkId, entryId }, include: { entry: { select: { number: true } } } });
      if (!link) throw notFound('The link');
      await tx.journalEntryLink.delete({ where: { id: linkId } });
      await this.audit.record({ actorId: actor.id, action: 'finance.entry.unlinked', targetType: 'journal_entry', targetId: link.entry.number, details: { reference: link.reference, type: link.recordType }, ...client }, tx);
    });
  }
}
