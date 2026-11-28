# S20 recovery acceptance — current checkpoint

Reference: `02-ui-ux-pantallas.pdf`, S20. Review date:2026-11-27. This is a gap inventory, not completion.

Existing contracts: `test-recovery-observability-contract.ts` passes with Node's `--conditions=react-server`; running without that condition stops at the intended server-only module boundary. `test-selection-access-recovery.ts` passes with mocked database delegates. Neither proves hosted recovery or session expiration.

Concrete discrepancy: network catches in collaboration proposals/decisions, closure draft/send/decision and conversation-request decisions claim the operation was not sent/saved. A lost response cannot establish that fact. Replace that claim with unconfirmed outcome and explicit retry while preserving the exact operation key and submitted content. Acceptance must simulate a server commit followed by a lost response and then prove a single durable operation after retry; merely aborting before POST is insufficient.

Remaining acceptance matrix: initial empty versus search-empty; loading with editable context preserved;401 and403 recovery without leaking previously authorized identity; rejected/partial upload and retained retry state; concurrent draft conflicts; duplicate replay; revoked source; unavailable AI with authorized originals. Use isolated fixture identities and never real recipients/payments. Keep physical-device/readers separate from automated Chromium claims.

S19 candidate `8344f07340a20c1ee5675f25320d899363e80c28` must finish its hosted archive gate before claiming phase transition. Production still requires the documented provider authority and compatible rollback gates.
