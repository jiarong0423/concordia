# Concordia

**Concordia: AI assistants check the evidence, draft the approval and attend the meeting. People sign.** Every signing role on a Jira issue can bring its own assistant over Atlassian MCP (no API keys; it signs in with the person's Atlassian account). Fixed rules check privately that a version is set, an evidence link is attached for each check and no question is waiting before showing **Verified · ready**, a deputy covers PM leave automatically, and only people press **Confirm approval**. Concordia is a Forge app for Jira Cloud that runs in a Jira issue panel. It is set up for a course video team: five roles sign one after another, each turn is announced on the issue, and what was sent back stays on record. One issue is one video.

| Step | Role key | Signs |
|---|---|---|
| 1 | `peer_fa` | cross-review by the other instructor |
| 2 | `pm_review` | PM draft review |
| 3 | `pm_final` | PM final cut and subtitles (the editor works outside Concordia) |
| 4 | `director` | release sign-off |
| 5 | `manager_two` | double review |
| 6 | | publish record: a person records the result after publishing. Concordia does not publish |

Setting the Forge environment variable `CONCORDIA_PROFILE=general` sets up seven general departments instead (Product, Engineering, QA, Security, Legal, Marketing, Support & Ops). Roles cannot be edited in the panel. Drafting by an assistant needs a Rovo agent or an MCP client; without either, people type requirements into the panel and the rest of the flow is the same.

## How one video runs

The panel calls a proposal a **request**, conditions **requirements** and sign-off **approval**; action and MCP tool names keep the older words.

1. Open a request on the video's Jira issue with all five roles. The course team always signs one role at a time, in order: the form says so and has nothing to tick.
2. Each role states its requirements: release timing (PM), checks (cross-review, final cut) and minimum review time (director, second manager). An assistant can suggest them from comments; a suggestion counts only after someone in that role uses it and sends it.
3. When every role has answered, fixed rules (no model) pick the release time that meets every must-have requirement, and say why.
4. The chain starts. The role whose turn it is gets an @mention on the issue; its person presses **Got it**, then **Approve plan** or **Send back** with a reason. A sign-off out of turn is refused, and nothing is approved in advance.
5. A send-back keeps earlier signatures as voided and mentions the opener, those signers and the issue's reporter and assignee with the reason. Nobody can approve until a new file to review is added or the opener, that role, the PM or an administrator presses **Ready for review**; then step 1 starts again. The opener never gives the cross-review of their own request (only an administrator's own marked sample created via **Try sample** is exempt).
6. For all five roles an assistant's approval is only a draft; it counts when that person confirms it in the panel. Only the PM has a deputy: an administrator names it once (**People & access → PM deputy**), and during the PM's announced leave both PM steps go to the deputy automatically, marked **Stand-in**, then return. The deputy also gets the publish task, and can record the result, re-open or withdraw. A waiting step moves at once when leave or the deputy changes, and within an hour when a leave starts or ends by date (UTC). A role with a named approver gets a receipt with the record's hash.
7. After the last sign-off Jira gets a decision comment, issue properties and follow-up sub-tasks (and, from 3.12.0, a display property on every new work item, written by the `concordia-panel-on-create` trigger so Jira shows the panel at once), including the PM's "Publish the video, then record the result". The publish step reads **Not recorded** until a person records it; a video that went out before its planned time is recorded as **Published early**.

## What is in it, and how each part was checked

