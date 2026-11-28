# Platform release gate — 2026-11-28

Production has NOT been updated. This record separates recovery, hosted acceptance and production readiness.

Latest verified state: interrupted staging fixtures recovered; bounded disclosure and cancellation follow-ups passed on f6aef4805cb7a568155cecc39480bec795d061b8 with independent zero-residue readback. These seeded-provenance partitions are not equivalent to the complete proposal-to-closure flow. Production authority, provider-compatible full restore, seven-migration rehearsal and compatible fallback remain open. Chronological RUNNING/blocked recovery entries below are superseded only by their explicit later receipts.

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

## Bounded acceptance partitions — local receipt

Source1c033a0 adds separate disclosure/cancellation follow-ups. They seed fresh accepted-proposal provenance under the committed SQL guards, then exercise real authenticated browser/HTTP behavior. They explicitly report fullFlowEquivalent=false and do not replace the earlier proposal/closure journey. The original complete suite remains available unchanged except a narrowed type interface.

Local PostgreSQL18.4 + actual Next/Auth.js/Chromium passed both partitions: disclosure50966ms; cancellation16864ms. Independent readback found160 fixture tables empty and nine S17 guards enabled; owned cluster stopped and removed. Adversarial checks reject seed collisions, external cascade dependents, foreign activity, user/workspace usage and logical references. The13 plugin tests, exact-target contract, full TypeScript and scoped zero-warning lint passed. Global lint is not green: generated nested fixture .next output and three preexisting warnings remain. Local source receipt: output/s17-partition-local-validation.json (ignored, not a hosted attestation).

Parent inspected the320px disclosure capture: authorization and revoke controls wrap without horizontal clipping. Cancellation capture is a viewport diagnostic, not full-page visual acceptance. No UI redesign is claimed.

Release1fa2baaf099ed2a7fef0578eaeebe64a00f732cf is submitted only to staging preflight6b0a79226b222a3c91ed7537, with fresh disclosure pilot s17-partition-cb787730-323a-42c4-b6db-16ce7d6c0d64. Hosted acceptance has not yet passed. Original pilot configuration is recorded in ignored release output/s17-disclosure-operator.json and must be restored after the partition.

## First bounded hosted follow-up and exact recovery

Staging preflight1fa2baaf099ed2a7fef0578eaeebe64a00f732cf/deploy6b0a79226b222a3c91ed7537 passed. Disclosure diagnostic6b0a7aa0bc47d9924a52ae57 reached invitation-expiry after successful dual consent, public projection, visitor/responsive, isolation, revocation, idempotent/concurrent approval, live membership, verified invitation and approval/revocation assertions. It failed before final expiry acceptance; cleanup also failed. Do not mark this attempt passed.

Read-only provider evidence is strongly consistent with the cleanup Prisma45-second transaction limit:184 relevant FK edges;137 individual FK queries registered over34.108s, with42.10ms aggregate server execution. The last recorded FK SELECT was44.2s after initial SET; no cleanup DELETE was recorded. The original exception was not projected, so the precise error remains unconfirmed. New diagnostics emit fixed codes/source locations/numeric statuses only. The budget is now12minutes for the browser and16minutes for the hook, leaving cleanup margin below the verified30-minute provider cap. Tests for the new bounds and13 plugin cases pass; full TypeScript and focused diagnostics lint passed.

Exact run cb787730-323a-42c4-b6db-16ce7d6c0d64 was inventoried twice unchanged:44 graph rows+1session,113 inspected tables,zero external FK edges,digest e64d9b14e8b4262e4f4e637cf66a5535ebed0db191a63a4e05dbc184266eb025. Independent critical review accepted the pinned empty-context predicate and explicit circular-reference clearing. Local PostgreSQL45-row rollback and external/logical/usage/drift refusal passed.

