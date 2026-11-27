// PURPOSE
// Runs `prisma migrate deploy` at start-up ONLY when the real PayPal console is enabled.
//
// WHY
// The public deployment serves the no-login /demo, which never touches the database. Running
// migrations unconditionally meant the whole site (demo included) failed to start whenever the
// database was unreachable, e.g. after a free Render Postgres expires. With the console off we
// skip the database entirely; with it on, a failed migration still stops the start, loudly.
import { spawnSync } from "node:child_process";

const consoleOn = process.env.ENABLE_PAYPAL_CONSOLE === "true";

if (!consoleOn) {
  console.log("[start] ENABLE_PAYPAL_CONSOLE is not true: skipping database migrations (demo-only mode).");
  process.exit(0);
}
if (!process.env.DATABASE_URL) {
  console.error("[start] ENABLE_PAYPAL_CONSOLE=true needs DATABASE_URL. Set it, or turn the console off.");
  process.exit(1);
}

console.log("[start] PayPal console enabled: running prisma migrate deploy.");
const r = spawnSync("npx", ["prisma", "migrate", "deploy"], { stdio: "inherit", shell: process.platform === "win32" });
process.exit(r.status ?? 1);
