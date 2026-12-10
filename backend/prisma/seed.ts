import { existsSync } from 'node:fs';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client';
import { utcPoolConfig } from '../src/prisma/connection';
import { seedDatabase } from './seed-data';
import { DemoFinanceSeedError, seedDemoFinance } from './seed-demo-finance';
import { DemoSystemSeedError, seedDemoSystem } from './seed-demo-system';

/** Run with:  npm run db:seed   (uses DATABASE_URL from backend/.env) */
async function main(): Promise<void> {
  if (existsSync('.env')) {
    process.loadEnvFile('.env');
  }
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');

  const prisma = new PrismaClient({ adapter: new PrismaPg(utcPoolConfig(url)) });
  try {
    await seedDatabase(prisma);
    const count = await prisma.employee.count();
    console.log(`Seed finished. Employees in database: ${count}`);

    // The demo books (invoices, bills, one entry waiting for the Director...) for hand-checking Modules 9 to 12, then the Module 12
    // demo notices and backup rows. Never in production, and SEED_DEMO_FINANCE=0 leaves them all out. The test database is reset by
    // seedDatabase alone, so it never gets them.
    if (process.env.NODE_ENV === 'production' || process.env.SEED_DEMO_FINANCE === '0') {
      console.log('Demo finance data, demo notices and demo backup rows skipped (production, or SEED_DEMO_FINANCE=0).');
    } else {
      const r = await seedDemoFinance(prisma);
      console.log(
        `Demo finance data: ${r.entriesCreated} entries added (${r.posted} posted, ${r.pending} waiting for approval; ${r.invoices} invoices, ${r.bills} bills, ${r.payments} payments), ${r.entriesSkipped} already there.`,
      );
      const s = await seedDemoSystem(prisma);
      const backups = s.backups === 'added' ? `${s.backupRunsAdded} made-up backup runs and ${s.restoreTestsAdded} restore test added` : s.backups === 'already_there' ? 'demo backup rows already there' : 'no demo backup rows (this database has real backup runs)';
      console.log(`Demo notices and backups: ${s.notificationsAdded} bell notices added, ${s.notificationsThere} already there; ${backups}.`);
    }
  } catch (error) {
    // A missing prerequisite is a message for the person running the seed, not a crash with a stack.
    if (!(error instanceof DemoFinanceSeedError || error instanceof DemoSystemSeedError)) throw error;
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
