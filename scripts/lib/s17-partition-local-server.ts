import assert from "node:assert/strict";
import { createServer } from "node:http";
import next from "next";
import config from "../../next.config";
import { assertWorkspaceAdministrationTestTarget } from "./workspace-administration-test-target";
async function main() {
assert.equal(process.env.S17_PARTITION_TEST_SYNTHETIC, "confirmed");
assert.equal(assertWorkspaceAdministrationTestTarget(process.env, process.env.S16_ORIGIN!), "local");
const app = next({ dev: true, dir: process.cwd(), conf: { ...config, distDir: "output/s17-partition-next" } });
await app.prepare();
const server = createServer(app.getRequestHandler());
await new Promise<void>(resolve => server.listen(Number(new URL(process.env.S16_ORIGIN!).port), "127.0.0.1", resolve));
process.send?.("ready");
process.on("message", async message => {
  if (message === "close") {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await app.close();
    process.exit(0);
  }
});
}
main().catch(() => { console.error("S17_LOCAL_SERVER_FAILED"); process.exit(1); });
