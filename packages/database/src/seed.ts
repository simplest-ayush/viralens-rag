/**
 * `npm run db:seed` — creates a demo account so the app can be explored immediately.
 * Documents are intentionally not seeded: upload real files through the UI so they
 * go through the real ingestion pipeline (parse -> chunk -> embed).
 */
import bcrypt from 'bcryptjs';
import { prisma } from './index';

const DEMO_EMAIL = 'demo@virallens.dev';
const DEMO_PASSWORD = 'demo-password-123';

async function main() {
  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 12);
  const user = await prisma.user.upsert({
    where: { email: DEMO_EMAIL },
    update: {},
    create: { email: DEMO_EMAIL, name: 'Demo User', passwordHash },
  });
  console.log(`Demo account ready: ${user.email} / ${DEMO_PASSWORD}`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
