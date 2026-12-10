import { Injectable } from '@nestjs/common';
import { SYSTEM_ACCOUNT_ROLE_RULES, systemAccountRoleSchema } from '@aceva/contracts';
import type { AccountView, BankAccountView, ExchangeRateView, FinanceSettingsView, PartyView, FinanceProjectView, SystemAccountRoleKey, SystemAccountRoleRule, SystemAccountRoleView } from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import { AuditService } from '../access/audit.service';
import type { RequestInfo } from '../access/decorators';
import { CryptoService } from '../auth/crypto.service';
import { StepUpService } from '../auth/step-up.service';
import { dbRuleError, isUniqueViolation } from '../common/db-rules';
import { dec, money, ZERO } from '../common/money';
import { dayOf, dbDate } from '../common/pakistan-time';
import type { Currency, FinanceProject, LedgerAccount, Party, Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { roleAllowedForGroup, type StatementRole } from '../statements/rules/statement-roles';
import { badRequest, conflict, forbidden, notFound } from './finance-errors';
import type { SystemAccountRole } from './ledger-posting.port';
import { LedgerQueryService, naturalSign } from './ledger-query.service';

const mask = (last4: string | null | undefined) => (last4 ? `•••• ${last4}` : null);
const projectView = (p: FinanceProject): FinanceProjectView => ({ id: p.id, code: p.code, name: p.name, notes: p.notes, active: !p.archivedAt });

/** Typed by the posting port: a role the automatic postings use without a rule here does not compile. */
const ROLE_RULES: Record<SystemAccountRole, SystemAccountRoleRule> = SYSTEM_ACCOUNT_ROLE_RULES;

/**
 * Chart of accounts, bank accounts, clients and vendors, projects, exchange rates, approval limits and finance settings.
 * The chart here is a DEVELOPMENT chart: the accountant owns the real one (plan section 13); changes are logged.
 */
@Injectable()
export class MasterDataService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly crypto: CryptoService,
    private readonly stepUp: StepUpService,
    private readonly ledger: LedgerQueryService,
  ) {}

  // ------------------------------------------------------------------------------------------------- chart of accounts

  async accounts(): Promise<AccountView[]> {
    const [rows, balances] = await Promise.all([
      this.prisma.ledgerAccount.findMany({ orderBy: { code: 'asc' }, include: { children: { where: { archivedAt: null }, select: { id: true }, take: 1 } } }),
      this.ledger.balances(),
    ]);
    return rows.map((a) => this.accountView(a, a.children.length > 0, balances.get(a.id)));
  }

  private accountView(a: LedgerAccount, isHeader: boolean, b?: { baseDebit: Prisma.Decimal; baseCredit: Prisma.Decimal; foreign: Prisma.Decimal }): AccountView {
    const sign = naturalSign(a.group);
    return {
      id: a.id,
      code: a.code,
      name: a.name,
      group: a.group,
      parentId: a.parentId,
      currency: a.currency,
      isBank: a.isBank,
      isHeader,
      requiresOwnerApproval: a.requiresOwnerApproval,
      isOci: a.isOci,
      systemRole: a.systemRole,
      notes: a.notes,
      statementRole: a.statementRole,
      active: !a.archivedAt,
      balance: money(b ? b.baseDebit.minus(b.baseCredit).times(sign) : 0),
      foreignBalance: a.currency === 'USD' ? money(b ? b.foreign.times(sign) : 0) : null,
    };
  }

  /**
   * Module 10 role rules shared by create and update: the role must fit the account's group (400 role_group_mismatch, the same table
   * the database checks) and a bank account is cash (400 bank_role_must_be_cash). Empty ("not mapped yet") fits every group.
   */
  private assertRoleFits(group: AccountView['group'], role: StatementRole | null, isBank: boolean): void {
    if (role !== null && !roleAllowedForGroup(role, group)) {
      throw badRequest('role_group_mismatch', `The statement role ${role} does not fit an account in the ${group} group`);
    }
    if (isBank && role !== 'cash') throw badRequest('bank_role_must_be_cash', 'A bank account is cash: its statement role must be cash');
  }

  /** Other comprehensive income lives on equity accounts only (M10-D2). The database refuses the flag anywhere else. */
  private assertOciFits(group: AccountView['group'], isOci: boolean | undefined): void {
    if (isOci && group !== 'equity') throw badRequest('oci_equity_only', 'Other comprehensive income is only valid on an equity account');
  }

  /**
   * True when the account has a posted line dated in a closed month. Its statement mapping (role, OCI flag, bank flag) is then locked:
   * changing it would change the figures of a closed month and its snapshots. The same rule is a trigger on ledger_accounts
   * (`mapping_locked`), which stays the backstop.
   */
  private async hasClosedMonthPostings(accountId: string): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<Array<{ locked: boolean }>>`
      SELECT EXISTS (
        SELECT 1 FROM journal_lines l
        JOIN journal_entries e ON e.id = l.entry_id
        JOIN finance_periods p ON p.month = to_char(e.entry_date, 'YYYY-MM')
        WHERE l.account_id = ${accountId}::uuid AND e.status = 'posted' AND p.status = 'closed'
      ) AS locked`;
    return rows[0]?.locked === true;
  }

  async createAccount(
    actor: Actor,
    dto: { code: string; name: string; group: AccountView['group']; parentId?: string; currency: Currency; requiresOwnerApproval?: boolean; isOci?: boolean; notes?: string; statementRole?: StatementRole | null },
    client: RequestInfo,
    bank?:{ bankName: string; accountNumber: string },
  ): Promise<AccountView> {
    // Module 10: the statement role. Not sent: a bank account is cash, income is revenue, expense is expense, anything else stays empty
    // for the accountant (design 3.2). A bank account is always cash, so an empty choice means cash there.
    const statementRole: StatementRole | null = bank
      ? (dto.statementRole ?? 'cash')
      : dto.statementRole !== undefined
        ? dto.statementRole
        : dto.group === 'income'
          ? 'revenue'
          : dto.group === 'expense'
            ? 'expense'
            : null;
    this.assertRoleFits(dto.group, statementRole, !!bank);
    this.assertOciFits(dto.group, dto.isOci);
    // Share capital and loan entries are reported to the Owner (decision D26: the Director approves them, the Owner only views).
    // Equity accounts always carry the flag; nobody creates a capital-group account without it.
    const parent = dto.parentId ? await this.prisma.ledgerAccount.findUnique({ where: { id: dto.parentId }, include: { _count: { select: { lines: true } } } }) : null;
    // A sub-account of an account that needs Owner approval (for example under 2500 Loans) needs it too; it cannot be
    // switched off (decision D22; the database enforces the same rule).
    if (parent?.requiresOwnerApproval && dto.requiresOwnerApproval === false) {
      throw conflict('owner_approval_inherited', `Account ${parent.code} needs Owner approval, so its sub-accounts need it too`);
    }
    const ownerFlag = parent?.requiresOwnerApproval ? true : (dto.requiresOwnerApproval ?? dto.group === 'equity');
    if (!ownerFlag && dto.group === 'equity') {
      throw forbidden('owner_flag_locked', 'An equity account is always reported to the Owner; the flag cannot be left off');
    }
    if (dto.parentId) {
      if (!parent || parent.archivedAt) throw badRequest('unknown_account', 'The parent account does not exist');
      if (parent.group !== dto.group) throw badRequest('invalid_parent', 'The parent account must be in the same group');
      if (parent._count.lines > 0) throw conflict('parent_has_postings', 'The parent account already has postings; it cannot become a group header');
      // A group header takes no postings, so an account that automatic postings use cannot become one.
      if (parent.systemRole) throw conflict('system_account', `Account ${parent.code} is used by automatic postings (${parent.systemRole}); it cannot have sub-accounts`);
    }
    try {
      const created = await this.prisma.$transaction(async (tx) => {
        const a = await tx.ledgerAccount.create({
          data: {
            code: dto.code,
            name: dto.name.trim(),
            group: dto.group,
            parentId: dto.parentId ?? null,
            currency: dto.currency,
            isBank: !!bank,
            requiresOwnerApproval: ownerFlag,
            isOci: dto.isOci ?? false,
            notes: dto.notes?.trim() || null,
            statementRole,
            createdBy: actor.id,
            updatedBy: actor.id,
          },
        });
        if (bank) await this.writeBankDetails(tx, a.id, bank, actor.id);
        await this.audit.record(
          {
            actorId: actor.id,
            action: bank ? 'finance.bank_account.created' : 'finance.account.created',
            targetType: 'ledger_account',
            targetId: a.code,
            details: { group: a.group, currency: a.currency, name: a.name, statementRole: a.statementRole },
            ...client,
          },
          tx,
        );
        return a;
      });
      return this.accountView(created, false);
    } catch (error) {
      if (isUniqueViolation(error)) throw conflict('code_taken', `Account code ${dto.code} is already used`);
      throw dbRuleError(error) ?? error;
    }
  }

  async updateAccount(
    actor: Actor,
    id: string,
    dto: { name?: string; archived?: boolean; requiresOwnerApproval?: boolean; isOci?: boolean; statementRole?: StatementRole | null; reason: string },
    client: RequestInfo,
  ): Promise<AccountView> {
    const a = await this.prisma.ledgerAccount.findUnique({ where: { id } });
    if (!a) throw notFound('Account');
    if (dto.archived === true && !a.archivedAt) {
      if (a.systemRole) throw conflict('system_account', `Account ${a.code} is used by automatic postings (${a.systemRole}); map the role to another account first`);
      const balance = (await this.ledger.balances({}, [id])).get(id);
      if (balance && !balance.baseDebit.equals(balance.baseCredit)) throw conflict('account_has_balance', `Account ${a.code} still has a balance`);
      const open = await this.prisma.journalLine.count({ where: { accountId: id, entry: { status: { in: ['draft', 'pending_approval'] } } } });
      if (open) throw conflict('account_in_use', `Account ${a.code} is used by entries that are not posted yet`);
    }
    const data: Prisma.LedgerAccountUpdateInput = { updatedBy: actor.id };
    const changed: Record<string, unknown> = {};
    if (dto.name !== undefined && dto.name.trim() !== a.name) {
      data.name = dto.name.trim();
      changed.name = { from: a.name, to: dto.name.trim() };
    }
    if (dto.archived !== undefined && dto.archived !== !!a.archivedAt) {
      data.archivedAt = dto.archived ? new Date() : null;
      changed.archived = dto.archived;
    }
    if (dto.requiresOwnerApproval !== undefined && dto.requiresOwnerApproval !== a.requiresOwnerApproval) {
      // The "reported to the Owner" flag can be added, never removed: the Owner reads the capital and loan entries.
      if (!dto.requiresOwnerApproval) throw forbidden('owner_flag_locked', 'The report-to-Owner flag of an account can only be added, never removed');
      data.requiresOwnerApproval = dto.requiresOwnerApproval;
      changed.requiresOwnerApproval = dto.requiresOwnerApproval;
    }
    if (dto.isOci !== undefined && dto.isOci !== a.isOci) {
      this.assertOciFits(a.group, dto.isOci);
      data.isOci = dto.isOci;
      changed.isOci = dto.isOci;
    }
    // Module 10: the statement role. Finance may change it with a reason (logged); it must fit the group, and it is locked once the
    // account has posted lines in a closed month (the database trigger says the same, after this check).
    const roleChanges = dto.statementRole !== undefined && dto.statementRole !== a.statementRole;
    if (roleChanges) {
      this.assertRoleFits(a.group, dto.statementRole ?? null, a.isBank);
      data.statementRole = dto.statementRole ?? null;
      changed.statementRole = { from: a.statementRole, to: dto.statementRole ?? null };
    }
    if ((roleChanges || 'isOci' in changed) && (await this.hasClosedMonthPostings(id))) {
      throw conflict('mapping_locked', `Account ${a.code} has posted lines in a closed month, so its statement mapping cannot change. Reopen that month first.`);
    }
    let updated: LedgerAccount;
    try {
      updated = await this.prisma.$transaction(async (tx) => {
        const row = await tx.ledgerAccount.update({ where: { id }, data });
        await this.audit.record({ actorId: actor.id, action: 'finance.account.updated', targetType: 'ledger_account', targetId: a.code, reason: dto.reason, details: changed as Prisma.InputJsonValue, ...client }, tx);
        return row;
      });
    } catch (error) {
      throw dbRuleError(error) ?? error; // a trigger refusal that raced past the checks above (mapping_locked, owner_approval_inherited)
    }
    const children = await this.prisma.ledgerAccount.count({ where: { parentId: id, archivedAt: null } });
    return this.accountView(updated, children > 0, (await this.ledger.balances({}, [id])).get(id));
  }

  /**
   * Saves the note of an account (a bank account is a ledger account, so this is its note too). A blank note clears it. A note
   * is not accounting data: no reason, no "confirm again", and nothing but the note changes. The log never holds the text.
   */
  async setAccountNotes(actor: Actor, id: string, dto: { notes: string }, client: RequestInfo): Promise<AccountView> {
    const a = await this.prisma.ledgerAccount.findUnique({ where: { id } });
    if (!a) throw notFound('Account');
    const notes = dto.notes.trim() || null;
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.ledgerAccount.update({ where: { id }, data: { notes, updatedBy: actor.id } });
      await this.audit.record({ actorId: actor.id, action: 'finance.account.notes_updated', targetType: 'ledger_account', targetId: a.code, details: { cleared: notes === null }, ...client }, tx);
      return row;
    });
    const children = await this.prisma.ledgerAccount.count({ where: { parentId: id, archivedAt: null } });
    return this.accountView(updated, children > 0, (await this.ledger.balances({}, [id])).get(id));
  }

  // ------------------------------------------------------------------------------------------------- system account roles

  /** Every role the automatic postings use, with the account that holds it (null = still to be assigned). */
  async systemAccountRoles(): Promise<SystemAccountRoleView[]> {
    const holders = await this.prisma.ledgerAccount.findMany({ where: { systemRole: { not: null } }, select: { id: true, code: true, name: true, systemRole: true } });
    return systemAccountRoleSchema.options.map((role) => {
      const held = holders.find((a) => a.systemRole === role);
      const rule = ROLE_RULES[role];
      return { role, label: rule.label, groups: [...rule.groups], carriesBalance: rule.carriesBalance, account: held ? { id: held.id, code: held.code, name: held.name } : null };
    });
  }

  /**
   * Gives a role to an account, or moves it there. A finance-wide setting (decision D26): the Director only
   * (finance.authority_manage), with "confirm again" and a reason, logged. Existing postings are never changed, and a
   * move that would split what is still owed or outstanding between two accounts is refused.
   */
  async assignSystemAccountRole(actor: Actor, role: SystemAccountRoleKey, dto: { accountId: string; reason: string }, sessionId: string | null, client: RequestInfo): Promise<SystemAccountRoleView[]> {
    await this.stepUp.require(actor, sessionId, 'finance.account_role.assign', { type: 'settings', id: `account_role:${role}` }, client);
    const rule = ROLE_RULES[role];
    try {
      await this.prisma.$transaction(async (tx) => {
        // One role change at a time. No journal line is written while the checks below run, and a posting that is already
        // writing its lines is waited for, so it is counted.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('ledger_accounts.system_role'))`;
        await tx.$executeRaw`LOCK TABLE journal_lines IN SHARE MODE`;

        const target = await tx.ledgerAccount.findUnique({ where: { id: dto.accountId }, include: { children: { where: { archivedAt: null }, select: { id: true }, take: 1 } } });
        if (!target) throw notFound('Account');
        if (target.systemRole === role) throw conflict('role_unchanged', `Account ${target.code} already has this role`);
        if (target.systemRole) throw conflict('account_has_role', `Account ${target.code} already has the role "${target.systemRole}"; an account has one role`);
        const wrong = (message: string) => badRequest('invalid_account_for_role', `Account ${target.code} cannot be used for "${role}": ${message}`);
        if (target.archivedAt) throw wrong('it is archived');
        if (!rule.groups.includes(target.group)) throw wrong(`the role needs an account of the group ${rule.groups.join(' or ')}`);
        if (target.isBank) throw wrong('it is a bank account');
        if (target.currency !== 'PKR') throw wrong('it must be a PKR account');
        if (target.children.length) throw wrong('it groups other accounts and takes no postings');

        const current = await tx.ledgerAccount.findUnique({ where: { systemRole: role }, select: { id: true, code: true } });
        if (current) {
          // A rejected entry never counts. A draft or an entry waiting for approval still can be posted later.
          const blocking = await tx.journalLine.count({
            where: { accountId: current.id, entry: { status: { in: rule.carriesBalance ? ['draft', 'pending_approval', 'posted'] : ['draft', 'pending_approval'] } } },
          });
          if (blocking && rule.carriesBalance) {
            throw conflict('role_account_in_use', `Account ${current.code} already has entries. Later postings clear what it holds, so the role "${role}" stays on it.`);
          }
          if (blocking) throw conflict('account_in_use', `Account ${current.code} is used by entries that are not posted yet; post or reject them first`);
          // The old account first: a role is on one account at a time (unique in the database).
          await tx.ledgerAccount.update({ where: { id: current.id }, data: { systemRole: null, updatedBy: actor.id } });
        }
        await tx.ledgerAccount.update({ where: { id: target.id }, data: { systemRole: role, updatedBy: actor.id } });
        await this.audit.record(
          { actorId: actor.id, action: 'finance.account_role.assigned', targetType: 'ledger_account', targetId: target.code, reason: dto.reason, details: { role, before: { account: current?.code ?? null }, after: { account: target.code } }, ...client },
          tx,
        );
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw conflict('state_changed', 'The role changed meanwhile; reload it');
      throw error;
    }
    return this.systemAccountRoles();
  }

  // ------------------------------------------------------------------------------------------------- bank accounts

  async bankAccounts(): Promise<BankAccountView[]> {
    const rows = await this.prisma.ledgerAccount.findMany({ where: { isBank: true }, include: { bank: true }, orderBy: { code: 'asc' } });
    const balances = await this.ledger.balances({}, rows.map((r) => r.id));
    return rows.map((a) => {
      const b = balances.get(a.id);
      return {
        id: a.id,
        code: a.code,
        name: a.name,
        currency: a.currency,
        bankName: a.bank?.bankName ?? null,
        accountNumberMasked: mask(a.bank?.accountNumberLast4),
        notes: a.notes,
        active: !a.archivedAt,
        balance: money(b ? b.baseDebit.minus(b.baseCredit) : 0),
        foreignBalance: a.currency === 'USD' ? money(b?.foreign ?? 0) : null,
      };
    });
  }

  async createBankAccount(actor: Actor, dto: { code: string; name: string; currency: Currency; bankName: string; accountNumber: string; notes?: string }, client: RequestInfo) {
    await this.createAccount(actor, { code: dto.code, name: dto.name, group: 'asset', currency: dto.currency, notes: dto.notes }, client, { bankName: dto.bankName, accountNumber: dto.accountNumber });
    return (await this.bankAccounts()).find((b) => b.code === dto.code)!;
  }

  async setBankDetails(actor: Actor, id: string, dto: { bankName: string; accountNumber: string; reason: string }, client: RequestInfo) {
    const a = await this.prisma.ledgerAccount.findUnique({ where: { id } });
    if (!a || !a.isBank) throw notFound('Bank account');
    await this.prisma.$transaction(async (tx) => {
      await this.writeBankDetails(tx, id, dto, actor.id);
      // Never the number in the log: only that it changed.
      await this.audit.record({ actorId: actor.id, action: 'finance.bank_account.details_changed', targetType: 'ledger_account', targetId: a.code, reason: dto.reason, details: { bankName: dto.bankName.trim() }, ...client }, tx);
    });
    return (await this.bankAccounts()).find((b) => b.id === id)!;
  }

  private async writeBankDetails(tx: Prisma.TransactionClient, accountId: string, d: { bankName: string; accountNumber: string }, actorId: string) {
    const number = d.accountNumber.replace(/\s+/g, '').trim();
    const data = { bankName: d.bankName.trim(), accountNumberEncrypted: this.crypto.encrypt(number), accountNumberLast4: number.slice(-4), updatedBy: actorId };
    await tx.bankAccountDetail.upsert({ where: { accountId }, create: { accountId, ...data, createdBy: actorId }, update: data });
  }

  /** The full account number: "confirm again" first, and every reveal is logged (the number never is). */
  async revealBankNumber(actor: Actor, id: string, sessionId: string | null, client: RequestInfo): Promise<{ value: string }> {
    const a = await this.prisma.ledgerAccount.findUnique({ where: { id }, include: { bank: true } });
    if (!a || !a.isBank) throw notFound('Bank account');
    await this.stepUp.require(actor, sessionId, 'finance.bank_number.reveal', { type: 'ledger_account', id: a.code }, client);
    if (!a.bank) throw notFound('Bank details');
    const value = this.crypto.decrypt(a.bank.accountNumberEncrypted);
    await this.audit.record({ actorId: actor.id, action: 'finance.bank_number.revealed', targetType: 'ledger_account', targetId: a.code, ...client });
    return { value };
  }

  // ------------------------------------------------------------------------------------------------- clients and vendors

  async parties(q: { page: number; pageSize: number; kind?: 'client' | 'vendor'; q?: string; includeArchived?: 'true' | 'false' }) {
    const where: Prisma.PartyWhereInput = {
      ...(q.kind ? { kind: q.kind } : {}),
      ...(q.includeArchived === 'true' ? {} : { archivedAt: null }),
      ...(q.q ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { email: { contains: q.q, mode: 'insensitive' } }] } : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.party.count({ where }),
      this.prisma.party.findMany({ where, orderBy: [{ kind: 'asc' }, { name: 'asc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    ]);
    return { items: await this.partyViews(rows), total, page: q.page, pageSize: q.pageSize };
  }

  async party(id: string): Promise<PartyView> {
    const p = await this.prisma.party.findUnique({ where: { id } });
    if (!p) throw notFound('Client or vendor');
    return (await this.partyViews([p]))[0];
  }

  /** Balance = posted lines tagged with the party on the receivable (clients) or payable (vendors) account. */
  private async partyViews(rows: Party[]): Promise<PartyView[]> {
    if (!rows.length) return [];
    const roles = await this.prisma.ledgerAccount.findMany({ where: { systemRole: { in: ['accounts_receivable', 'accounts_payable'] } }, select: { id: true, systemRole: true } });
    const sums = await this.prisma.journalLine.groupBy({
      by: ['partyId', 'accountId'],
      where: { partyId: { in: rows.map((r) => r.id) }, accountId: { in: roles.map((r) => r.id) }, entry: { status: 'posted' } },
      _sum: { baseDebit: true, baseCredit: true },
    });
    const ar = roles.find((r) => r.systemRole === 'accounts_receivable')?.id;
    const ap = roles.find((r) => r.systemRole === 'accounts_payable')?.id;
    return rows.map((p) => {
      let balance = ZERO;
      for (const s of sums.filter((x) => x.partyId === p.id)) {
        const net = dec(s._sum.baseDebit).minus(dec(s._sum.baseCredit));
        if (p.kind === 'client' && s.accountId === ar) balance = balance.plus(net);
        if (p.kind === 'vendor' && s.accountId === ap) balance = balance.minus(net);
      }
      return { id: p.id, kind: p.kind, name: p.name, email: p.email, phone: p.phone, country: p.country, address: p.address, currency: p.currency, notes: p.notes, active: !p.archivedAt, balance: money(balance) };
    });
  }

  async createParty(actor: Actor, dto: { kind: 'client' | 'vendor'; name: string; email?: string; phone?: string; country?: string; address?: string; currency: Currency; notes?: string }, client: RequestInfo): Promise<PartyView> {
    const p = await this.prisma.$transaction(async (tx) => {
      const row = await tx.party.create({ data: { ...dto, name: dto.name.trim(), notes: dto.notes?.trim() || null, createdBy: actor.id, updatedBy: actor.id } });
      await this.audit.record({ actorId: actor.id, action: 'finance.party.created', targetType: 'party', targetId: row.id, details: { kind: row.kind, name: row.name }, ...client }, tx);
      return row;
    });
    return (await this.partyViews([p]))[0];
  }

  async updateParty(actor: Actor, id: string, dto: { name?: string; email?: string; phone?: string; country?: string; address?: string; currency?: Currency; notes?: string; archived?: boolean }, client: RequestInfo): Promise<PartyView> {
    const existing = await this.prisma.party.findUnique({ where: { id } });
    if (!existing) throw notFound('Client or vendor');
    const { archived, notes, ...fields } = dto;
    const p = await this.prisma.$transaction(async (tx) => {
      const row = await tx.party.update({
        where: { id },
        // Notes: left out = unchanged, blank = cleared, text = replaced.
        data: { ...fields, ...(notes === undefined ? {} : { notes: notes.trim() || null }), ...(archived === undefined ? {} : { archivedAt: archived ? (existing.archivedAt ?? new Date()) : null }), updatedBy: actor.id },
      });
      await this.audit.record({ actorId: actor.id, action: archived ? 'finance.party.archived' : 'finance.party.updated', targetType: 'party', targetId: id, details: { fields: Object.keys(dto) }, ...client }, tx);
      return row;
    });
    return (await this.partyViews([p]))[0];
  }

  // ------------------------------------------------------------------------------------------------- projects

  async projects(includeArchived = false): Promise<FinanceProjectView[]> {
    const rows = await this.prisma.financeProject.findMany({ where: includeArchived ? {} : { archivedAt: null }, orderBy: { code: 'asc' } });
    return rows.map(projectView);
  }

  async createProject(actor: Actor, dto: { code: string; name: string; notes?: string }, client: RequestInfo): Promise<FinanceProjectView> {
    try {
      const p = await this.prisma.$transaction(async (tx) => {
        const row = await tx.financeProject.create({ data: { code: dto.code.toUpperCase(), name: dto.name.trim(), notes: dto.notes?.trim() || null, createdBy: actor.id, updatedBy: actor.id } });
        await this.audit.record({ actorId: actor.id, action: 'finance.project.created', targetType: 'finance_project', targetId: row.code, ...client }, tx);
        return row;
      });
      return projectView(p);
    } catch (error) {
      if (isUniqueViolation(error)) throw conflict('code_taken', `Project code ${dto.code} is already used`);
      throw error;
    }
  }

  async updateProject(actor: Actor, id: string, dto: { name?: string; notes?: string; archived?: boolean }, client: RequestInfo): Promise<FinanceProjectView> {
    const existing = await this.prisma.financeProject.findUnique({ where: { id } });
    if (!existing) throw notFound('Project');
    const p = await this.prisma.$transaction(async (tx) => {
      const row = await tx.financeProject.update({
        where: { id },
        // Notes: left out = unchanged, blank = cleared, text = replaced.
        data: { ...(dto.name ? { name: dto.name.trim() } : {}), ...(dto.notes === undefined ? {} : { notes: dto.notes.trim() || null }), ...(dto.archived === undefined ? {} : { archivedAt: dto.archived ? (existing.archivedAt ?? new Date()) : null }), updatedBy: actor.id },
      });
      await this.audit.record({ actorId: actor.id, action: 'finance.project.updated', targetType: 'finance_project', targetId: row.code, details: { fields: Object.keys(dto) }, ...client }, tx);
      return row;
    });
    return projectView(p);
  }

  // ------------------------------------------------------------------------------------------------- exchange rates

  async rates(from?: string, to?: string): Promise<ExchangeRateView[]> {
    const rows = await this.prisma.exchangeRate.findMany({
      where: { ...(from || to ? { rateDate: { ...(from ? { gte: dbDate(from) } : {}), ...(to ? { lte: dbDate(to) } : {}) } } : {}) },
      orderBy: { rateDate: 'desc' },
      take: 400,
    });
    return rows.map((r) => ({ id: r.id, date: dayOf(r.rateDate), currency: 'USD' as const, rate: dec(r.rate).toFixed(6), source: r.source }));
  }

  /** One rate per currency per day. A saved rate is not changed later (each entry keeps the rate it used anyway). */
  async createRate(actor: Actor, dto: { date: string; rate: string; source?: string }, client: RequestInfo): Promise<ExchangeRateView> {
    try {
      const r = await this.prisma.$transaction(async (tx) => {
        const row = await tx.exchangeRate.create({ data: { currency: 'USD', rateDate: dbDate(dto.date), rate: dec(dto.rate), source: dto.source ?? null, createdBy: actor.id } });
        await this.audit.record({ actorId: actor.id, action: 'finance.rate.created', targetType: 'exchange_rate', targetId: `USD:${dto.date}`, details: { rate: dec(dto.rate).toFixed(6) }, ...client }, tx);
        return row;
      });
      return { id: r.id, date: dayOf(r.rateDate), currency: 'USD', rate: dec(r.rate).toFixed(6), source: r.source };
    } catch (error) {
      if (isUniqueViolation(error)) throw conflict('rate_exists', `A USD rate is already saved for ${dto.date}`);
      throw error;
    }
  }

  // ------------------------------------------------------------------------------------------------- settings (temporary home until Module 12)

  async financeSettings(): Promise<FinanceSettingsView> {
    const settings = await this.savedFinanceSettings();
    if (!settings) throw notFound('Finance settings');
    return settings;
  }

  /** Null until the first save (a new database has no finance settings row). */
  private async savedFinanceSettings(): Promise<FinanceSettingsView | null> {
    const s = await this.prisma.financeSetting.findUnique({ where: { id: 1 } });
    return s ? { stepUpAbove: money(s.stepUpAbove), ownerNotifyAbove: money(s.ownerNotifyAbove), financeYearStartMonth: s.financeYearStartMonth } : null;
  }

  async setFinanceSettings(actor: Actor, dto: { stepUpAbove: string; ownerNotifyAbove: string; financeYearStartMonth: number; reason: string }, sessionId: string | null, client: RequestInfo): Promise<FinanceSettingsView> {
    // Decision D26: the Director changes finance-wide settings (permission finance.authority_manage), with "confirm again" and a reason. The Owner only views.
    await this.stepUp.require(actor, sessionId, 'finance.settings.change', { type: 'settings', id: 'finance' }, client);
    const before = await this.savedFinanceSettings(); // null on the first save
    await this.prisma.$transaction(async (tx) => {
      await tx.financeSetting.upsert({
        where: { id: 1 },
        create: { id: 1, stepUpAbove: dec(dto.stepUpAbove), ownerNotifyAbove: dec(dto.ownerNotifyAbove), financeYearStartMonth: dto.financeYearStartMonth, updatedBy: actor.id },
        update: { stepUpAbove: dec(dto.stepUpAbove), ownerNotifyAbove: dec(dto.ownerNotifyAbove), financeYearStartMonth: dto.financeYearStartMonth, updatedBy: actor.id },
      });
      await this.audit.record(
        { actorId: actor.id, action: 'finance.settings.changed', targetType: 'settings', targetId: 'finance', reason: dto.reason, details: { before: before ? { ...before } : null, after: { stepUpAbove: money(dto.stepUpAbove), ownerNotifyAbove: money(dto.ownerNotifyAbove), financeYearStartMonth: dto.financeYearStartMonth } }, ...client },
        tx,
      );
    });
    return this.financeSettings();
  }
}