Recovery candidate0e1549d5240a361452c26d676b9e0c74acbe5f9d: rollback6b0a7dd672f94c4cb7094f58 passed/intact; cleanup6b0a7e123584dd234ef1db3b passed/known-rows-absent. Independent Supabase MCP readback counted0 across the exact graph/session/usage keys. No blob objects were created. Diagnostic/recovery flags are off and original pilot configuration restored for future builds. Published1fa2baa remains; no production changes. The first attempt's operator receipt is preserved as output/s17-disclosure-operator-attempt1.json in the staging checkout.

## Corrected bounded follow-up in progress

Source d6355fb batches all relevant inbound/outbound FK probes into a single parameterized UNION ALL with validated edge ordinals. Real local PostgreSQL passed182/176 edges in one call, inbound/outbound adversarial dependencies, composite cross-schema keys, quoted identifiers and partial NULL, rollback and159-table empty readback with nine guards. Full TypeScript and focused lint passed. No guard was removed.

Release f6aef4805cb7a568155cecc39480bec795d061b8 preflight6b0a7e7fd79a569d6c380e82 passed with fixturesWritten=false. Second disclosure diagnostic6b0a7f9f57274aa64bfa8430 is RUNNING, fresh run43ad858b-a091-4df3-a032-bb0eb74b9cc1, workspace s17-partition-43ad858b-a091-4df3-a032-bb0eb74b9cc1. Acceptance is not yet established. Preserve output/s17-disclosure-operator.json in release checkout for exact restoration/identity. No blobs are involved. Production unchanged.

## Disclosure follow-up CLOSED — 2026-11-28

The preceding RUNNING status is superseded. Diagnostic6b0a7f9f57274aa64bfa8430 emitted passed=true, partition=disclosure, cleanup=independent-readback, elapsedMs=526864, exact served deploy6b0a7e7fd79a569d6c380e82 and build deploy6b0a7f9f57274aa64bfa8430. It intentionally cancelled before publication. Real staging checks passed dual consent, exact public fields, visitor navigation, responsive captures, isolation, immutable SQL guards, CSRF/body limits, revocation, idempotency/concurrent approval, live membership, verified recipient, approval/revocation race and actual invitation expiry. This bounded seeded-provenance follow-up reports fullFlowEquivalent=false; it does not retrospectively pass the interrupted complete suite.

Independent Supabase MCP readback found zero users, workspaces, disclosures, events, sessions, activity and usage records for exact run43ad858b-a091-4df3-a032-bb0eb74b9cc1. Operator restored original pilot configuration and disabled diagnostic modes; no media were created. Cancellation is the next independent bounded follow-up. Production remains unchanged and its authority/restore/migration/fallback gates remain open.

## Cancellation follow-up CLOSED — 2026-11-28

Exact preflight f6aef4805cb7a568155cecc39480bec795d061b8/deploy6b0a825e1851e19b0f3b2e8d passed with fixturesWritten=false and current plugin success. Diagnostic6b0a83873b275b12c1094f69 emitted passed=true, partition=cancellation, cleanup=independent-readback, elapsedMs=144592, servedDeployId=6b0a825e1851e19b0f3b2e8d and exact buildDeployId. Cancellation preserved the accepted proposal/acceptance history, recorded one event and one version increment, replayed the original response despite a later actor-name change, rejected conflicting replay and unauthenticated/foreign actors, and rendered the reason and original actor identity in both authenticated views. fullFlowEquivalent=false remains explicit. Intentional cancellation before publication is expected for this diagnostic.

Independent Supabase MCP readback found zero actors, workspaces, collaborations, disclosures, disclosure events, sessions, activity and usage for run ed0e016a-2467-4d76-8ae5-416ca05e03f8. No media or emails were created. The operator restored baseline pilot configuration and disabled the diagnostic mode. A final ordinary preflight publication will refresh the served environment without a synthetic pilot; configuration restoration alone is not proof of that publication.

