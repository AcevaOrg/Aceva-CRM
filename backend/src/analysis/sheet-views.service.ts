import { HttpException, Injectable, Logger } from '@nestjs/common';
import type { SheetSavedView, SheetViewCreateRequest, SheetViewUpdateRequest } from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import { AuditService } from '../access/audit.service';
import type { RequestInfo } from '../access/decorators';
import { isUniqueViolation } from '../common/db-rules';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  BUILT_IN_VIEWS,
  assertMayChangeView,
  assertViewLimit,
  assertViewNameFree,
  findBuiltInView,
  isBuiltInViewId,
  mayChangeView,
  normalizeViewName,
  orderViews,
  parseViewDefinition,
  sheetViewDefinitionSchema,
  type SheetViewDefinition,
} from './rules/sheet-view-rules';
import { sheetConflict, sheetNotFound } from './rules/sheet-rule-error';
import { sheetRuleToHttp, sheetRulesSync } from './sheet-http';

/** The audit actions of the saved views (design 5.2). */
export const SHEET_VIEW_SAVED = 'finance.sheet.view_saved';
export const SHEET_VIEW_UPDATED = 'finance.sheet.view_updated';
export const SHEET_VIEW_DELETED = 'finance.sheet.view_deleted';
const AUDIT_TARGET = 'sheet_view';

/** A stored view row as the service reads it. */
interface ViewRow {
  id: string;
  ownerId: string;
  name: string;
  shared: boolean;
  definition: Prisma.JsonValue;
  updatedAt: Date;
}

type Tx = Prisma.TransactionClient;

/**
 * Module 11: saved views of the spreadsheet (design 3.1, 4.7, 5.2, D11).
 *
 * A view is a screen preference, not a financial record: the filters, the grid's own filters, the sort, the column widths and frozen
 * columns, and the totals function under each column. It holds ids and settings only, never names or amounts. The Owner may save
 * personal views too (a view is not a company setting).
 *
 *   - private to its owner unless the owner shares it; a shared view is read by every holder of `sheet.view` and changed by its owner
 *     only (403 `not_owner`); a private view of someone else answers 404, so its existence is not revealed;
 *   - five built-in views are code, not rows: never changed (409 `built_in`);
 *   - at most 50 per person (409 `view_limit`); a name is unique per person without regard to capitals (409 `view_name_taken`);
 *   - saving, changing and deleting are audited (`finance.sheet.view_saved`, `.view_updated`, `.view_deleted`: the name and the share
 *     switch, never the definition's contents); reading is not audited (design D13).
 *
 * The rules (names, limit, definition, who may do what) are the pure ones of `rules/sheet-view-rules.ts`; this class only loads,
 * stores and audits. A new view and its count are made under one advisory lock per owner, so two quick saves cannot pass the limit.
 */
@Injectable()
export class SheetViewsService {
  private readonly log = new Logger('SheetViews');

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // ----------------------------------------------------------------------------------------------------------------- list

  /** `GET /sheet/views`: the built-in views first, then mine, then the views others shared (each group by name). */
  async list(actor: Actor): Promise<SheetSavedView[]> {
    const rows = await this.prisma.sheetView.findMany({ where: { OR: [{ ownerId: actor.id }, { shared: true }] } });
    const owners = await this.ownerEmpIds(this.prisma, rows.map((r) => r.ownerId));
    const saved: SheetSavedView[] = [];
    for (const row of rows) {
      const view = this.viewOf(row, owners.get(row.ownerId) ?? null, actor);
      if (view !== null) saved.push(view);
    }
    const builtIn = BUILT_IN_VIEWS.map((v): SheetSavedView => ({ id: v.id, name: v.name, definition: v.definition, shared: false, builtIn: true, mine: false, ownerEmpId: null, updatedAt: null }));
    return orderViews([...builtIn, ...saved], actor.empId);
  }

  // ----------------------------------------------------------------------------------------------------------------- create

