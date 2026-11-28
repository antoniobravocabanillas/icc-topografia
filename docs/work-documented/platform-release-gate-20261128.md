# Platform release gate — 2026-11-28

Production has NOT been updated. This record separates recovery, hosted acceptance and production readiness.

## Verified in this continuation

- Interrupted S20 synthetic database graph and its four owned media objects were recovered with exact-manifest rehearsal, restricted-runtime cleanup and independent readback.
- Staging preflight742a775b77086f3668eac7f59f2bf81b5891a129/deploy6b0a6d62d7020ebab8f82e81 passed. Its only added pilot is the SHA-derived synthetic workspace.
- An observable hosted diagnostic exposed a real500 in disclosure replay. The earlier403 was a stale served pilot configuration, corrected through a new preflight publication; authorization was not relaxed.
- The whole-transaction retry correction passed16 real local integration checks and4 bootstrap checks, including exact-key concurrency, conflicting payload, rollback, revoked membership and disabled flags. Unknown SQL errors do not retry. Three attempts maximum.
- Private visual evidence was recovered with hashes. Representative mobile/desktop views were inspected; final certificate captures now explicitly wait for settled authorization controls. Diagnostic evidence is not an overall UX PASS.
- Production read-only snapshot confirmed the unchanged served285b20ad45f79e80e0410967f399f561f0a64781,44 active/45 historical migrations,0 unfinished, PostgreSQL17.2.
- A fresh full-database backup with retained ownership/ACL commands was captured from one exported snapshot and independently checked afterward. Private bytes are not in Git. Partial local application restoration passed8 tests and matched its captured ledger/catalog; see production51-restore-20261128.md for exclusions.
- Immutable offline production51 preparation passes13 tests. This does not apply SQL or authorize release.

## Current hosted run

Diagnostic6b0a6ead170bd23613fa192d against served742a775b77086f3668eac7f59f2bf81b5891a129 was terminated by the provider build-duration limit at06:21:57Z. Concurrent approval replay, one-event idempotency, live membership and verified-invite checks passed before interruption. The approval/revocation race has no final receipt; expiry and overall acceptance remain unvalidated. No fourth full run will repeat this limit. Fresh media runf4fcba5e-3665-498d-a378-8214e5e30467 is owned by the staging release checkout manifest. Require final controls receipt, independent fixture cleanup, visual inspection and exact media cleanup. Diagnostic build cancels before publication by design.

## Production decision and remaining gates

Official provider documentation was refreshed on2026-11-28: [Prisma connection access](https://www.prisma.io/docs/postgres/database/connecting-to-your-database) states that each credential has full database access; [Prisma FAQ](https://www.prisma.io/docs/postgres/faq) states custom roles are unsupported. A different password or pooled URL is not a lower-privilege runtime.

There are two distinct architecture paths, neither executed here:

1. Retain Prisma Postgres and explicitly revise the release authority policy for its supported model. This is a security decision, not a routine credential fix; the existing non-owner requirement cannot be marked passed. Provider-faithful restore, migration and compatible rollback rehearsal remain required.
2. Prepare a separate production PostgreSQL service supporting runtime/migration role separation. Never reuse the exclusive staging database. This changes infrastructure, data location, cutover and possibly billing; it needs an identified production target and a reviewed data/storage/rollback plan before moving customer data.

For either path: prove restoration on a compatible engine/provider, rehearse the exact seven pending migrations and preservation of all45 historical rows (target51 active/52 historical), validate effective authorization, locks/concurrency/lost-ack outcomes, and test a compatible fallback that continues denying withdrawn-document reads. The old serving SHA is not a safe automatic fallback after lifecycle activation. The partial PG18 application restore is useful evidence but not a substitute for these gates. Refresh the backup inside its six-hour window before execution; never bypass freshness or replay unknown COMMIT outcomes.

No production DDL, grants, credential changes, customer mutations, email, payment or production deployment occurred in this continuation.

## Interrupted-run recovery preparation

Exact synthetic run dd907429-4b16-4214-80e7-401691b93617 was inventoried twice with identical digest 1c47ed1e6272acb04165d7419e00ca3c12fd8fc7140e951fbfa3cefd219c48a3:75 graph rows,1 session,120 inspected tables,zero external FK edges. Local PostgreSQL proved76-row rollback, inverse logical-reference refusal, workspace usage refusal and drift refusal. Hosted rollback37230cac38c324d25b3c2ed209b1aa1d4d3f7f37/deploy6b0a753fd9337ae1d6679b39 passed with independent state intact. The same candidate/digest cleanup deploy6b0a7582115f555fe28d0dcc passed with known-rows-absent; independent Supabase MCP readback counted0 across every inventoried identity/session/usage key. Full deployed trigger bodies and enabled state were reviewed before execution; runtime visibility exceptions, relevant billing audit references and active runtime transactions were all0. The cleanup hooks intentionally cancel before publication, so Netlify error/cancel status is not an application failure. No trigger was disabled. All four f4fcba5e-3665-498d-a378-8214e5e30467 owned media objects were deleted and strong readback individually returned absent. Recovery and diagnostic flags were restored off; served742a775 remains unchanged.

## Provider build-duration correction

The isolated staging site reported build_timelimit=null. Following https://answers.netlify.com/t/support-guide-how-to-use-the-api-to-increase-your-sites-build-time-limit/52805 , its setting was changed to1800 seconds and independently read back, with served742a775 unchanged. Production settings were not read for mutation or changed. The split acceptance runner remains necessary to reserve cleanup time; the third interrupted full suite is not retrospectively passed.
