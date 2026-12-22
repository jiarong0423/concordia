# Live run log

What ran live, by date and release. The current results are in the [README](../README.md#live-verification-summary); the runs before `3.22.0` are history and were not repeated on the current release.

- **2026-12-22 (prod `3.23.0`):** a fresh install whose first database set-up run was cut off after 25 seconds and finished by the automatic retry within about a minute; then the full five-step chain on KAN-44 with four signing accounts and the PM on leave, an MCP check that refused to draft without evidence and then drafted, and the publish record. The KAN-44 record also carries a "Multi-role self-approval detected" note, because the deputy signed both PM steps; those count as one role.
- **2026-12-22 (prod `3.23.0`):** the judge steps on KAN-46, a **Try sample** request with one administrator account: three drafts moved the release, step 1 was signed, sent back with a reason and restarted from step 1, all five steps were signed, the result was recorded, and an AI-chaired meeting ended with a direction posted back to Jira. One save showed "Not saved. Try again." and worked on the second press.
- **2026-12-21 / 2026-12-22 (prod `3.22.0`):** AI-chaired rounds with the board, an outside assistant speaking over MCP from a handover, the person's own statement replacing it, the convener's direction posted back to Jira, and an injected order refused with `E_ADMISSION`.
- **2026-12-19 (prod `3.3.0`, `3.12.0`, `3.14.0`, `3.15.0` & dev `8.1.0`, `8.10.0`):** two-to-four-account production runs covering sequential 5-step sign-off (`3.3.0`), AI-chaired meetings (`3.12.0`), MCP assistant meeting handover (`3.14.0`), PM deputy signing steps 2 and 3 and automatic panel display on new work items (`3.15.0`); Chair agent single-question checks on dev `8.1.0` and `8.10.0`.
- **2026-12-07 to 2026-12-09 (dev `7.28.0` / prod `2.3.0`–`2.6.0`):** initial solo walkthroughs, MCP client seating & drafting, full sign-off with send-back on `2.6.0`, and single-question checks across the four course Rovo agents on a Forge demo/dev site.

On 2026-12-19 the panel twice showed "Could not reach Concordia" although the action had gone through; a reload shows the result.
