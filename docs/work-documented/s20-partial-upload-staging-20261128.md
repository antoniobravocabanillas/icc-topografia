# S20 partial upload — staged diagnostic preparation

Prepared on 2026-11-28 America/Lima. Hosted acceptance is pending; no production changes.

The shared real Chromium/Auth.js journey now has a staging-only wrapper pinned to
the currently served marker. It injects a 503 before the second upload leaves the
browser, then checks durable first media, reload, exact pending-file retry, one
worklog/create operation, two sanitized distinct media, stable quota, private
401/403 and exact-byte replay. This is a browser transport fault, **not** a hosted
storage-provider outage or restart. The existing disposable local provider-outage
test remains separate.

The prebuild hook accepts only one exact run/served-target receipt with independent
database cleanup. It cancels before publication. Storage cleanup is operator-owned:
fresh independent database absence, exact metadata/hash ownership, no active
writer, deletion of only the recorded keys and separate strong absence readback.
No runtime credential is exported or replaced with the elevated backup role.

Cleanup validates the frozen fixture graph, exact POST key/payload, revisions,
private visibility, two known source descriptors and pending synthetic reputation
projections. Foreign FK/logical dependencies or drift refuse deletion. It rehearses
rollback, commits once and independently reconciles uncertain acknowledgement.
All installed guards are preserved. Pre-POST failure may only clean the exact
atomic seed; unobserved created worklogs are refused.

Review found and corrected two teardown risks: effective Netlify Blobs context
must match staging before any storage access; unresolved browser **or API-client**
mutations prevent cleanup. Aborting Chromium does not imply a stopped hosted writer.
Such a failure retains fixtures for separately reconciled recovery.

Validation before hosted execution:
- Shared browser regression: actual local PostgreSQL18.4, Next/Auth.js, Chromium,
  disk-backed storage restart, 200/503/200, two writes, six rejected retries,
  stable quota and 160 empty tables after cleanup. Final receipt directory
  `output/playwright/s20-partial-upload/terraqo-s20-upload-4NUBku`.
- Cleanup helper: actual PostgreSQL and create service, installed SQL guards,
  adversarial foreign dependencies/drift, rollback, partial/pre-POST states and
  simulated lost cleanup COMMIT ACK. Independent 161-table empty readback;
  owned cluster stopped/removed. This does not claim HTTP/Blob integration.
- Five context/write-barrier tests, exact-receipt plugin and bounded log-projection
  tests passed. Full TypeScript and focused zero-warning lint passed.
- Independent review found no remaining blocker in the reviewed browser/target/
  non-publishing hook scope after the corrections. It did not certify hosted SQL.

Restoration/production authority limits remain in
`restoration-next-gate-20261128.md` and `production-authority-20261128.md`.

## Hosted attempt 1 — in progress

Source31eb6e8 + cleanup44f9963; release3edc0970924dab64ed6ef05e20a6c16b6412630a.
Run3f2b357d-f0ae-403d-a98f-0d2c6a580cae, build6b0b9b44997c2ece5eeb6f28,
diagnostic deploy6b0b9b44997c2ece5eeb6f2a. Existing served application stays
8091c8bdca8efce4eec36ceebce80dd2da5b0bcc/deploy6b0a941223ba0d27e1b2e5ff.
The push-triggered preliminary build6b0b9b0a0fa2444d3cb7a942 failed before fixtures
on the intentionally stale candidate gate; it is not an acceptance attempt.

Independent read-only staging observation found the exact two synthetic users,
private seed plus actual worklogcmx1a31ug0001jn098ep4qzb1 and one durable media row.
No final acceptance or cleanup claim yet. Preserve release checkout
`output/s20-upload-operator.json`; do not start a duplicate or delete storage while
the diagnostic is active. Its matching status/blob tools are under release output.

Additional restoration availability check: Docker CLI could not connect to the
Docker Desktop Linux engine named pipe. No engine, image or package was installed
or started. Compatible complete restoration remains unproven.

## Attempt 1 failed; exact recovery prepared

The preceding in-progress state is superseded. Provider finished the diagnostic
with failure at2026-11-29T03:28:48.227Z. The write barrier refused cleanup; no final
acceptance/cleanup receipt was emitted. Independent reads found both expected
media, but this does not prove the remainder of the journey. Flags were restored.

The exact committed operation key is d31a163d-ba84-4b3b-aeee-1a95e19e9d09 and its
fingerprint is1d46df11f88251eb5051190c76be2beb29d0f530e5e9ca7f54d6f0dda0718a15.
Recovery reconstructs only the known fixture payload and verifies that fingerprint;
it does not adopt arbitrary worklogs. The existing strict helper rehearses rollback
then independently reconciles its one commit. Media cleanup remains operator-owned.

Quiescence basis: build/browser terminated; source upload/create await storage,
SQL and reputation without background dispatch; served handler is the synchronous
`___netlify-server-handler`. [Netlify's configuration documentation](https://docs.netlify.com/build/functions/configuration/)
specifies a60s synchronous execution ceiling. Recovery requires at least five
minutes beyond the observed failed-build timestamp and the operator checks no
active build. This reasoning is confined to this pinned synchronous fixture.

Independent review identified conflicting recovery modes could dispatch before
the upload-specific guard. Admission now wraps the entire runner before callbacks;
the collision test proves zero callbacks. Recovery receipt explicitly reports
acceptancePassed=false and always cancels publication. No recovery execution yet.
