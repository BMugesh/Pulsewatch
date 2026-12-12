import { getConfig } from '../config/env.js';
import { bootstrapDatabase } from '../db/bootstrap.js';
import { connectDatabase, disconnectDatabase } from '../db/connection.js';
import { logger } from '../utils/logger.js';

async function main() {
  getConfig();
  await connectDatabase();
  await bootstrapDatabase();
  await disconnectDatabase();
}

main()
  .then(() => {
    process.exit(0);
  })
  .catch(async (err) => {
    logger.error('db.bootstrap.failed', { error: err });
    console.error(`Database bootstrap failed: ${err.message}`);
    await disconnectDatabase().catch(() => {});
    process.exit(1);
  });
