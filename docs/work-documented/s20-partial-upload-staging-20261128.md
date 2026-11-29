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
