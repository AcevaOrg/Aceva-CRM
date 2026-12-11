import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import type { AnchorReadClient, OutsideAnchorSource } from '../audit/audit-anchor';
import { AuditChainService } from '../audit/audit-chain.service';
import type { ChainAnchor } from '../audit/rules/audit-chain';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import { BACKUP_TARGET_TOKEN } from './backup.tokens';
import type { BackupTarget } from './backup-target';
import { DEMO_BACKUP_TARGET, MANIFEST_PREFIX, anchorInManifestText, newestManifestKeys } from './rules/backup-anchors';
import { MAX_MANIFEST_TEXT_BYTES } from './rules/backup-manifest';

/**
 * The copies of the audit chain head the backups hold, handed to the chain check (`AuditChainService.addOutsideAnchorSource`):
 *   1. the head in the newest successful `backup_runs` row (in the database);
 *   2. the head in every backup manifest the target holds (files outside the database, read through the backup target; see
 *      `rules/backup-anchors.ts`). Only while backups are switched on and the folder is usable.
 * Read only: nothing is written, moved or removed. A manifest that cannot be read or is not valid is left out (and counted in one log
 * line without its name or path). The check itself says what a copy that disagrees means: `anchor_mismatch` or `truncated`.
 */
@Injectable()
export class BackupAuditAnchors implements OutsideAnchorSource, OnModuleInit {
  readonly name = 'backup';
  private readonly logger = new Logger('BackupAnchors');

  constructor(
    private readonly chain: AuditChainService,
    @Inject(BACKUP_TARGET_TOKEN) private readonly target: BackupTarget | null,
    @Inject(ENV) private readonly env: Env,
  ) {}

  onModuleInit(): void {
    this.chain.addOutsideAnchorSource(this);
  }

  async outsideAnchors(db: AnchorReadClient): Promise<ChainAnchor[]> {
    return [...(await this.fromNewestRun(db)), ...(await this.fromManifests())];
  }

  private async fromNewestRun(db: AnchorReadClient): Promise<ChainAnchor[]> {
    const row = await db.backupRun.findFirst({
      where: { status: 'succeeded', auditHeadSeq: { not: null }, target: { not: DEMO_BACKUP_TARGET } },
      orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
      select: { auditHeadSeq: true, auditHeadHash: true },
    });
    return row?.auditHeadSeq && row.auditHeadHash ? [{ headSeq: row.auditHeadSeq, headHash: row.auditHeadHash }] : [];
  }

  private async fromManifests(): Promise<ChainAnchor[]> {
    // Only while backups are switched on: a folder left over from another database (a developer's computer) is not a copy of this log.
    // Whoever can change only the database cannot switch this off: it is the server's own configuration.
    if (this.env.BACKUP_ENABLED !== true || this.target === null) return [];
    let keys: string[];
    try {
      keys = newestManifestKeys(await this.target.list(MANIFEST_PREFIX));
    } catch (error) {
      this.logger.warn(`The backup manifests could not be listed (${(error as Error).name}): the audit check goes on without them`);
      return [];
    }
    const anchors: ChainAnchor[] = [];
    let unreadable = 0;
    for (const key of keys) {
      try {
        const anchor = anchorInManifestText(await readSmallText(await this.target.get(key), MAX_MANIFEST_TEXT_BYTES));
        if (anchor) anchors.push(anchor);
      } catch {
        unreadable += 1;
      }
    }
    if (unreadable > 0) this.logger.warn(`${unreadable} backup manifest(s) could not be read and were left out of the audit check`);
    return anchors;
  }
}

/** The text of a small object; a stream longer than `maxBytes` is stopped and refused (a manifest is a few hundred bytes). */
async function readSmallText(source: AsyncIterable<Buffer | string> & { destroy?: () => void }, maxBytes: number): Promise<string> {
  const parts: Buffer[] = [];
  let bytes = 0;
  for await (const piece of source) {
    const chunk = typeof piece === 'string' ? Buffer.from(piece) : piece;
    bytes += chunk.length;
    if (bytes > maxBytes) {
      source.destroy?.();
      throw new Error('The object is larger than a manifest can be');
    }
    parts.push(chunk);
  }
  return Buffer.concat(parts).toString('utf8');
}
