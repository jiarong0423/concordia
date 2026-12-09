# Concordia

**Concordia** lets every signing role on a Jira issue seat its own Atlassian MCP checker (no API keys; it signs in with the person's Atlassian account): people do the work, fixed rules verify the version and evidence privately before showing **Verified · ready**, a deputy covers PM leave automatically, and only people press **Confirm approval**. Concordia is a Forge app for Jira Cloud that runs in a Jira issue panel. It is set up for a course video team: five roles sign one after another, each turn is announced on the issue, and what was sent back stays on record. One issue is one video.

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
5. A send-back keeps earlier signatures as voided and mentions the opener, those signers and the issue's reporter and assignee with the reason. Nobody can approve until a new deliverable version is added or the opener, that role, the PM or an administrator presses **Ready for review**; then step 1 starts again. The opener cannot give the cross-review while another Peer Instructor exists.
6. For all five roles an assistant's approval is only a draft; it counts when that person confirms it in the panel. Only the PM has a deputy: an administrator names it once (**People & access → PM deputy**), and during the PM's announced leave both PM steps go to the deputy automatically, marked **Stand-in**, then return. The deputy also gets the publish task, and can record the result, re-open or withdraw. A waiting step moves at once when leave or the deputy changes, and within an hour when a leave starts or ends by date (UTC). A role with a named approver gets a receipt with the record's hash.
7. After the last sign-off Jira gets a decision comment, issue properties and follow-up sub-tasks, including the PM's "Publish the video, then record the result". The publish step reads **Not recorded** until a person records it; a video that went out before its planned time is recorded as **Published early**.

## What is in it, and how each part was checked

**Live x.y.z** means seen on a Forge demo development site, with one account, on that earlier version and with the general departments; the evidence file named is kept in the private project repository. **Local** means covered by the local test suite (fake adapters, an in-memory store or a local SQL stand-in, fake DOM). Some Local rows were also walked later on the development site with the course setup (7.24.0 to 7.30.0; PM deputy cover and **Got it** with two accounts, the rest by one administrator account; notes in the project repository): the sign-off chain, **Got it**, turn notifications, PM deputy cover, send-back with voided signatures, deliverable versions, step target dates, move-earlier, agent seats with an agent draft, and the **Connect an assistant** card. Later live runs are listed under **Live checks are partial** below.

| Part | Checked |
|---|---|
| **Course team setup** (default), **Who signs off** (people and assistant seats), signing in order, out-of-turn refusal, send-back with voided signatures, **Stand-in**, receipts, **Waiting on** by role | Local (`sequential.chain.test.js`, `approval.route.test.js`) |
| **Agent seats** (`take-seat-action`, `leave-seat-action`, `get-seats-action`), **deliverable version** that voids signatures when changed, **step target dates** (a pace pill on each release in **All releases**) and a **previewed, confirmed move up to N hours earlier** | Local (`agent.seats.test.js`, `deliverable.version.test.js`, `pm.milestones.test.js`) |
| **Turn notifications** and **Got it**; the chain status agents read | Local (`sequential.chain.test.js`, `course.sample.test.js`) |
| **Publish record**: never marked until a person records the release result | Local (`sequential.chain.test.js`) |
| **Try sample** for a course video | Local (`course.sample.test.js`) |
| **Request head** (title, what is due, one solid button), **five steps** (Opened, Requirements, Plan, Approval, Release) and the **merge graph** (department cards feeding one release node with a counter) | Local (`confluence.test.js`, `pipeline.test.js`) |
| **Why this time**: approval window, each check and the review time with hours and department | Local |
| **Where it is stuck** (department cards and the block under them): who owes what, for how long, who can act, suggested help. A person edits and sends a reminder as an @mention comment (one per department and request every 4 hours). Assistants can read this, not send | Local (`blockers.test.js`) |
| **Open in comments** (Context tab): up to 5 comment sentences that look undecided, for a person to ask about, mark settled or drop | Local (`blockers.test.js`) |
| **Follow-up tasks**, later **What happened after** (under the graph once decided): write-back receipt, sub-task status read as the viewer (done, done late, open, overdue, could not be read), goal then and now, evidence links, and a result a person records (as planned, late, rolled back) | Local (`outcomes.test.js`) |
| **Decided before** (Context tab): up to 5 earlier decisions on this, the parent and linked issues that you may see, with the reason, checks, follow-up and result | Local (`outcomes.test.js`) |
| **Found in comments**: assistant suggestions with the quoted sentence, checked word for word against the comment. A department sees its own above its form on the Now tab; the Context tab holds the counts, AI levels and other departments' suggestions. The department uses or dismisses each one; nothing fills a draft by itself; each department has an off switch and an earned level (L0 to L2, Legal up to L1) | Local (`ai.suggestions.test.js`, `ai.trust.test.js`) |
| **All releases**: counts (Stuck, I owe, In 7 days), one route per release on a date axis, **Needs you**, **Table view** | Local (`upcoming.batch.test.js`, `route.model.test.js`) |
| **Approve automatically if met** and **Also send … timing (auto-approves)** start unticked; a re-opened request asks each department to **Keep as is** or change; **Ask a person** needs a reason and a second press; **Reject request** needs a second press | Local (`review1201.test.js` and panel tests) |
| Shared Rovo skill `concordia-comment-to-condition` used by the four agents | Local (`manifest.test.js`) |
| Issue panel: proposal, plan in plain words, "Record verified" audit-chain badge | Live 4.6.0 to 4.8.0 (`e01`, `e05`) |
| Rovo agents write after Rovo's review card (Security checks, Legal review time) | Live 4.6.0 to 4.8.0 (`e02`, `e03`, `e04`) |
| Legal agent can draft; a person confirms in the panel | Live 4.6.0 to 4.8.0 (`e06`, `e07`, `e08`) |
| MCP client: `who-am-i`, then submitting Engineering's release window | Live 4.6.0 (`mcp_whoami_demo_site_20261108.txt`), 4.7.0 (`m1_mcp_engineering_write_20261109.txt`) |
| Commit write-back: decision comment with @mentions, five assigned sub-tasks | Live 4.7.0 (`e09`, `e10`) |
| Teamwork Graph: goal the issue supports (via its parent) and the person's teams | Live 6.1.0 (`e11`) |
| Teamwork Graph: goal target date drives the plan when the Jira due date has passed | Live 7.2.0 (`e12`) |
| Teamwork Graph: give a team a department (ran; its one member already held it) | Live 7.3.0 (`e13`) |
| Cross-team agent opens a proposal after confirmation; the open panel shows it without a reload | Live 7.4.0 (`e13`) |
| Pre-filled new-request form that also sends your own timing; withdrawing that test request | Live 7.7.0 (`e15`) |
| Relationship map: goal, teams, who is awaited | Live 7.8.0 and 7.9.0 (`e16`, `e16b`) |
| At-a-glance decision card and step strip (earlier design) | Live 7.11.0 (`e17`) |
| Drafts, decision record export (text or CSV), questions between departments, team changes, escalation, stand-ins, release watchers, automatic @mention notices and reminders, hourly sweeper, two Jira workflow validators, live updates between panels, weekly personal data report, several people deciding together | Local |

## Requirements

- A Jira Cloud site. **Installing needs an organization administrator**, because the app asks for Teamwork Graph read permissions.
- A Jira site administrator is automatically a Concordia administrator, who can assign departments or use demo mode.
- **Rovo** agents work only on plans that include Rovo, or on a Forge demo site. The panel flow does not need Rovo.
- **MCP tools** work only after an administrator turns them on in Atlassian Administration, on this app's Tools page.
- No external service or API key. Data is stored in Forge SQL.

### Permissions (all scopes in `manifest.yml`)

| Scope | Used for |
|---|---|
| `read:jira-work` | reading the issue, linked issues, sub-task status and your permissions on the issue |
| `write:jira-work` | comments and @mentions, issue properties, sub-tasks and their assignee (never the issue's status or due date) |
| `read:jira-user` | Jira groups, people search, display names |
| `storage:app` | change markers in Forge key-value storage, so unchanged boards and idle sweeps skip SQL |
| `report:personal-data` | weekly report of stored account ids; closed accounts are erased |
| `read:graph:issue:jira`, `read:graph:goal:atlassian`, `read:graph:goal-update:atlassian`, `read:graph:team:atlassian`, `read:graph:user:atlassian`, `read:graph:issue-comment:jira` | read only, as the person: goals an issue (or its parent) supports with state and target date, your teams and their members, recent issue comments |

## Install and first run

Install with the installation link in the submission, on a Jira Cloud site where you are the organization administrator; you approve the permissions on the consent screen, and the database tables are created on install. To run your own copy instead, see "Build and deploy".

1. An organization administrator opens the installation link, chooses the Jira site and approves the permissions. The database tables are created on install.
2. Open a Jira issue and the **Concordia** panel. If it is not shown, press the Apps icon on the issue toolbar and choose Concordia.
3. Give people roles in one of these ways (they add up):
   - **One person (demo mode):** on an issue with no request, an administrator who holds no role sees **Try sample**. Or use **People & access → Try it alone (demo mode) → Take all roles** (press twice).
   - **Real teams:** in **People & access**, search for a person or paste an account id, choose a role and press **Assign**; or use **Assign from your teams**. At most 50 people per role and 500 assignments.
   - **Jira groups:** `concordia-peer-fa`, `concordia-pm-review`, `concordia-pm-final`, `concordia-director`, `concordia-manager-two`; also `concordia-deciders` (escalations) and `concordia-watchers` (read only).

Only a person in the panel can change membership. Someone with no role and no watcher role sees whom to ask, and cannot answer for a role. In the course setup the collecting window is one day. A sign-off chain stays open until the release work has to start (a request with no date asked for is planned about three days out); **People & access → Response windows** changes new deadlines, and the PM's step target dates do not move them. One course team per site: the roles, the PM deputy and leave apply to every video. The issue's reporter and assignee can follow its requests read-only without a role.

## Quick walkthrough (panel, one person)

1. Press **Try sample**. One video opens with two requirements sent and three sample suggestions (**Peer Instructor**, **PM Cut & Subtitles**, **Director**).
2. For each of the three suggestions, press **Use draft** (a sentence written for the sample), then submit (**Submit checks** / **Submit review**). Once all five roles have sent their requirements, **Who signs off** shows step 1 as the current turn and when it was notified.
3. Press **Got it**, then **Approve plan**. The turn moves to step 2.
4. On the next step, open **Send back**, type a reason and press **Send back**: the earlier signature appears under **Cancelled approvals** and approvals wait. Press **Ready for review** to start again at step 1.
5. Approve each step in turn. The decision is committed, **Follow-up tasks** appear and the publish step reads **Not recorded**. Under **Already published? Record it** you can record an early publish.

The full steps with expected results are in the testing instructions of the submission.

## Rovo agents and MCP

| Rovo agent | Actions | Main jobs |
|---|---|---|
| Concordia Instructor Agent | 20 | suggest and send content checks, say whose turn it is, **draft** a cross-review approval |
| Concordia Release PM Agent | 22 | suggest and send timing and final-cut checks, **draft** a PM approval, preview "what if" |
| Concordia Sign-off Agent | 18 | suggest and send review time, **draft** a release sign-off |
| Concordia Coordination Agent | 24 | open a video's chain, who is waited for, blockers, history, upcoming releases |

The agents are instructed to ask before any write and to treat comment text as data. Neither agents nor MCP clients can mark a turn as received, confirm a course role's approval, send reminders, settle open points, record a release result, use or dismiss a suggestion, escalate, withdraw or change membership.

The MCP server `concordia-mcp-server` offers **31 tools** (15 marked READ-ONLY, 16 WRITES) out of the app's 33 actions; `submit-constraints-action` and `discard-draft-action` are not offered. A client acts as the signed-in person. In the course setup its approvals are drafts; in the general setup it can approve with `sign-off-action` for departments other than Legal, so keep write confirmation on.

1. An administrator turns on this app's tools in Atlassian Administration (the app's **Tools** page, "Expose tools to MCP-compatible apps").
2. Add the server to an MCP client over HTTP with the URL `https://mcp.atlassian.com/forge/<appId>`, where `<appId>` is the UUID after `app/` in `manifest.yml`.
3. Enable the server in the client, sign in, then ask who you are in Concordia.

Tool rules for third-party agents: [`../skills/concordia-mcp/SKILL.md`](../skills/concordia-mcp/SKILL.md). Rovo skill: [`skills/concordia-comment-to-condition/SKILL.md`](skills/concordia-comment-to-condition/SKILL.md).

## Tests, build and deploy

A JavaScript runtime matching the manifest's `nodejs22.x` (version 22.13 or later; the tests use its built-in `node:sqlite` module).

```bash
cd forge-app
npm install
npm test                  # 129 test scripts in sequence; no Jira site or login needed
npm run build:ui          # bundle the panel into static/ui/build/
npm run verify:ui-build
npm run preview           # local panel: made-up course team and sub-task statuses (COURSE_TEAM=0 for the general setup)
```

Four more chaos scripts run separately (`npm run test:chaos:d1_d6`, `d2`, `d3_d5`, `d4`). To run your own copy, in a terminal signed in with `forge login`:

```bash
forge register            # your own app id in manifest.yml
npm run build:ui          # before every deploy
forge deploy -e development
forge install -e development --product jira --site <your-site>.atlassian.net
forge install -e development --upgrade    # after a deploy that adds a permission
```

`manifest.yml` declares `app.rovo`, which is required from 2027-01-05 for apps with `rovo:mcp` or `rovo:skill`. It was added on 2026-12-05 with Forge CLI 16.0.0; `forge lint` in CLI 15.0.0 refuses it, so deploy with CLI 16.0.0 or newer. `test/manifest.test.js` checks that the block is present and that this README says so.

## Project layout

```
manifest.yml     4 rovo:agent, 1 rovo:skill, 1 rovo:mcp (31 tools), 33 actions, jira:issuePanel,
                 2 jira:workflowValidator, sql, 1 trigger, 2 scheduledTrigger
skills/          the Rovo skill
src/index.js     production wiring; src/resolver.js serves the panel; src/app.js dispatches calls
src/core/        service, state machine, sign-off chain, team profiles, admission gate, audit chain, blockers, outcomes
src/adapters/    Forge SQL, access directory, Jira, issue context, sub-task status, Teamwork Graph, arbiter, hot-key storage, issue access
static/ui/src/   panel source
test/            test scripts and helpers
scripts/         UI build and verify, local preview, public export
```

## Limits

- **Live checks are partial.** The course setup was walked on the development site, mostly by one administrator account; only PM deputy cover, with the deputy pressing **Got it**, used two accounts. **Waiting on**, named approvers and receipts, and a chain with five real people have not been run live. On 2026-12-07, on a Forge demo site with a development install, **Try sample** opened a request and the Coordination agent read it in Rovo chat; the other three course agents answered a starter question only. Later runs: the judge path by hand on production up to a recorded release result (2.0.0 on 2026-12-05, 2.4.0 on 2026-12-08, 2.6.0 on 2026-12-09); on 2026-12-08 the other three course agents also worked on an open request on the development site, and a desktop MCP client ran on production after the command-line one of 2026-12-07.
- **Course chain scope.** No student tickets, claim board, subtitle comparison, video generation or publish blocking on any video platform, and no connection to messaging, spreadsheet or ticketing systems. A turn notification is one @mention comment per step and plan. Halfway to a request's deadline the hourly sweeper adds one automatic @mention reminder for the people whose answer is missing, and it is never repeated; a person can send more (one per department and request every 4 hours). If sign-offs are not finished inside the window, a person decides.
- **Teamwork Graph** results depend on the site's data and the viewer's access. Comments read are from the last 30 days (up to 25, first 1,000 characters each). If they cannot be read, there are no suggestions or open points from real comments; the rest of the flow works.
- **Reading comments is rule-checked, not understood.** The quote check shows a sentence is in the comment, not that it states a condition. Open points are picked by fixed wording rules and can miss or over-flag.
- **Reminders and deadlines.** People who belong to a department only through a Jira group can act but are not listed or @mentioned. The halfway-to-a-deadline reminder and the handling of overdue proposals nobody opens run in an hourly job, so short windows can miss the reminder and escalation can be up to an hour late.
- **History informs people.** Earlier results do not change the rules. A result can be recorded once a release is decided; before the planned time it can only be early or taken back. A status that cannot be read is shown as unread. A decided release with no result stays in **All releases** for up to 14 days (with a result, 24 hours).
- **Re-opened requests** are planned again when the new collecting window ends, even if every department has already pressed **Keep as is**.
- **Planning.** Release slots are every 2 hours within 96 hours; the search goes further (at most 60 days) when a department chooses to aim for the deadline or gives a "Not before" date beyond that range. A Jira due date is read as 23:59 UTC. The general setup has no Finance department.
- **Separation of duties.** One person holding several roles can approve for each (in the panel only, for roles that confirm in person); the decision comment records it. The opener cannot give the cross-review of their own video while another Peer Instructor exists (the built-in sample is exempt).
- **Screening and audit.** The filter that refuses secrets and instruction-like text and masks e-mail addresses and phone numbers is pattern-based. Audit-chain changes are checked against anchors in the database and on the Jira issue; someone able to change all three together would not be detected.
- **Preview platform features** (`rovo:mcp`, `rovo:skill`, workflow validators, Teamwork Graph) may change. Validators apply to company-managed projects and block the transition if they cannot check.
- **Concurrency, caps and recalculation locks.** With no approvals yet on file, if step 1 approves at the same instant the deliverable version changes, that approval can land on the new version without being voided. The cap of 5 questions applies to unanswered questions per asking role and the cap of 3 team changes applies to applied changes (answered questions and refused or expired changes have no total cap); evidence links cap at 100 per proposal (concurrent additions can pass it). If storage fails mid-way through changing the deliverable version or moving a release earlier, the request stays locked in recalculation until the hourly job recovers it.

## License

MIT, see `LICENSE`. The MCP skill file `../skills/concordia-mcp/SKILL.md` carries the same licence text so it can be used on its own.
