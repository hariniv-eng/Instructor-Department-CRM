import app from "./app";
import { logger } from "./lib/logger";
import { startScheduler } from "./lib/scheduler";
import { ensureAdminAccounts } from "./lib/auth";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");
  startScheduler();
  // Admin logins for every email on the ADMIN_EMAILS secret that has none yet (2026-12-22) -- see lib/auth.ts.
  ensureAdminAccounts()
    .then((created) => { if (created.length) logger.info({ created }, "Admin accounts created from ADMIN_EMAILS"); })
    .catch((err) => logger.error({ err }, "Could not create admin accounts from ADMIN_EMAILS (run the database push?)"));
});