Final baseline publication completed: f6aef4805cb7a568155cecc39480bec795d061b8/deploy6b0a84bcd37537062eeb6c0c published2026-11-28T07:41:09.495Z, exact current plugin success, preflightPassed=true, acceptancePassed=false, fixturesWritten=false. Before triggering it the guarded operator verified empty pilot list, all diagnostics/recovery off, existing restricted staging role, correct project/site/branch, transactional mail disabled and absent payment/provider-email keys. This publication refreshes the served bundle without the temporary synthetic pilot. Independent production readback still reports285b20ad45f79e80e0410967f399f561f0a64781,44 applied,0unfinished,PG17.2 and unchanged elevated authority; no production mutation.

Next safe implementation block: a bounded real-authenticated proposal/lost-ack → acceptance → corrected closure → private certificate journey. Existing historical progress on2fa92d2 is not a current exact-candidate acceptance receipt. Keep disclosure/cancellation defaults and their complete-suite behavior unchanged; independently own and reconcile any new fixtures.

## Core follow-up prepared, hosted result pending

Source8b2aa742d2f2d29bb0e68e77890ee45e907dab8c adds the bounded core partition; source d9a70f8b3ff6d925f95e92486cfcd2acf7b70bac adds its one-object staging operator. Real disposable PostgreSQL18.4/Next/Auth.js/Chromium passed in70596ms, independently verified160 empty tables and nine enabled guards, and removed its owned cluster. Local adversarial graph/reference/rollback cases, existing-partition regression,14 plugin tests, full TypeScript and scoped lint passed. Parent reran the core contracts, partition plugin tests and blob fakeStore tests after promotion. Independent static security review found no blocking issue; it did not execute hosted permissions. Parent inspected local320px professional controls,375px protected-reference viewport and1440px certificate view: text/controls wrap; this is scoped visual evidence, not overall PDF parity or hosted UX acceptance.

Release5f08bc70cdc49f9c5d98b0335c05cfb211a42d99 preflight6b0a8a4140e34f5652d58551 is in progress. Fresh run28ae51a5-28a6-4a95-af07-4125b24dd4a7 uses one exclusive object worklog-evidence/s17-core/28ae51a5-28a6-4a95-af07-4125b24dd4a7/reference.webp in terraqo-worklog-evidence,35764 bytes,SHA25632790d4b92b1ca62af8f6a6e8770e1fd0296319b3009148647aed5fe9a40dda4. Conditional creation and separate strong metadata/byte inspection passed. Preserve release output/s17-core-staging-blobs/active.json and output/s17-core-operator.json. No core database fixture has run yet. Blob deletion requires exact independent DB cleanup proof and no active writer; provider deletion is not metadata-conditional. The runner explicitly leaves media cleanup operator-owned. No production changes.

Core preflight5f08bc70cdc49f9c5d98b0335c05cfb211a42d99/deploy6b0a8a4140e34f5652d58551 published2026-11-28T08:05:01.186Z with exact plugin success,preflightPassed=true,fixturesWritten=false. Diagnostic6b0a8b89ffa6d166c952af19 (build6b0a8b89ffa6d166c952af17) is running for exact run28ae51a5-28a6-4a95-af07-4125b24dd4a7. No final acceptance or cleanup receipt yet. Do not start duplicate runs or remove its media until independent database cleanup verification.

First core attempt6b0a8b89ffa6d166c952af19 did NOT pass: fixed JOURNEY_BUDGET at12minutes during final anonymous/other-tenant denials, after successful lost-ack replay, acceptance, private draft/reference, correction/v2 and private certificate. Cleanup independently verified; separate Supabase MCP counted0 actors/workspaces/collaborations/disclosures/sessions/activity/usage/media for28ae51a5-28a6-4a95-af07-4125b24dd4a7. No diagnostic process remains; operator restored baseline/off. Exact owned blob was deleted after the independent DB proof, and a separate strong inspect returned absent. Preserve attempt1 receipts; do not call this a core acceptance pass.

Only core now reserves16minutes for its real sequential journey and20minutes for the hook, leaving4minutes for teardown and10minutes below the provider30-minute cap. Disclosure/cancellation retain12m/16m. Exact-budget plugin cases, core/partition contracts and focused zero-warning lint passed. No authorization assertion or browser step was removed, parallelized or weakened.
