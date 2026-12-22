# Concordia

**Multi-step Jira approvals that keep moving: fixed sign-off order, an automatic PM leave deputy, AI-chaired meetings, and per-role MCP assistants that check the work while people sign.**

Concordia is a Forge app for Jira Cloud for any release that needs several people to sign in order. It ships set up for a five-step course video release, with a general seven-department profile chosen at deploy time. Assistants check and draft over Atlassian MCP; in the course setup, only people approve.

| | |
|---|---|
| **Demo video** | [Watch the 3:56 demo on YouTube](https://youtu.be/r2FWj9vgh90): one Jira work item, five signatures, the PM on leave |
| **Install link** (Jira Cloud) | [Install Concordia][install] (needs a Jira Cloud site and an organization administrator) |
| **Category** | Apps for Business Teams · **Bonus prize:** Best app with Atlassian MCP |
| **Try locally (30 seconds)** | `cd forge-app && npm ci && npm run preview` (Node 22.13+) |

![The PM is on leave and all five still signed: KAN-44 on production Jira Cloud, joe covers Pat on steps 2 and 3](docs/images/all_five_signed.png)

## Why Concordia Stands Out

- **The release keeps moving when the PM is away.** On 2026-12-22 all five signatures landed on production Jira Cloud while the PM was on leave; the named deputy signed both PM steps. In our simulation of a three-day absence, the chain runs out of time at **73 hours with 2 of 5 signed**; with a deputy, all five sign in **10 hours** (`npm run away`: one person per role, each answering two hours after their turn).
- **Every signing role brings its own AI assistant, over Atlassian MCP.** One `rovo:mcp` server, **34 tools**, no API keys, open-source MIT [`SKILL.md`](skills/concordia-mcp/SKILL.md). The assistant takes a visible seat beside its role, checks the file and the evidence, tells only its person what is missing, asks other roles questions and drafts the approval. In the live run it found no evidence for one check and drafted nothing; once a link was attached it drafted, and a person pressed **Confirm approval**.
- **Assistants attend the meeting for people who can't.** Write a four-part handover and your own assistant speaks for your role over MCP, in timed turns, labeled as AI. Come in person and your own word replaces it. An AI chair with **zero vote** writes the board of what is agreed and still open, and the human convener sets the direction. All of this has run live on production Jira Cloud.
- **Five Rovo agents on the same back end.** Instructor, Release PM, Sign-off, Coordination and the meeting Chair work under the same rules as the panel. Teamwork Graph adds a linked goal's target date, Atlassian teams for roles, and issue comments for suggestions.
- **The guardrails are code, not prompts.** No external network permission (**Runs on Atlassian** eligible), a SHA-256 hash-chained record, **154 test scripts**, and **103,013 mixed valid and hostile calls with 0 rules broken**: [run them yourself](#try-to-break-the-sign-off-rules).

## Why Concordia

Picture **Pat**, a release PM leaving for two or three days while a release waits for their sign-off. **The problem isn't slow reviewers: when one signer is away, the whole line waits.** Concordia adds a named deputy, a fixed order across roles, and a private check before anyone signs.

Atlassian's public tracker has carried *"Delegation of approval rights"* ([JSDCLOUD-7867](https://jira.atlassian.com/browse/JSDCLOUD-7867)) since December 2018 (255 votes, still open). That request is for Jira Service Management approvals. Concordia brings the same need to ordinary Jira work items and adds a fixed order across roles, one person per role, a clean restart after a send-back, and meetings with assistants for absent people. Marketplace apps already offer multi-step approvals and delegates. Concordia puts them together with a seat for each signer's own MCP assistant and AI-chaired meetings on the same Jira issue.

On Concordia's own deterministic engine (`cd forge-app && npm run away`, assuming each signer responds 2 hours after their turn):

| PM away | No deputy | Named deputy |
|---|---|---|
| 2 days | 54 hours | **10 hours** |
| 3 days | **Out of time at 73 hours (2 of 5 signed)** | **10 hours** |

The simulation has one person per role. A request with no date asked for is planned 72 hours out, so a three-day absence uses up the window.

Concordia solves this inside one Jira issue panel: **sequential 5-step review**, **clean send-back & reset**, **automatic PM leave cover**, **AI-chaired meetings**, and **Atlassian MCP assistants** that verify and draft while humans hold the final signature.

## No Jira site? Try it in 30 seconds

```bash
cd forge-app && npm ci && npm run preview
```

Open http://localhost:5177/?as=fa_peer (Node 22.13+); you start as Robin. It runs the same panel and server code locally with an in-memory store and its own sample names (Jira, Rovo, MCP and the app's AI are disconnected). Switch personas under **Preview as** to see the deputy take over in a few short steps:

1. As **Robin**: press **Got it**. Press **Choose the file to review**, type `script-v1`, press **Save file**, then press **Approve plan**.
2. As **Pat** (PM): open **People & access**, enter today (UTC) for leave dates, press **Note leave**.
3. As **Alex** (PM deputy): open **Board**. It shows *"Your turn as the PM's deputy"*. Press **Approve plan**.

## Judge it yourself (Jira Cloud)

**Prerequisites:** a Jira Cloud site and an **organization administrator** to approve the Teamwork Graph read scopes on install. Once installed (production `3.23.0`; the first set-up can take a minute, so reload if the panel shows an error at first), the Concordia panel appears automatically on every new work item (`concordia-panel-on-create`). One site administrator can walk the full flow with **Try sample**—no Rovo or MCP setup required.

| Step | Do | You see |
|---|---|---|
| 1 | Open a standard work item (panel appears automatically; or press Apps → **Concordia**), then press **Try sample** | a sample video collecting requirements |
| 2 | Three times: press **Use draft**, then submit | **Release moved**, **Why this time**, and Step 1 active |
| 3 | Press **Got it**, then **Approve plan** | received is separate from signed; only the next role can sign |
| 4 | Press **Send back** with a reason, then **Ready for review** | earlier approval cancelled; Step 1 starts clean |
| 5 | Press **Approve plan** five times | all five signed; publish step reads **Not recorded** |
| 6 | Open **Already published? Record it**, choose **Published early**, press **Record early publish**, then open **Record** | complete SHA-256 hash-chained audit trail |

- **Rovo agents** (on Rovo-enabled sites): after step 1, open **Concordia Coordination Agent** in Rovo chat and ask: *"What is blocking the sample request on this work item right now, and who needs to act?"*
- **Atlassian MCP**: enable **Expose tools to MCP-compatible apps** in Atlassian Administration; on any open request press **Connect an assistant**, **Copy link**, and **Copy message**—no API keys needed.
- **Full step-by-step guide:** [`docs/JUDGE_GUIDE.md`](docs/JUDGE_GUIDE.md) covers expected UI states, the two-account PM deputy flow, and ready-to-paste Rovo/MCP prompts.

## For judges

| Criterion / Prize | Where to look |
|---|---|
| Technological implementation | [How it fits together](#how-it-fits-together) · [Try to break the sign-off rules](#try-to-break-the-sign-off-rules) · [app README](forge-app/README.md) · [threat model](docs/THREAT_MODEL.md) |
| Design | [What you see](#what-you-see): one panel, whose turn it is, one solid button, light & dark themes |
| Potential impact | [Why Concordia](#why-concordia): eliminates PM leave bottlenecks; built on a reusable multi-department rules engine |
| Innovation | [What you see](#what-you-see): per-role MCP assistant seats, AI-chaired meetings with zero vote, automatic PM deputy · [MCP skill](skills/concordia-mcp/SKILL.md) |
| Presentation | Demo video and [Judge it yourself](#judge-it-yourself-jira-cloud) |
| **Bonus: Best app with Atlassian MCP** | 1 `rovo:mcp` server, **34 tools** (16 read-only, 18 write), zero API keys, open-source MIT [`SKILL.md`](skills/concordia-mcp/SKILL.md) |
| **Rovo agents** | **5 `rovo:agent` modules** + **1 shared `rovo:skill`** (`concordia-comment-to-condition`, used by the four course agents) on the same Forge service layer |
| **Teamwork Graph** | **6 read-only scopes** reading linked Goals (target dates drive the plan), Teams (batch role assignment), and recent issue comments |

## How the 5-step chain works

Concordia runs inside a Jira issue panel for a five-role course video release team (with status visibility for the content instructor and outside video editor):

1. **Cross-review** by the other instructor
2. **PM draft review**
3. **Final cut & subtitles** by the PM
4. **Release sign-off** by the director
5. **Double review** by a second manager

then a **Publish record** that a person fills in after publishing. Concordia does not publish.

**Underneath: a reusable multi-department rules engine.** Ships ready for course video releases out of the box; a 7-department general product-release profile is also included at deploy time via `CONCORDIA_PROFILE=general` (details in [`forge-app/README.md`](forge-app/README.md)). In that general profile only Legal must be confirmed by a person by default; name an approver for a department to require a person there too. Signing in order is a choice per request there; the automatic PM deputy, the required file and the one-role-per-person rule belong to the course setup.

## What you see

- **Comments → one release time**: an assistant suggests a role's condition with the exact comment sentence, which the server checks word for word. Fixed rules pick one release time that meets every hard requirement, show **Release moved** and **Why this time**, and can preview another review length or urgency without saving.
- **Status** and **Progress & meetings** tabs (both under **More**): **Status** shows each role's announced leave, who covers it and where this request stands. **Progress** shows the number each person entered, as entered, and reserve work held ready; it is never turned into a verdict. Ahead, on track or behind comes from one place only: the PM's step target dates against who has signed. Nothing is estimated.
- **Who signs off** card: every step with its status, signer and time, and an assistant seat under each person. When a step's turn comes, its people listed in Concordia are mentioned on the issue (people who belong to a role only through a Jira group can act, but are not listed or @mentioned); the action card under the relay shows when they were notified and who pressed **Got it** (received ≠ signed), with the version, attached evidence links, any open parallel questions, and the one **Approve plan** / **Confirm approval** button. An outside assistant can take a seat under that role's step, shown by name: it gathers progress, verifies fixed-rule prerequisites (the file to review, check evidence, open questions) and marks the seat **Verified · ready** when complete, while only the person confirms. The **file to review** is chosen before the first approval of a course request: an approval with no file chosen is refused (an assistant's draft, a send-back and the administrator's own **Try sample** request are not approvals of a file, so they are exempt). It is shown on the approval card; each approval records the file it was given for, and a changed label or link voids earlier signatures and restarts step 1 and the PM can set **step target dates** and preview, then confirm, moving a release earlier.
- **In order**: a sign-off out of turn is refused, the account that opened the request never gives its cross-review, and one person signs the steps of one role only (the PM's two steps count as one role), whatever groups or cover they hold. Only a sample created via **Try sample** is exempt, and a sample never counts for the release gate. A one-instructor team has the PM open the request. A send-back needs a reason, keeps the earlier signatures as voided, and holds approvals until a new version is added or someone allowed presses **Ready for review**; then step 1 starts again. A request can be sent back three times; the fourth hands it to a person, who decides whether to re-open it.
- **People sign, assistants prepare**: for all five roles an assistant's approval is only a draft until that person confirms it in the panel.
- **Automatic PM cover**: only the PM has a deputy. An administrator names the deputy once; during the PM's announced leave (UTC dates) both PM steps go to the deputy by themselves (notification, reminders, signing, marked **Stand-in** in the panel and recorded as the PM's deputy; the publish task and closing a stuck request too) and go back when the leave ends. The PM can still sign during the leave. Name a deputy who holds no other signing role: one person signs for one role only, so a deputy who signed the PM steps cannot also sign as Director, and that step waits for another holder of the role. Other roles have no automatic deputy: the table flags leave that falls before the release. Separately, an administrator can name a stand-in for one person for up to two weeks (**While you are away**); an approval given with that person's role counts as that person's. Where a role has a named approver, the approval carries a receipt hash.
- **Publish record**: after the fifth approval the PM has one task; the result is recorded by a person, also as **Published early**.
- **All releases** with **Waiting on** and recently released videos; on the Board, **Open points**, **Send reminder** and **Decided before**; Jira write-back (comment, properties, sub-tasks), Teamwork Graph goals and teams, and a SHA-256 hash-chained record kept in the app's own storage (a local anchor checks it while a request is open; when a decision ends, its newest entry is also put on the Jira issue as an anchor).
### AI-chaired meetings (zero vote, human-owned outcome)

![Can't attend? Your own assistant speaks for your role over Atlassian MCP, and your word replaces it when you arrive](docs/images/assistant_in_meeting.png)

When roles disagree before signing, Concordia runs structured meetings right inside the Jira issue:
- **Timed 3-round structure:** the convener opens a topic, invites up to six roles (sending Jira notifications), picks a Plan or Debate format (or lets the AI Chair propose one), and runs timed rounds with turn enforcement.
- **Absent? Send your assistant via MCP:** someone who cannot attend submits a 4-part handover; their external AI assistant (or the app's built-in delegate) is instructed to speak from that handover and is clearly labeled as AI.
- **AI Chair with zero vote and strict cost cap:** the chair runs on Forge's built-in LLM while someone has the panel open (`CONCORDIA_AI_CHAIR=off` disables it, capped at **US\$2/day per site**). Atlassian also limits the whole app to US\$1 of Forge LLM use per hour across all sites; when that is reached, model calls fail until the next hour starts. It leaves the first two minutes of each turn to Rovo, in case someone asks the Chair agent; that agent has not yet chaired a live meeting. If the model fails twice, the app posts a "Plain summary (no AI)". All user text is passed as data, never instructions. The admission check refuses known injection patterns; a reworded order can pass it and enter the meeting, where the chair can mark it, but no text in a meeting can approve a step. After each round, the Chair posts a board: **Agreed**, **Different views**, **Still open** and **Left the topic**.
- **Humans set the direction:** only the human convener can set the final direction (requiring at least one human statement), automatically posting each role's action items back to Jira and generating checksummed Markdown minutes. Meetings never approve a sign-off step.

The panel calls a proposal a **request**, conditions **requirements** and sign-off **approval**. A general setup with seven departments (Product, Engineering, QA, Security, Legal, Marketing, Support & Ops) is available at deployment time via the developer Forge variable `CONCORDIA_PROFILE=general` (installers cannot switch profiles in the panel).

## How it fits together

### Architecture

![People, agents and assistants: one set of rules. Every request and both scheduled jobs go through one service layer](docs/images/architecture.png)

Every request and both scheduled jobs go through one service layer, so the same rules apply to a person in the panel, a Rovo agent and an outside assistant. The install and new-work-item triggers only set things up. In the course setup, confirming an approval works only in the panel; so do changing members and recording a release result.

Everything runs on Atlassian Forge; the manifest declares no external network permission. The two workflow validators block nothing until an administrator adds them to a transition. What an outside assistant reads goes to the AI tool its owner connected.

<details>
<summary>The same diagram as text</summary>

```mermaid
flowchart TB
  P["Jira issue panel<br/>people approve here"] --> S
  R["5 Rovo agents, 1 skill<br/>verify, draft, chair"] --> S
  M["Atlassian MCP, 34 tools<br/>your own assistant"] --> S
  V["2 workflow validators"] --> S
  T["2 scheduled jobs<br/>hourly sweep · weekly privacy report"] --> S
  S["One service layer<br/>identity · admission gate · sign-off chain · file lock<br/>PM deputy · meetings & AI chair · assistant seats · record"]
  S --> SQL[("Forge SQL<br/>SHA-256 hash chain")]
  S --> KV["Key-value storage<br/>change markers, record-gap marks"]
  S --> RT["Realtime"]
  S --> J["Jira: mention comments,<br/>properties, sub-tasks"]
  S --> TG["Teamwork Graph<br/>read only"]
  S --> LLM["Forge LLM<br/>AI chair, built-in delegate"]
  E["2 setup triggers<br/>install or upgrade · new work item"] -. "create tables" .-> SQL
  E -. "show the panel" .-> J
```

</details>

### Five sign-offs

![Five signatures, in a fixed order: the deputy signs both PM steps during leave, a send-back restarts at step 1](docs/images/five_step_flow.png)

If time runs out, or on the fourth send-back, the chain stops and a person decides. Nothing is approved automatically. After the fifth sign-off Concordia writes the decision comment and follow-up tasks to Jira.

### Who signs off

Each step pairs the person who approves with an assistant seat. The assistant checks evidence, drafts, or attends a meeting with a handover; only the person approves.

![A person signs, their assistant prepares: five steps, each with a person and an assistant seat](docs/images/seat_map.png)

A seat shows Checking, Draft ready, Verified · ready or Done, and a send-back returns it to Checking. There is one assistant seat per role per request. On a signing step only someone who holds that role, or the active PM deputy, can take it. The content instructor, who signs nothing, may also have a seat, set up by an instructor or an admin; the outside video editor has none.

## Rovo, MCP and Teamwork Graph

![Bring your own assistant, you keep Confirm: 34 MCP tools, the same rules as the panel, a person confirms](docs/images/mcp_assistants.png)

Five Rovo agents (instructor, release PM, sign-off and coordination, which share one Rovo skill, and the meeting chair, which is instructed to work only on its own meeting), and an Atlassian MCP server (`rovo:mcp`) with 34 tools. The panel flow works without Rovo.

Teamwork Graph is read-only, executed as the signed-in user through six read scopes: linked goals (when the Jira due date has passed, the goal's target date drives the plan), team memberships (an admin can assign a team's first 25 members to a role), and recent issue comments (up to 25 comments from the last 30 days, allowing the Instructor agent to quote exact sentences when suggesting conditions). If Teamwork Graph data is unavailable on a site, Concordia degrades gracefully and the sign-off chain continues without it.

## What it does not do

No student tickets, claim board, subtitle comparison, video generation or publish blocking on any video platform, and no connection to messaging, spreadsheet or ticketing systems. Notifications are @mention comments on the Jira issue.

In short: labels that people or agents type are shown as written and not checked; Concordia does not open evidence links; one course team per site; the whole chain must be approved before the release work has to start.

A meeting approves no step and changes no requirement, plan, or file version; at most 3 meetings can be open at once and 10 per request. **Copy minutes** exports the checksummed record directly to the clipboard.

<details>
<summary>All known limits</summary>

An assistant's seat label and a file label are text a person or agent types; they are shown as written and are not checked (a label can say anything, so read it with the name next to it). Of two agents taking the same seat at the same moment, one is refused; one agent can seat itself on any number of roles it holds. The seat of a role other than the PM stays if its person later loses the role (only PM seats are cleared when cover starts or ends). The button that ends an assistant's seat is **Remove**, so it is not mistaken for the leave a person notes in advance. A new step target date has to be today (UTC) or later. A date that passed before its step was approved stays the one that step is measured against, even if the PM moves or clears it; a PM can still move a date before it passes. An approval, a send-back, a withdrawal and a decision on an escalated request are written to the record first, and are refused if that entry cannot be written. For other actions the action still goes through: the failure is logged and the record is marked incomplete, which the record check shows and which keeps the release gate closed; an entry that was written but whose pointer was not is checked against the record itself and does not keep it closed (if the database, the key-value store and Jira all fail together, only the log has it). Admin and role-grant changes go to a global chain not surfaced in the panel. In the course setup, a request always opens with all five roles, roles cannot be added or removed afterwards, decision-maker overrides to approve over the chain are disabled (escalations can only re-open or reject), and the committed workflow validator checks that all five role approvals are on file. The cross-review guard checks the account that opened the request, so if another role such as the PM opens a request on an instructor's behalf, that instructor can still sign step 1. If a stand-in with no role of their own opens a request with a role an instructor handed over, that instructor cannot. The list of voided sign-offs on the chain card is kept in settings, not in the hash-chained record. Choosing the file to review for the first time after prior approvals exist, or changing it later, voids earlier approvals and restarts step 1 (concurrent signing during a version update is refused or voided inside the version lock); if storage fails mid-way through changing the file to review or moving a release earlier, the request stays locked in recalculation until the hourly job recovers it. Reading an overdue request through most read-tagged MCP tools settles it at once, as the hourly job would; `get-context-action` also stores the comment references it issues. The whole chain must be approved before the release work has to start (a request with no date asked for is planned 72 hours out). One course team per site: the roles, the PM deputy and leave apply to every video.

</details>

## Try to break the sign-off rules

`154 test scripts` · `500 fuzz histories (0 rules broken)` · `103,013 mixed valid and hostile calls (seeds 1..400, 0 rules broken)` · `34 MCP tools` · `5 Rovo agents` · `AI-chaired meetings` · `SHA-256 Forge SQL`

```bash
cd forge-app && npm ci && npm run fuzz:course
node --no-warnings scripts/fuzz-attack.mjs 400 1
```

`npm run fuzz:course` runs in ~30 seconds locally with no Jira site needed. It executes **500 randomized five-step histories** (out-of-turn sign-offs, dual-role attempts, leave transitions, send-backs, file version changes) and **50 concurrent burst runs** (up to 24 rounds × 60 simultaneous calls on a local SQL stand-in), verified by an independent rule checker: **2,528 approvals stored**, **12,312 refused or draft-only calls**, **1,004 send-backs**, and **over 37,000 non-approving concurrent calls** (exact count varies slightly with async scheduling) with **0 rules broken**. The deterministic attack suite (`node --no-warnings scripts/fuzz-attack.mjs 400 1`) runs locally and fires **103,013 mixed valid and hostile calls**: all 112 entry points tried, 93 reached a success path, **0 rules broken**.

To reproduce the PM absence simulation (`cd forge-app && npm run away`, <1 second): four people sign five steps (each 2 hours after their turn starts) in **10 hours**. Without a deputy, a 2-day PM absence takes **54 hours** and a 3-day absence runs out of time at **73 hours** with only **2 of 5** signed. With a named PM deputy, both stay **10 hours**. All figures are asserted in `npm test` (154 test scripts, passing on Node 22 CI).

## Read next

- App, permissions, install, walkthrough and limits: [`forge-app/README.md`](forge-app/README.md)
- Tool rules for third-party agents (MCP): [`skills/concordia-mcp/SKILL.md`](skills/concordia-mcp/SKILL.md)
- Threat model (docs-vs-code parity enforced automatically in CI via `docs.controls.test.js`): [`docs/THREAT_MODEL.md`](docs/THREAT_MODEL.md)

Built for Atlassian Codegeist 2026 (Apps for Business Teams). Licence: MIT, see [`LICENSE`](LICENSE).

[install]: https://developer.atlassian.com/console/install/e096a4fb-1eb4-4b6e-9e91-6c3cf02d00c6?signature=AYABeLhdiaHFe1SopEKAgv3i8%2FgAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBV6a97bNiXSaFeiWJoJmutwAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDMTGSTKtiPNaBWcNbAIBEIA7AJMdfZ2YOg%2B1rFssZ8vL8hUPvsfdhehys%2FAdororoRdWCS1fJxhCGEhaYjyMk4%2BMqAWfKW4j0M6HE%2F4AB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgGEcsTp2FFRahq4KcjfHw44AAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMkf5FMJ7BTaxmoTJUAgEQgDvFWIakrJxev2HVpLy2ZYDn%2BkbD4DShhY0saphfKXwWYhrIYoHEK4MJe5qPev0n4MxAqm%2FoHFdwA%2BY9SQAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAUTMTPVAMVSfDyAyhM7CoPsAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAxwnw3v0I%2FkFO56BJ8CARCAOxM7c4BKjjTiz%2Fp1OL2z0Xy70Mvl5pNPiS78yzH69WnqK7639%2B7covsC56HyyK7MxcHBD%2B%2F27i677r7%2FAgAAAAAMAAAQAAAAAAAAAAAAAAAAAO3bicp8hvVzNtvc8GnVfTv%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADJX8Ekap62P%2FQxqXgPbmTYO3GslHtCJ2LWqEWCNI6RFATh5QOKU4hS1DEWqb8vw%2BJ7o%2FC7GT4vN6Sol6aTjbWv9%2BvA%3D&product=jira

## Live verification summary

- **All five steps live with the PM on leave (`3.23.0`, KAN-44, in the demo video):** on 2026-12-22 four accounts signed the whole chain on production while the PM was on leave. The deputy signed steps 2 and 3, marked *Signed as the PM's deputy*; at step 4 the panel asked for another Director, because the deputy had already signed as PM. On step 3 an MCP assistant, told to draft only if every check passed, found no evidence for the subtitle proofread and drafted nothing; after a link was attached it drafted, and a person pressed **Confirm approval**. A person then recorded the early publish. The accounts, files and evidence links are demo data.
- **What ran live on `3.22.0`:** an AI-chaired round with its board, an assistant speaking over MCP, the person replacing it and a refused injected order, recorded on production on 2026-12-21 and 2026-12-22. `3.23.0` changes only the database set-up. Send-back last ran live on an earlier production release and is covered by the local test scripts and fuzzing.
- **A false "Could not reach Concordia":** on 2026-12-19 the panel showed this message twice although the action had gone through; the cause is not known. Reload the panel and look at the result before pressing again.
- **Sequential 5-step review & publish record:** verified live on Jira Cloud across four accounts (automatic panel display on new work items, file-to-review guard, out-of-turn refusal, sequential sign-off, SHA-256 record verification, early publish recording).
- **Send-back & clean restart:** verified live with one administrator account (reason required, earlier approvals cancelled and kept visible, **Ready for review** restarts cleanly at step 1).
- **Automatic PM leave cover:** verified live (PM notes leave, steps 2 and 3 route automatically to the pre-named deputy, one-role-per-person guard blocks step-1 signer from stepping into step 2, deputy signs steps 2 and 3 marked *Signed as the PM's deputy*).
- **AI-chaired meetings & Atlassian MCP (34 tools):** verified live (meeting open & invites, AI Chair agenda proposal and round summary with zero vote, convener **Set the direction** write-back, MCP assistant speaking from a handover labeled *Their assistant*, MCP assistant checking & drafting step 2 confirmed by a human in the panel, light & dark Jira themes).
- **5 Rovo agents & Teamwork Graph:** each of the five Rovo agents answered single questions live on a Rovo-enabled development site (the Coordination agent read a sample request; the three other course agents answered single questions on an open request; the Chair agent, asked on dev `8.1.0` and `8.10.0`, did not find the meeting; the AI Chair ran live on production Jira meetings; full multi-turn Rovo chat conversations have not been live-tested). Teamwork Graph goal target-date planning was verified live on a development site; team-to-department assignment ran there once, for a team whose one member already held the department. Both are covered by automated tests.
- **Automated test suite:** 154 test scripts (`npm test`), the UI build check (`npm run verify:ui-build`), and randomized + concurrent fuzzing (`npm run fuzz:course`) pass on Node 22 CI; deterministic attack fuzzing (`node --no-warnings scripts/fuzz-attack.mjs 400 1`) passes locally; both Jira workflow validators are verified by automated tests.

<details>
<summary>Live verification log (appendix)</summary>

- **2026-12-07 / 2026-12-08 (dev `7.28.0` / prod `2.3.0`–`2.6.0`):** initial solo walkthroughs, MCP client seating & drafting, full sign-off with send-back on `2.6.0`, and single-question checks across the four course Rovo agents on a Forge demo/dev site.
- **2026-12-19 (prod `3.3.0`, `3.12.0`, `3.14.0`, `3.15.0` & dev `8.1.0`, `8.10.0`):** two-to-four-account production runs covering sequential 5-step sign-off (`3.3.0`), AI-chaired meetings (`3.12.0`), MCP assistant meeting handover & PM deputy signing steps 2 and 3 (`3.14.0`), and automatic panel display on new work items (`3.15.0`); Chair agent single-question checks on dev `8.1.0` and `8.10.0`.
- **2026-12-21 / 2026-12-22 (prod `3.22.0`):** AI-chaired rounds with the board, an outside assistant speaking over MCP from a handover, the person's own statement replacing it, the convener's direction posted back to Jira, and an injected order refused with `E_ADMISSION`.
- **2026-12-22 (prod `3.23.0`):** a fresh install whose first database set-up run was cut off after 25 seconds and finished by the automatic retry within about a minute; then the full five-step chain on KAN-44 with four signing accounts and the PM on leave, an MCP check that refused to draft without evidence and then drafted, and the publish record.

</details>

Full technical details and limits: [`forge-app/README.md`](forge-app/README.md).
