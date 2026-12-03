import assert from "node:assert/strict";
import { safeHostedFailure } from "./lib/hosted-failure-diagnostic";

const secret = "postgres://secret-password@private-host/database";
const cause = { name: "PrismaClientKnownRequestError", code: "P2010", meta: { code: "42501", message: secret } };
assert.deepEqual(safeHostedFailure({ name: "TimeoutError", message: secret, cause }), {
  codes: ["P2010", "42501"], names: ["TimeoutError", "PrismaClientKnownRequestError"],
});
assert.deepEqual(safeHostedFailure({ name: secret, code: secret, meta: { code: secret } }), { codes: [], names: [] });
assert.deepEqual(safeHostedFailure(null), { codes: [], names: [] });
assert.deepEqual(safeHostedFailure(new assert.AssertionError({ message: secret })), {
  codes: ["ERR_ASSERTION"], names: ["AssertionError"],
});
const cycle: { code: string; cause?: unknown } = { code: "P2025" };
cycle.cause = cycle;
assert.deepEqual(safeHostedFailure(cycle), { codes: ["P2025"], names: [] });
assert.ok(!JSON.stringify(safeHostedFailure({ ...cause, cause: { message: secret } })).includes(secret));
console.log("PASS hosted failure diagnostics preserve bounded error codes without exception content.");
