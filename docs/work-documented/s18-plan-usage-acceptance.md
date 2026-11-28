# S18 loaded plan and consumption acceptance

Source candidate: `1db7bf2`. Release candidate: `350a085645e9ccdae50e65c94bca92dbd97c08bb`.

The preceding hosted run (`03b27e9b-0f0b-4612-8a18-2b3531105b98`) passed its technical assertions, but visual review found that plan screenshots preceded billing completion and that an unconfigured payment provider still loaded bank SDKs. It is not the final visual acceptance.

The new candidate loads bank scripts only when the server supplies a public key, distinguishes initial loading from retry, and displays the authenticated user's actual personal plan and usage. Storage uses the existing retained/reserved quota rules, including withdrawn versions; monthly AI and automation use the writer's UTC period. Counters preserve usage above the current plan limit. Reads do not create accounts, initialize buckets, refund storage, or contact the payment provider.

Validation completed locally:

- Full TypeScript check and changed UI/verifier ESLint passed.
- `test-billing-usage-summary.ts` passed: authenticated ownership, real entitlement resolver with mocked delegates, live/legacy semantics, retention, reservations, downgrades and zero writes.
- `verify-s18-staging.ts --self-test` rejected 25 unsafe configurations.
- Real PostgreSQL/Next/Auth.js acceptance passed at `output/playwright/s18-authenticated/terraqo-s18-authenticated-kGpu62`: PDF/DOCX replacement, withdrawal, idempotency, quota/history, access isolation/revocation and read-only billing. Owned local services stopped and cluster removed without disabling guards.
- Local mobile `plan-320.png` inspected after loaded billing; actual counters and billing section visible, no bank SDK error, no horizontal overflow. The fixed mobile navigation is captured at viewport height in a full-page image; this is not physical-device verification.

Hosted gate now waits for both the consumption region and the loaded billing heading, checks the three retained units against the isolated document owner, and rejects even attempted bank SDK reads when configuration is absent. Hosted acceptance and screenshot review for this candidate remain pending; production is unchanged.

Hosted result for `350a085`: read-only preflight passed, then acceptance run `edca5867-8b51-4203-b798-ea2302c703ad` on deploy `6b00fa0b4bb0b21cd62a304d` failed in the first replacement UI response assertion (`verify-s18-staging.ts:326`). Five private artifacts were retrieved and hashes verified. Inventory retained one initial CV, one quota unit, no replacement attempt and no successor. The receipt did not record the actual HTTP status, so neither a validation rejection nor an infrastructure timeout is established. Do not infer a root cause or replay the failed run. This is not acceptance PASS.

Follow-up adds bounded failed-response metadata (status/path/content type/correlation ID, no body) and safe server correlation for unexpected lifecycle failures (phase/action/Prisma code only, no SQL, filenames or stack). The focused route test verifies correlation and absence of private error text. A fresh isolated run is required; business logic, timeouts, permissions and retries were not loosened.

The first diagnostic build `7735233` / deploy `6b00fc3b4d9d30571920b1c4` failed TypeScript compilation before publication: the receipt block had been inserted in the login helper instead of the document-mutation helper. The block is now in the intended scope and a complete nonincremental TypeScript check passed. This build did not execute acceptance or replace the served candidate. Focused ESLint alone had not detected the out-of-scope references; full type validation is required before the corrected deployment.

Final bounded S18 acceptance reviewed on 2026-11-27: source `f4caec6`, release `c4b24fc4e45a28c1257aa72d334b0b1f4f1e1df7`, hosted deploy `6b00fe8c2f1da658aa5672ac`, run `72e27ecf-0e4a-4fb0-810b-c719da4aeba9`. The retained receipt reports `passed:true`, `phase:complete`; 17 private artifacts were retrieved with SHA verification. Loaded plan screenshots at1440 and320 were inspected: actual retained storage3/250MB, no payment SDK error, readable counters. This closes this candidate's bounded S18 hosted journey, not overall release readiness or physical-device validation. The earlier failed HTTP response remains unexplained/nonreproduced; a later PASS does not establish its root cause.

The staging gate was reset to preflight after review, preventing incidental fixture reruns. No production deployment, production migration, payment or email occurred. The documented production credential isolation and withdrawn-document-compatible rollback requirements remain open.
