/** Browser host agent process (deploy/browser-host). */
import { buildAgent } from "./server.ts";
import { SessionManager } from "./sessions.ts";
import { loadAgentSettings } from "./settings.ts";

const settings = loadAgentSettings();
const log = (message: string) => process.stdout.write(`${new Date().toISOString()} ${message}\n`);
const sessions = new SessionManager(settings, undefined, log);
const app = await buildAgent(settings, sessions);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    log(`${signal}: closing browsers`);
    // Browsers are closed gracefully so their cookies (the login session) are written to disk.
    void app.close().finally(() => process.exit(0));
  });
}

await app.listen({ host: settings.BIND, port: settings.PORT });
log(`browser host ${settings.HOST_ID} listening on ${settings.BIND}:${settings.PORT} (capacity ${settings.CAPACITY})`);