  /** `POST /sheet/views`: 201 with the new view. 409 `view_name_taken`, 409 `view_limit`, 400 `invalid_name`, `invalid_view`, `view_too_large`. */
  async create(actor: Actor, body: SheetViewCreateRequest, client: RequestInfo): Promise<SheetSavedView> {
    const { name, definition } = sheetRulesSync(() => ({ name: normalizeViewName(body.name), definition: parseViewDefinition(body.definition) }));
    const shared = body.shared === true;
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        // The limit and the name are checked and the row is added under one lock per owner.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sheet_view:${actor.id}`}::text))`;
        const mine = await tx.sheetView.findMany({ where: { ownerId: actor.id }, select: { name: true } });
        sheetRulesSync(() => {
          assertViewLimit(mine.length);
          assertViewNameFree(name, mine.map((v) => v.name));
        });
        const created = await tx.sheetView.create({
          data: { ownerId: actor.id, name, shared, definition: definition as unknown as Prisma.InputJsonValue, createdBy: actor.id, updatedBy: actor.id },
        });
        await this.audit.record({ actorId: actor.id, action: SHEET_VIEW_SAVED, targetType: AUDIT_TARGET, targetId: created.id, details: { name, shared }, ...client }, tx);
        return created;
      });
      return this.mustView(row, actor);
    } catch (error) {
      throw this.nameClash(error, name) ?? sheetRuleToHttp(error);
    }
  }

  // ----------------------------------------------------------------------------------------------------------------- update

  /**
   * `PATCH /sheet/views/:id`: rename, share or unshare, replace the definition. The owner only: 403 `not_owner` on a shared view of
   * someone else, 404 on a private one, 409 `built_in` on a built-in view.
   */
  async update(actor: Actor, id: string, body: SheetViewUpdateRequest, client: RequestInfo): Promise<SheetSavedView> {
    const row = await this.changeable(actor, id);
    const name = body.name === undefined ? row.name : sheetRulesSync(() => normalizeViewName(body.name));
    const definition = body.definition === undefined ? undefined : sheetRulesSync(() => parseViewDefinition(body.definition));
    const shared = body.shared ?? row.shared;
    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        if (name.toLowerCase() !== row.name.toLowerCase()) {
          const others = await tx.sheetView.findMany({ where: { ownerId: actor.id, id: { not: row.id } }, select: { name: true } });
          sheetRulesSync(() => assertViewNameFree(name, others.map((v) => v.name)));
        }
        const saved = await tx.sheetView.update({
          where: { id: row.id },
          data: { name, shared, ...(definition === undefined ? {} : { definition: definition as unknown as Prisma.InputJsonValue }), updatedBy: actor.id },
        });
        await this.audit.record(
          {
            actorId: actor.id,
            action: SHEET_VIEW_UPDATED,
            targetType: AUDIT_TARGET,
            targetId: row.id,
            details: { before: { name: row.name, shared: row.shared }, after: { name, shared }, definitionChanged: definition !== undefined },
            ...client,
          },
          tx,
        );
        return saved;
      });
      return this.mustView(updated, actor);
    } catch (error) {
      throw this.nameClash(error, name) ?? sheetRuleToHttp(error);
    }
  }

  // ----------------------------------------------------------------------------------------------------------------- delete

  /** `DELETE /sheet/views/:id` (204): the owner only, same refusals as `update`. */
  async remove(actor: Actor, id: string, client: RequestInfo): Promise<void> {
    const row = await this.changeable(actor, id);
    await this.prisma.$transaction(async (tx) => {
      await tx.sheetView.delete({ where: { id: row.id } });
      await this.audit.record({ actorId: actor.id, action: SHEET_VIEW_DELETED, targetType: AUDIT_TARGET, targetId: row.id, details: { name: row.name, shared: row.shared }, ...client }, tx);
    });
  }

  // ----------------------------------------------------------------------------------------------------------------- helpers

  /**
   * The row the caller may change. A built-in id is 409 `built_in` (before anything is looked up), a missing row and a private view of
   * someone else are 404, a shared view of someone else is 403 `not_owner`.
   */
  private async changeable(actor: Actor, id: string): Promise<ViewRow> {
    if (isBuiltInViewId(id)) {
      const built = findBuiltInView(id);
      if (built === undefined) throw new HttpException(sheetNotFound('View').body(), 404);
      sheetRulesSync(() => assertMayChangeView(built, actor.empId));
    }
    const row = await this.prisma.sheetView.findUnique({ where: { id } });
    if (row === null) throw new HttpException(sheetNotFound('View').body(), 404);
    const owner = (await this.ownerEmpIds(this.prisma, [row.ownerId])).get(row.ownerId) ?? null;
    sheetRulesSync(() => assertMayChangeView({ shared: row.shared, ownerEmpId: owner }, actor.empId));
    return row;
  }

  /** The Emp-ID of each owner (the owner is a foreign key in the SQL only, so there is no relation to include). */
  private async ownerEmpIds(db: Pick<Tx, 'employee'>, ids: readonly string[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const people = await db.employee.findMany({ where: { id: { in: unique } }, select: { id: true, empId: true } });
    return new Map(people.map((p) => [p.id, p.empId]));
  }

  /** A stored row as the API view, or null when its stored definition no longer passes the rules (it is then left out and logged). */
  private viewOf(row: ViewRow, ownerEmpId: string | null, actor: Actor): SheetSavedView | null {
    if (ownerEmpId === null) return null;
    let definition: SheetViewDefinition;
    try {
      definition = sheetViewDefinitionSchema.parse(row.definition);
    } catch {
      this.log.warn(`A saved view (${row.id}) has a definition that no longer passes the rules; it is left out of the list`);
      return null;
    }
    const mine = mayChangeView({ shared: row.shared, ownerEmpId }, actor.empId);
    return { id: row.id, name: row.name, definition, shared: row.shared, builtIn: false, mine, ownerEmpId, updatedAt: row.updatedAt.toISOString() };
  }

  /** The API view of a row the caller just wrote (it always passes: the definition was parsed before it was stored). */
  private async mustView(row: ViewRow, actor: Actor): Promise<SheetSavedView> {
    const owner = (await this.ownerEmpIds(this.prisma, [row.ownerId])).get(row.ownerId) ?? actor.empId;
    const view = this.viewOf(row, owner, actor);
    if (view === null) throw new Error('A view that was just saved is not valid');
    return view;
  }

  /** A unique-index refusal (two saves with one name at the same moment) is the same 409 as the check. */
  private nameClash(error: unknown, name: string): HttpException | null {
    if (error instanceof HttpException || !isUniqueViolation(error)) return null;
    return new HttpException(sheetConflict('view_name_taken', `You already have a view named "${name}"`).body(), 409);
  }
}
