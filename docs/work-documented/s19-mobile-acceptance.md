# S19 mobile archive — acceptance preparation

Status: reference reviewed while S18 hosted acceptance is running. No S19 completion or new hosted test claim.

Reference: `C:/Users/Binv/Downloads/02-ui-ux-pantallas.pdf`, physical page20 (visual) and S19 textual specification. Render inspected at `output/pdf-reference/s19.png`.

The user subsequently requested navigation without modals and unnecessary open/close clicks. Preserve the existing inline calendar/filter treatment rather than restoring the reference's modal bottom sheet. The reference's essential outcomes still apply: one-column records, recognizable bounded image, immediate title/status, full-width mobile search, usable controls below it, full-route detail, and stable return to filters/list/position.

Existing evidence to reuse, not mislabel as a new run: `scripts/lib/s10-archive-browser.ts` covers1440/375/320 widths, pagination, focused scroll return within4px, actual full detail routes, combined filters/date range with explicit apply, back navigation preserving state, empty/reset and confidential canary exclusion. `archiveReads` covers authorized lists, calendar counts, pagination and hidden-record denial. These assertions do not certify final visual fidelity, touch interaction, short landscape screens or a physical device.

Source gap identified before implementation: `components/terraqo/public-cv-activity-explorer.tsx` archive card currently remains horizontal on small widths, gives its image only96px square and hides the explicit detail CTA below `sm` (around lines964–1021). The S19 reference instead stacks a recognizable wide image above title/state and a visible detail action. Existing no-overflow checks alone would miss this difference. Verify the actual rendering, then adjust the bounded mobile card without changing desktop policy, authorization or route/return behavior.

Fresh baseline before editing: `node scripts/test-public-archive-browser.mjs` passed at1280/375/320 against the isolated fixture on localhost3190 (responses and media mocked). Inspected `output/playwright/archive-default-375.png` against the rendered PDF page20: it confirms the narrow horizontal thumbnail and absent mobile detail CTA. The tests cover navigation/filter state but currently cannot detect that visual mismatch. This is baseline evidence only, not a new implementation or hosted acceptance.

Next executable block after S18 acceptance:

1. Inspect current archive/card/calendar components against the rendered reference; retain the user's inline-navigation choice.
2. Exercise viewport375 and320 plus short landscape with touch emulation: full-width search, control hit targets, bounded media, title/state and reachable Apply/clear actions without overflow or overlay obstruction.
3. Verify full-route detail and browser/UI return after pagination and filters, including gallery focus/navigation and unauthorized media exclusion.
4. Use existing isolated staging fixture infrastructure, never public real-user mutations. Compare screenshots and retain a receipt for the exact served candidate. Label physical-device validation separately if unavailable.
5. Close only observed criteria, then proceed to S20 recovery (offline/session/conflict preservation) and S21 proposal reference reconciliation. Production remains behind the consolidated release gate.

Implementation checkpoint 2026-11-27: mobile cards now stack a full-width16:9 image, title/context/status and a visible44px minimum full-width `Ver detalle` action; desktop keeps its existing horizontal layout. Public filtering, authorization and full-route navigation are unchanged. Fixture browser journey passed at1280/375/320 and short landscape667x375 with touch capability on non-desktop contexts. New assertions cover image/title ordering and action geometry, alongside pagination, filters, inline calendar, gallery and exact focus/scroll return. Desktop/mobile screenshots were inspected; media are explicitly synthetic fixtures, not real hosted evidence. Impeccable detector returned no findings and focused ESLint passed. Hosted journey now has equivalent geometry checks and landscape coverage; hosted acceptance for this source remains pending. No physical-device claim.

Hosted status: deploy `6b0a1effa079b9931237fe5d` serves release `8344f07340a20c1ee5675f25320d899363e80c28`. Netlify reports ready and build done, but no current onSuccess gate receipt was found (latest plugin run still points to the prior S18 deploy). Do not equate publication with acceptance. An operator-side attempt stopped at the target guard before database/fixtures because the API exposes masked secret values. A dedicated prebuild diagnostic now verifies the already-served commit/deploy through the existing isolated runtime; success cancels that diagnostic build before application compilation/publication. The plugin cancellation contract passes. No guard is bypassed and no operator token enters the child build.