Every row names the automated test behind it. The five-step chain, the PM deputy, the MCP evidence check and draft, and the publish record also ran live on production `3.23.0` (2026-12-22); the AI-chaired meeting, with an assistant attending over MCP, ran live on production `3.22.0` (2026-12-21 and 2026-12-22). Dates and builds are in the [live verification summary](../README.md#live-verification-summary) and the [live log](../docs/LIVE_LOG.md). **Tested** means covered by the local test suite (fake adapters, an in-memory store or a local SQL stand-in, fake DOM).

| Part | Checked |
|---|---|
| **Course team setup** (default), **Who signs off** (people and assistant seats), signing in order, out-of-turn refusal, send-back with voided signatures, **Stand-in**, receipts, **Waiting on** by role | Live on production (signing in order, the deputy, one person per role), and tested (`sequential.chain.test.js`, `approval.route.test.js`) |
| **Agent seats** (`take-seat-action`, `leave-seat-action`, `get-seats-action`), **file to review** (a "deliverable version" in the code) that voids signatures when changed, **step target dates** (a pace pill on each release in **All releases**) and a **previewed, confirmed move earlier** | Live on production (the file to review, the evidence check and the draft over MCP), and tested (`agent.seats.test.js`, `deliverable.version.test.js`, `pm.milestones.test.js`) |
| **AI-chaired meetings**: a chair with no vote writes the board, an assistant attends for an absent person over MCP, the person's own word replaces it, an injected order is refused | Live on production, and tested (`meeting.v2.test.js`, `meeting.chair.v2.test.js`, `seat.meeting.test.js`, `fuzz.meeting.test.js`) |
| **Turn notifications** and **Got it**; the chain status agents read | Live on production (turn notices), and tested (`sequential.chain.test.js`, `course.sample.test.js`) |
| **Publish record**: never marked until a person records the release result | Live on production, and tested (`sequential.chain.test.js`) |
| **Try sample** for a course video | Live on production `3.23.0` (KAN-46), and tested (`course.sample.test.js`) |
| **Request head** (title, what is due, one solid button), **five steps** (Opened, Requirements, Plan, Approval, Release) and the **merge graph** (department cards feeding one release node with a counter) | Tested (`confluence.test.js`, `pipeline.test.js`) |
| **Why this time**: approval window, each check and the review time with hours and department | Tested |
| **Where it is stuck** (department cards and the block under them): who owes what, for how long, who can act, suggested help. A person edits and sends a reminder as an @mention comment (one per department and request every 4 hours). Assistants can read this, not send | Tested (`blockers.test.js`) |
| **Open in comments** (Context tab): up to 5 comment sentences that look undecided, for a person to ask about, mark settled or drop | Tested (`blockers.test.js`) |
| **Follow-up tasks**, later **What happened after** (under the graph once decided): write-back receipt, sub-task status read as the viewer (done, done late, open, overdue, could not be read), goal then and now, evidence links, and a result a person records (as planned, late, rolled back) | Tested (`outcomes.test.js`) |
| **Decided before** (Context tab): up to 5 earlier decisions on this, the parent and linked issues that you may see, with the reason, checks, follow-up and result | Tested (`outcomes.test.js`) |
| **Found in comments**: assistant suggestions with the quoted sentence, checked word for word against the comment. A department sees its own above its form on the Now tab; the Context tab holds the counts, AI levels and other departments' suggestions. The department uses or dismisses each one; nothing fills a draft by itself; each department has an off switch and an earned level (L0 to L2, Legal up to L1) | Tested (`ai.suggestions.test.js`, `ai.trust.test.js`) |
| **All releases**: counts (Stuck, I owe, In 7 days), one route per release on a date axis, **Needs you**, **Table view** | Tested (`upcoming.batch.test.js`, `route.model.test.js`) |
| **Approve automatically if met** and **Also send … timing (auto-approves)** start unticked; a re-opened request asks each department to **Keep as is** or change; **Ask a person** needs a reason and a second press; **Reject request** needs a second press | Tested (`review1201.test.js` and panel tests) |
| Shared Rovo skill `concordia-comment-to-condition` used by the four course agents | Tested (`manifest.test.js`) |
| Drafts, decision record export (text or CSV), questions between departments, team changes, escalation, stand-ins, release watchers, automatic @mention notices and reminders, hourly sweeper, two Jira workflow validators, live updates between panels, weekly personal data report, several people deciding together | Tested |

### Earlier live checks

Twelve parts were also checked live on earlier releases (4.6.0 to 7.11.0); they are listed in the appendix with the dates that were kept.

## Requirements

- A Jira Cloud site. **Installing needs an organization administrator**, because the app asks for Teamwork Graph read permissions (the comment at `manifest.yml:1448` says so; this was not tried on a second site).
- A Jira site administrator is automatically a Concordia administrator, who can assign departments or use demo mode.
- **Rovo** agents work only on plans that include Rovo, or on a Forge demo site. The panel flow does not need Rovo.
- **MCP tools** work only after an administrator turns them on in Atlassian Administration: open this app's details and find **Tools** at the bottom.
- No external service or API key. Data is stored in Forge SQL.

### Permissions (all scopes in `manifest.yml`)

| Scope | Used for |
|---|---|
| `read:jira-work` | reading the issue, linked issues, sub-task status and your permissions on the issue |
| `write:jira-work` | comments and @mentions, issue properties, sub-tasks and their assignee (never the issue's status or due date) |
| `read:jira-user` | Jira groups, people search, display names |
| `storage:app` | change markers in Forge key-value storage, so unchanged boards and idle sweeps skip SQL, and a gap mark when a record entry could not be written |
| `report:personal-data` | weekly report of stored account ids; closed accounts are erased |
| `read:graph:issue:jira`, `read:graph:goal:atlassian`, `read:graph:goal-update:atlassian`, `read:graph:team:atlassian`, `read:graph:user:atlassian`, `read:graph:issue-comment:jira` | read only, as the person: goals an issue (or its parent) supports with state and target date, your teams and their members, recent issue comments |

## Install and first run

Install with the installation link in the submission on a Jira Cloud site where you are the organization administrator. The link installs production `3.23.0` (five Rovo agents, 34 MCP tools, AI-chaired meetings, automatic panel display on new work items). Approve the permissions on the consent screen and the Forge SQL tables are created automatically on install (this can take a minute; if the panel shows an error at first, wait and reload). To deploy your own copy, see **Tests, build and deploy** below.

1. An organization administrator opens the installation link, chooses the Jira site and approves the permissions. The database tables are created on install.
2. Open a Jira issue and the **Concordia** panel. If it is not shown, press the Apps icon on the issue toolbar and choose Concordia.
3. Give people roles in one of these ways (they add up):
   - **One person (demo mode):** on an issue with no request, an administrator who holds no role, or every role, sees **Try sample**. It is the only request one person can sign from start to end. **People & access → Try it alone (demo mode) → Take all roles** (press twice) shows each role's cards; any other request needs a different person per role.
   - **Real teams:** in **People & access**, search for a person or paste an account id, choose a role and press **Assign**; or use **Assign from your teams**. At most 50 people per role and 500 assignments.
   - **Jira groups:** `concordia-peer-fa`, `concordia-pm-review`, `concordia-pm-final`, `concordia-director`, `concordia-manager-two`; also `concordia-deciders` (escalations) and `concordia-watchers` (read only).

Only a person in the panel can change membership. Someone with no role and no watcher role sees whom to ask, and cannot answer for a role. In the course setup the collecting window is one day. A sign-off chain stays open until the release work has to start (with no date asked for, approvals stay open for 72 hours); **People & access → Response windows** changes new deadlines, and the PM's step target dates do not move them. One course team per site: the roles, the PM deputy and leave apply to every video. The issue's reporter and assignee can follow its requests read-only without a role.

## Quick walkthrough (panel, one person)

1. Press **Try sample**. One video opens with two requirements sent and three sample suggestions (**Peer Instructor**, **PM Cut & Subtitles**, **Director**).
2. For each of the three suggestions, press **Use draft** (a sentence written for the sample), then submit (**Submit checks** / **Submit review**). Once all five roles have sent their requirements, **Who signs off** shows step 1 as the current turn and when it was notified.
3. Press **Got it**, then **Approve plan**. The turn moves to step 2.
4. On the next step, open **Send back**, type a reason and press **Send back**: the earlier signature appears under **Cancelled approvals** and approvals wait. Press **Ready for review** to start again at step 1.
5. Approve each step in turn. The decision is committed, **Follow-up tasks** appear and the publish step reads **Not recorded**. Under **Already published? Record it** you can record an early publish.

The full steps with expected results are in `docs/JUDGE_GUIDE.md` (also in the testing instructions of the submission).

## Rovo agents and MCP

| Rovo agent | Actions | Main jobs |
|---|---|---|
| Concordia Instructor Agent | 22 | suggest and send content checks, say whose turn it is, **draft** a cross-review approval |
| Concordia Release PM Agent | 24 | suggest and send timing and final-cut checks, **draft** a PM approval, preview "what if" |
| Concordia Sign-off Agent | 20 | suggest and send review time, **draft** a release sign-off |
| Concordia Coordination Agent | 25 | open a video's chain, who is waited for, blockers, history, upcoming releases |
| Concordia Chair Agent | 4 | chair one meeting when its convener calls it up: propose how it ends, write the board; no view, no vote, approves nothing |

The agents are instructed to ask before any write and to treat comment text as data. In a meeting an assistant may speak for its role or chair; only the person who opened the meeting sets its direction, and nothing said there approves a step. How meetings work is in the repository README, under **AI-chaired meetings**. Neither agents nor MCP clients can mark a turn as received, confirm a course role's approval, send reminders, settle open points, record a release result, use or dismiss a suggestion, escalate, withdraw or change membership.

- The MCP server `concordia-mcp-server` offers **34 tools** (16 marked READ-ONLY, 18 WRITES; READ-ONLY means it never changes a request, a condition or a sign-off; reads still remember the comment refs they hand out, and reading an overdue request does the hourly sweeper's overdue step early) out of the app's 36 actions; `submit-constraints-action` and `discard-draft-action` are not offered. A client acts as the signed-in person. In the course setup its approvals are drafts; in the general setup it can approve with `sign-off-action` for departments other than Legal, so keep write confirmation on.

1. An administrator turns on this app's tools in Atlassian Administration (the app's **Tools** page, "Expose tools to MCP-compatible apps").
2. Add the server to an MCP client over HTTP with the URL `https://mcp.atlassian.com/forge/<appId>`, where `<appId>` is the UUID after `app/` in `manifest.yml`.
3. Enable the server in the client, sign in, then ask who you are in Concordia.

Tool rules for third-party agents: [`../skills/concordia-mcp/SKILL.md`](../skills/concordia-mcp/SKILL.md). Rovo skill: [`skills/concordia-comment-to-condition/SKILL.md`](skills/concordia-comment-to-condition/SKILL.md).

## Tests, build and deploy

Requires Node.js 22.13 or later (matching `nodejs22.x` in `manifest.yml`; tests use built-in `node:sqlite`). CI (`.github/workflows/test.yml`) runs `npm ci`, `npm test`, `npm run verify:ui-build`, and `npm run fuzz:course` on Node 22.

```bash
cd forge-app
npm ci
npm test                  # 154 test scripts in sequence; no Jira site or login needed
npm run build:ui          # bundle the panel into static/ui/build/
npm run verify:ui-build
npm run preview           # local panel: made-up course team and sub-task statuses (COURSE_TEAM=0 for the general setup)
```

Four more chaos scripts run separately (`npm run test:chaos:d1_d6`, `d2`, `d3_d5`, `d4`). In the public copy one check in `security.regressions.test.js` is skipped, because the local sign-in helper it tests is not part of the copy. To run your own copy, in a terminal signed in with `forge login`:

```bash
forge register            # your own app id in manifest.yml
npm run build:ui          # before every deploy
forge deploy -e development   # the first deploy that adds the llm module is a major version upgrade: Forge stops with MAJOR_VERSION_RULE until you run it again with --approve MAJOR_VERSION_RULE
forge install -e development --product jira --site <your-site>.atlassian.net
forge install -e development --upgrade    # after a deploy that adds a permission
```

`manifest.yml` declares `app.rovo` for apps with `rovo:mcp` or `rovo:skill`. Deploy with Forge CLI 16.0.0 or newer.

## Project layout

```
manifest.yml     5 rovo:agent, 1 rovo:skill, 1 rovo:mcp (34 tools), 36 actions, jira:issuePanel,
                 2 jira:workflowValidator, sql, llm, 2 trigger, 2 scheduledTrigger
skills/          the Rovo skill
src/index.js     production wiring; src/resolver.js serves the panel; src/app.js dispatches calls
src/core/        service, state machine, sign-off chain, team profiles, admission gate, audit chain, blockers, outcomes
src/core/service/ the parts of the service: access, people, sign-off, intake, planning, board, audit, assistant seats, meetings, AI chair
src/adapters/    Forge SQL, access directory, Jira, issue context, sub-task status, Teamwork Graph, arbiter, hot-key storage, issue access, Forge LLM, panel visibility
static/ui/src/   panel source
test/            test scripts and helpers
scripts/         UI build and verify, local preview, public export
```

## Limits

- **Live verification scope.** The five-step sign-off chain, automatic PM deputy signing steps 2 and 3, AI-chaired meetings, MCP assistant meeting handovers, MCP step-2 verification & drafting, dark theme, and publish recording were verified live on Jira Cloud production (`3.3.0`–`3.23.0`) across up to four accounts, and send-back with a restart on `2.6.0` and again on `3.23.0` (KAN-46, one administrator account); each of the five Rovo agents answered single questions live on a Rovo-enabled development site (full multi-turn Rovo chat conversations have not been live-tested). Named approvers with receipts and a chain with five real people have not been run live. Two Jira workflow validators are verified by automated tests. On `3.22.0` an AI-chaired round with its board, an assistant speaking over MCP, the person replacing it and a refused injected order ran live. On `3.23.0` (2026-12-22, KAN-44) four accounts finished all five steps with the PM on leave and the deputy signing steps 2 and 3, and an MCP assistant refused to draft step 3 until the missing evidence link was attached; on KAN-46 one administrator account walked **Try sample** through a send-back, a clean restart, all five signatures and an AI-chaired meeting.
- **Course chain scope.** No student tickets, claim board, subtitle comparison, video generation or publish blocking on any video platform, and no connection to messaging, spreadsheet or ticketing systems. A turn notification is one @mention comment per step and plan. Halfway to a request's deadline the hourly sweeper adds one automatic @mention reminder for the people whose answer is missing, and it is never repeated; a person can send more (one per department and request every 4 hours). If sign-offs are not finished inside the window, a person decides.
- **Teamwork Graph** results depend on the site's data and the viewer's access. Comments read are from the last 30 days (up to 25, first 1,000 characters each). If they cannot be read, there are no suggestions or open points from real comments; the rest of the flow works.
- **Reading comments is rule-checked, not understood.** The quote check shows a sentence is in the comment, not that it states a condition. Open points are picked by fixed wording rules and can miss or over-flag.
- **Reminders and deadlines.** People who belong to a department only through a Jira group can act but are not listed or @mentioned. The halfway-to-a-deadline reminder and the handling of overdue proposals nobody opens run in an hourly job, so short windows can miss the reminder and escalation can be up to an hour late.
- **History informs people.** Earlier results do not change the rules. A result can be recorded once a release is decided; before the planned time it can only be early or taken back. A status that cannot be read is shown as unread. A decided release with no result stays in **All releases** for up to 14 days (with a result, 24 hours).
- **Re-opened requests** are planned again when the new collecting window ends, even if every department has already pressed **Keep as is**.
- **Planning.** Release slots are every 2 hours within 96 hours; the search goes further (at most 60 days) when a department chooses to aim for the deadline or gives a "Not before" date beyond that range. A Jira due date is read as 23:59 UTC. The general setup has no Finance department.
- **Separation of duties.** In the course setup one person signs the steps of one role only (the PM's two steps count as one role), even when they hold other roles or cover for the PM; in the general setup one person holding several roles can approve for each (in the panel only, for roles that confirm in person) and the decision comment records it. In the course setup, escalated requests can only be re-opened or rejected (decision-maker overrides cannot approve over the five-role chain). The opener never gives the cross-review of their own video in the course setup (the app cannot list a Jira group's members, so it does not guess that nobody else holds the role); only a sample created via **Try sample** is exempt, and a sample never counts for the release gate. The release gate also needs the newest request on the issue (samples left out, and requests their own opener withdrew before anybody else worked on them) to be the committed one, with its record complete; a newer request that was sent back, expired, or was withdrawn after somebody else worked on it keeps the gate closed.
- **Screening and audit.** The filter that refuses secrets and instruction-like text and masks e-mail addresses, Taiwan IDs and phone numbers (also in comments handed to assistants) is pattern-based and will not catch paraphrased prompts. An approval, a send-back, a withdrawal and a decision on an escalated request are refused when their record entry cannot be written; for other actions a failed write logs `ERROR`, does not block the action, and marks the record incomplete, which the record check shows and which keeps the release gate closed; per-proposal audit chains are checked against anchors in the database and on the Jira issue (someone able to change all three together would not be detected), while admin and role-grant changes go to a separate `_global` chain that is not read or verified in the panel.
- **Preview platform features** (`rovo:mcp`, `rovo:skill`, workflow validators, Teamwork Graph) may change. Validators apply to company-managed projects and block the transition if they cannot check.
- **Concurrency, caps and recalculation locks.** Binding or changing a deliverable version clears or voids earlier signatures inside the proposal version lock, and concurrent sign-off calls re-verify the bound version and arbitration. Concurrent sign-off calls for the same role are serialized and guarded in `signoff.js` (verified by 50 concurrent SQL burst runs with about 37,000 non-approving concurrent calls and 0 rule violations). Per-proposal caps apply to questions (5 open per dept, 25 total), team changes (3 applied, 12 total attempts), manual reminders (20 total, 4h per-role cooldown), non-sample assistant suggestions (80 total), and evidence links (100 atomic counter). If storage fails mid-way through changing the file to review or moving a release earlier, the request stays locked in recalculation until the hourly job recovers it.

## License

MIT, see `LICENSE`. The MCP skill file `../skills/concordia-mcp/SKILL.md` carries the same licence text so it can be used on its own.

## Appendix: earlier development runs (history)

**Live x.y.z** means seen on a Forge demo development site, with one account, on that earlier version and with the general departments during earlier development runs. **Local** (**Tested** in the table above) means covered by the local test suite (fake adapters, an in-memory store or a local SQL stand-in, fake DOM). Some Local rows were also walked later on the development site with the course setup (7.24.0 to 7.30.0, an earlier batch; this file's appendix dates 7.24.0 and docs/LIVE_LOG.md 7.28.0, the dates of the others were not kept; PM deputy cover and **Got it** with two accounts, the rest by one administrator account): the sign-off chain, **Got it**, turn notifications, PM deputy cover, send-back with voided signatures, files to review, step target dates, move-earlier, agent seats with an agent draft, and the **Connect an assistant** card. No raw log of these walks was kept; the current live runs are the ones named above the table.

Earlier development walks (prior to production `3.15.0`): The course setup was walked on the development site, mostly by one administrator account; only PM deputy cover, with the deputy pressing **Got it**, used two accounts. On the initial Forge demo walk, the Coordination agent read it in Rovo chat; the other three course agents answered a starter question only. (Later, the three other course agents answered single questions on an open request, and the Chair agent, asked on dev `8.1.0` and `8.10.0`, did not find the meeting.)

- 2026-12-05: `app.rovo` added to the manifest with Forge CLI 16.0.0 (`forge lint` in CLI 15.0.0 refused it); solo walkthrough by hand on production 2.0.0.
- 2026-12-07: on a Forge demo site, **Try sample** and the Coordination agent in Rovo chat; the first MCP client, a command-line one, on production.
- 2026-12-08: solo walkthrough on production 2.4.0; the other three course agents on an open request on the development site; a desktop MCP client on production.
- 2026-12-09: solo walkthrough on production 2.6.0.

### Earlier live checks on releases 4.6.0 to 7.11.0 (history)

The first of these, 4.6.0 and 4.7.0, ran on 2026-11-08; all of them ran before 2026-12-02, when 7.24.0, a later release, was deployed. The file names of notes and screenshots kept outside this repository date 7.2.0 to 7.7.0 to 2026-11-09 and 7.8.0 to 7.11.0 to 2026-11-16; they were not matched to each row. No raw log of these runs is part of this repository; the notes and screenshots are kept in the evidence pack outside it.

These ran on earlier releases, on a Forge demo development site with one account and the general departments. They do not cover what changed since. Rows naming Rovo review cards or the Legal agent used the general-setup agents, which this release no longer ships.

| Part | Checked |
|---|---|
| Issue panel: proposal, plan in plain words, "Record verified" audit-chain badge | Live 4.6.0 to 4.8.0 |
| Rovo agents write after Rovo's review card (Security checks, Legal review time) | Live 4.6.0 to 4.8.0 |
| Legal agent can draft; a person confirms in the panel | Live 4.6.0 to 4.8.0 |
| MCP client: `who-am-i`, then submitting Engineering's release window | Live 4.6.0 and 4.7.0 |
| Commit write-back: decision comment with @mentions, five assigned sub-tasks | Live 4.7.0 |
| Teamwork Graph: goal the issue supports (via its parent) and the person's teams | Live 6.1.0 |
| Teamwork Graph: goal target date drives the plan when the Jira due date has passed | Live 7.2.0 |
| Teamwork Graph: give a team a department (ran; its one member already held it) | Live 7.3.0 |
| Cross-team agent opens a proposal after confirmation; the open panel shows it without a reload | Live 7.4.0 |
| Pre-filled new-request form that also sends your own timing; withdrawing that test request | Live 7.7.0 |
| Relationship map: goal, teams, who is awaited | Live 7.8.0 and 7.9.0 |
| At-a-glance decision card and step strip (earlier design) | Live 7.11.0 |
