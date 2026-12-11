import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../backend/src/generated/prisma/client';
import { utcPoolConfig } from '../backend/src/prisma/connection';
import { seedDemoFinance } from '../backend/prisma/seed-demo-finance';
import { seedDemoSystem } from '../backend/prisma/seed-demo-system';
import { testDatabaseUrl } from '../backend/test/helpers/env';

/**
 * The demo books of Modules 10 and 11 and the demo notices and backup rows of Module 12, for the BROWSER tests only. It runs
 * after reset-test-db.ts, from playwright.config.ts; the unit and database tests never run it (their reset calls
 * `seedDatabase` alone). The books give months that can be closed (every checklist item is met), so the browser tests
 * can show a closed-month snapshot and mark a statement final.
 *
 * Browser specs that close months close JULY and AUGUST 2026 only: the older specs post and run payroll in September and
 * October. The demo seed itself refuses to run before November 2026.
 */
async function main(): Promise<void> {
  const prisma = new PrismaClient({ adapter: new PrismaPg(utcPoolConfig(testDatabaseUrl())) });
  try {
    const books = await seedDemoFinance(prisma);
    const system = await seedDemoSystem(prisma);
    console.log(`Browser tests: ${books.entriesCreated} demo entries (${books.pending} waiting for approval), ${system.notificationsAdded} demo notices added`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
