# Concordia

**AI checks the work. People sign it.**

Concordia is a Forge app for Jira Cloud. A release passes five sign-offs in a fixed order, on the Jira issue. Beside each signer an assistant can take a seat over Atlassian MCP: it checks that the step is ready (version set, evidence attached, no question open) and drafts the approval. Only the person can give it. When the PM is on leave, a named deputy signs the PM's steps, and the hash-chained record says who signed for whom.

| | |
|---|---|
| **Demo video** (earlier release; the master file is 2 min 55 s) | https://youtu.be/nIA_yVluQDg |
| **Install link** (Jira Cloud) | [Install Concordia][install] (requires your own Jira Cloud site and an organization administrator to install) |
| **Category** | Apps for Business Teams · bonus prizes: Best app with Atlassian MCP, Best Agents, Best apps with Teamwork Graph integration |

`154 test scripts` · `34 MCP tools` · `5 Rovo agents` · `Forge SQL` · `SHA-256 record`

**Current batch, 2026-12-18:** the code in this repository and the 154 test scripts that `npm test` runs, meetings included. Every live check on a Jira site ran on an earlier release; each is listed with its date in the [appendix](#appendix-earlier-live-checks-history), and with its version where that was recorded (several entries have none).

**Which version you install:** the link installs production 3.12.0, deployed from commit 97242b3 (its deploy log `forge_deploy_prod_97242b3.log`, and those of the earlier builds 3.11.0 from bf67c32, 3.10.0 from 6ebd98e, 3.9.0 from 5657ecc, 3.8.0 from a7aef2a, 3.7.0 from bbdc1fa, 3.6.0 from 8a79476, 3.5.0 from 1e7c2ed, 3.4.0 from fdc5602, 3.3.0 from d889db5, 3.2.0 from 9911dca, 3.1.0 from 54c309a and 3.0.0 from b7d6b7d, are in the review evidence pack; the 3.4.0 and 3.5.0 logs hold only the last lines of the deploy output): five Rovo agents, 34 tools on its MCP server, meetings, and the code of that commit, including the fixes below. It was deployed without a passing review (so were 3.0.0 to 3.11.0). Build 3.12.0 differs from 3.5.0 only in the panel's font setting, the panel on new work items and the wording of some sentences and of the tool titles and descriptions the MCP server shows (Jira's word work item instead of issue, request instead of proposal and role or assistant instead of seat in what people read, cancelled instead of voided approvals, record fingerprint, sign-off order, UTC spelled out once, "Join as assistant" instead of "Take agent seat" for the tool and in the sentence the panel offers to copy to an assistant); every live check below that names 3.5.0 or an earlier build was run on that build, not on 3.12.0. On 3.10.0 the panel was opened on the production test site: a request was opened on a work item and the Now, Who signs off (with the sentence to copy to an assistant), Status, Progress and meetings (with the open-a-topic form) and More actions screens were read, then the request was withdrawn; no approval, send-back or meeting was submitted on 3.10.0. On production 3.12.0 a new work item showed the panel at once; on it a request was opened, a meeting was opened with four roles invited and the notice went out, a round was started, one role spoke, the meeting was ended with "Next time", two roles' inputs (review time and required checks) were sent, and the request was withdrawn. The five approvals were not given on production, because the test account holds two of the five roles. They were given on the development site 8.8.0 (the same commit 97242b3) on a sample request: the first step was sent back with a reason, the request restarted at step 1 after Ready for review and a file was chosen, and all five approvals were then given in order; the result was not recorded as published. Later on production 3.12.0 the AI chair was used: on a new meeting it proposed a Plan with a done-when sentence (written by the app's AI, as Rovo is not on that site), the convener started round 1, and after the round it wrote a summary with agreed, still-open and questions for the next round; one summary line shows an internal role key (pm_review) instead of the role's name, left unfixed. The panel was read in the dark Jira theme (the account's theme was set to Dark and back to Light), and MCP tools read the meeting and joined the convener's own seat, where the app tells an assistant to say nothing. An assistant speaking in a meeting was tried with two accounts: one person opened the meeting and spoke for their role, the other person sent their own assistant with a handover note, and the assistant spoke once for that role (the panel showed it as the assistant, sent by that person). On 2026-12-19 on production 3.14.0 (the test site) the PM deputy was tried with two accounts: the PM's two inputs (review time and required checks) were sent by the deputy while the PM was noted on leave, and the panel said the deputy was covering the step; the deputy, who had already signed step 1 as Peer Instructor, was refused step 2 (another person has to sign it). The deputy signing steps 2 and 3 was not tried, because with the accounts available the only deputy was also the only first-step signer; removing the deputy and the leave afterwards was tried. The scratch work items were deleted afterwards. A work item created after this build shows the panel at once: Jira hides a Forge panel until someone opens it, so on creation the app writes the same display property Jira writes when a person opens it (tried on a new work item on the production test site and on the development site; earlier builds showed no panel on a new work item until it was opened from the apps button). One sample request (**Try sample**, on a new Jira issue) was walked through the panel on production 3.0.0 (commit b7d6b7d; the later builds change the panel and the wording of messages and of the record, for example the half-translated Chinese-language button is gone, and were opened on a live site, not walked again): conditions in, plan chosen, all five steps signed in order, decision committed, hash-chained record intact (36 entries); the three screenshots and a note are in `prod_3_0_0` of the review evidence pack. On a second, ordinary request (production 3.0.0, and again on 3.1.0) the person who opened it was refused as the first-step signer, and a signature out of turn was refused (through the MCP server, same account; the refusals are not both in the hash-chained record). On 2026-12-19 an ordinary request was walked through the panel by four real accounts on production 3.3.0 (requirements, plan, five approvals in order, committed, record intact; an approval out of turn through the MCP server was refused), and on 3.5.0 an approval with no file chosen was refused and went through once a file was chosen. Tried live on production 3.5.0 (commit 1e7c2ed): send-back (a returned step goes back to step 1 with its reason), opening a meeting (a meeting of one person is refused; with two roles it opens and the notice goes out), the three meeting tools over MCP (reading the meeting, the chair's plan, and speaking before joining, which is refused), and a count of 34 MCP tools on both the production and the development site. On the development site 8.1.0 (the same code as 3.5.0) all five Rovo agents answered on a demo site; the production test site has no Rovo. Not tried on any live site: an assistant speaking in a meeting, dark mode, and the other fixes for the 2.6.0 problems below. The checks in this paragraph ran on 3.5.0, not on 3.12.0. The development site runs 8.8.0, deployed from the same commit 97242b3 (also without a passing review). The demo video was recorded on production 2.6.0, with two accounts playing every role; the current code allows one person several roles only on an administrator's own **Try sample** request. That video and its end card say four Rovo agents and 31 MCP tools, as in 2.6.0; its Rovo scene reads a sample request, and its MCP scene is redrawn from real MCP responses, abridged.

**Known in production 2.6.0, fixed in this code and in production 3.12.0, the fixes not yet tried on a live site** (found in the 2.6.0 code; the first was also replayed locally and the fifth, the temporary deputy, was found by the random attack test, neither with a kept log; not tried on the production site): a request counts as a sample by its title alone (it starts with "Sample:"), and for a sample opened by an administrator the cross-review block is lifted so one person can walk the steps (the code lines are in `production_2_6_0_code_20261218.txt`; that one person can then sign all five steps and the release gate opens was not kept as a log); a short-lived permission cache (two 30-second caches in the 2.6.0 code) lets a person just removed from a group still sign for up to about a minute, and the cache is not kept apart by site (a leak between sites was not reproduced); the validator lets an issue moved to another project through; two people signing the same role at the same moment can both be stored, 6 approvals for 5 roles (found by a review seat, not by the random test below; the guard is in `signoff.js`; present in 2.6.0 and in development 8.0.0); and a temporary PM deputy who is also the fixed deputy can extend their own access beyond the hour they were given.

## No Jira site? Try it on your computer

```bash
cd forge-app && npm ci && npm run preview
```

Open http://localhost:5177. It is the same panel and server code with made-up people and an in-memory store; Jira itself, Rovo and MCP are not connected. It needs Node 22.13 or later (this batch's tests ran on Node 26.13.0; the current code has not run on Node 22 yet). The people here are not the ones in the video: here Alex is the PM's deputy. Switch person under **Preview as**. To see the deputy take over, in three steps:

1. As **Robin**: press **Got it**, then **Approve plan**.
2. As **Pat** (the PM): open **People & access**, enter today (UTC) as first and last day of leave, press **Note leave**.
3. As **Alex** (the deputy): open **Board**. It now says "Your turn as the PM’s deputy". Press **Approve plan**.

## Judge it yourself

**Prerequisites:** your own Jira Cloud site and a **Jira organization administrator** to install the app (the Teamwork Graph read scopes need an organization administrator, as the comment at `forge-app/manifest.yml:1436` says; this was not tried on a second site). Once installed, one person (a Jira site administrator holding no Concordia role yet) can walk the full flow with no Rovo and no MCP needed. Steps 1 to 3 show the core. On a live site each press can take several seconds before the screen updates, so wait for each result (timings from an earlier release are in the appendix). If your site already runs a 2.x release of Concordia, the upgrade to this one adds an AI model module, which Forge treats as a major version: a site administrator has to approve the upgrade, and `forge deploy` on the app's own development site needs `--approve` (see `forge-app/README.md`). Without an assistant draft, the signing button reads **Approve plan** (with a draft, it reads **Confirm approval**).

| Step | Do | You see |
|---|---|---|
| 1 | Open a standard issue, press the Apps icon on its toolbar, choose **Concordia**, then press **Try sample** | a sample video collecting requirements |
| 2 | Three times: press **Use draft**, then submit | **Release moved** and **Why this time**; step 1 is your turn |
| 3 | Press **Got it**, then **Approve plan** | received is separate from signed; only the next role can sign |
| 4 | In the card press **Send back** with a reason, then **Ready for review** | the earlier approval is cancelled and step 1 starts again |
| 5 | Press **Approve plan** five times | all five signed; the publish step reads **Not recorded** |
| 6 | In **Record the result**, open **Already published? Record it**, choose **Published early**, press **Record early publish**, then open the **Record** tab | who was told, who received, who signed and what was sent back |

**Rovo, if the site has it** (a plan that includes Rovo, or a Forge demo site): right after step 1, while the sample is collecting requirements, choose **Concordia Coordination Agent** in Rovo chat and ask "What is blocking the sample request on this work item right now, and who needs to act?"

**An MCP client:** an administrator turns on **Expose tools to MCP-compatible apps**; after step 2, while the request is still open, press **Connect an assistant**, **Copy link** and **Copy message**. The assistant can take a seat, check your step, and speak or chair in a meeting; it cannot approve or set a meeting's direction. The PM deputy needs a second account.

**What it writes, and how to undo it:** on the issue it adds comments, up to three issue properties per request and, after the last approval, follow-up sub-tasks. It never changes the status or due date of an existing issue. To clean up after a trial, delete the test issue with its sub-tasks, then uninstall the app in Atlassian Administration.

**More detail:** [`docs/JUDGE_GUIDE.md`](docs/JUDGE_GUIDE.md) lists what you should see after every press, the two-account deputy path, and ready prompts for Rovo and for an MCP client.

## For judges

| Criterion | Where to look |
|---|---|
| Technological implementation | [How it fits together](#how-it-fits-together) · [Rovo, MCP and Teamwork Graph](#rovo-mcp-and-teamwork-graph) · [app README](forge-app/README.md) · [threat model](docs/THREAT_MODEL.md) |
| Design | [What you see](#what-you-see): one panel, whose turn it is, one solid button |
| Potential impact | [The problem](#the-problem): releases that pass several roles and converge on one person; underneath, a general multi-department rules engine |
| Innovation | [What you see](#what-you-see): assistant seats that verify privately and never approve · [MCP tool rules](skills/concordia-mcp/SKILL.md) |
| Presentation | the demo video above and [Judge it yourself](#judge-it-yourself); [what was checked live](#appendix-earlier-live-checks-history) |

## The problem

Release conditions hide in comment threads, and in my experience one person ends up as the one everybody waits for. Atlassian's own public tracker has the same moment for approvals: "Delegation of approval rights" ([JSDCLOUD-7867](https://jira.atlassian.com/browse/JSDCLOUD-7867), for Jira Service Management) has 255 votes and was still unresolved when read for this batch. Concordia turns each role's condition into one release time chosen by fixed rules, shows whose turn it is and who will be away, then runs sequential human sign-off on the same Jira issue.

Concordia is a Forge app for Jira Cloud, in a panel on the Jira issue. It is set up for a course video team of five signing roles in order, with a team status view that also lists the content instructor and the outside video editor:

1. **Cross-review** by the other instructor
2. **PM draft review**
3. **Final cut & subtitles** by the PM
4. **Release sign-off** by the director
5. **Double review** by a second manager

then a **Publish record** that a person fills in after publishing. Concordia does not publish.

**Underneath: a general multi-department rules engine.** Each request names the departments that must answer, fixed rules (not a model) find a release time that meets every hard requirement or name the clash, and the sign-offs go into a hash-chained record. The course video team is the installed list; seven product-release departments also ship (`CONCORDIA_PROFILE=general`, set at deploy time). That setup is narrower: no "Who signs off" card or automatic deputy, and only Legal is person-only unless an approver is named.

## What you see

- **Comments → one release time**: an assistant suggests a role's condition with the exact comment sentence, which the server checks word for word. Fixed rules pick one release time that meets every hard requirement, show **Release moved** and **Why this time**, and can preview another review length or urgency without saving.
- **Status** and **Progress & meetings** tabs (both under **More**): **Status** shows each role's announced leave, who covers it and where this request stands. **Progress** shows the number each person entered, as entered, and reserve work held ready; it is never turned into a verdict. Ahead, on track or behind comes from one place only: the PM's step target dates against who has signed. Nothing is estimated.
- **Who signs off** card: every step with its status, signer and time, and an assistant seat under each person. When a step's turn comes, its people listed in Concordia are mentioned on the issue (people who belong to a role only through a Jira group can act, but are not listed or @mentioned); the action card under the relay shows when they were notified and who pressed **Got it** (received ≠ signed), with the version, attached evidence links, any open parallel questions, and the one **Approve plan** / **Confirm approval** button. An outside assistant can take a seat under that role's step, shown by name: it gathers progress, verifies fixed-rule prerequisites (the file to review, check evidence, open questions) and marks the seat **Verified · ready** when complete, while only the person confirms. The **file to review** is chosen before the first approval of a course request: an approval with no file chosen is refused (an assistant's draft, a send-back and the administrator's own **Try sample** request are not approvals of a file, so they are exempt). It is shown on the approval card; each approval records the file it was given for, and a changed label or link voids earlier signatures and restarts step 1 and the PM can set **step target dates** and preview, then confirm, moving a release earlier.
- **In order**: a sign-off out of turn is refused, the account that opened the request never gives its cross-review, and one person signs the steps of one role only (the PM's two steps count as one role), whatever groups or cover they hold. Only a sample created via **Try sample** is exempt, and a sample never counts for the release gate. A one-instructor team has the PM open the request. A send-back needs a reason, keeps the earlier signatures as voided, and holds approvals until a new version is added or someone allowed presses **Ready for review**; then step 1 starts again. A request can be sent back three times; the fourth hands it to a person, who decides whether to re-open it.
- **People sign, assistants prepare**: for all five roles an assistant's approval is only a draft until that person confirms it in the panel.
- **Automatic PM cover**: only the PM has a deputy. An administrator names the deputy once; during the PM's announced leave (UTC dates) both PM steps go to the deputy by themselves (notification, reminders, signing, marked **Stand-in**; the publish task and closing a stuck request too) and go back when the leave ends. Other roles have no automatic deputy: the table flags leave that falls before the release. Separately, an administrator can name a stand-in for one person for up to two weeks (**While you are away**); an approval given with that person's role counts as that person's. Where a role has a named approver, the approval carries a receipt hash.
- **Publish record**: after the fifth approval the PM has one task; the result is recorded by a person, also as **Published early**.
- **All releases** with **Waiting on** and recently released videos; on the Board, **Open points**, **Send reminder** and **Decided before**; Jira write-back (comment, properties, sub-tasks), Teamwork Graph goals and teams, and a SHA-256 hash-chained record kept in the app's own storage (a local anchor checks it while a request is open; when a decision ends, its newest entry is also put on the Jira issue as an anchor).
- **Meetings on a request** (local tests; not shown in the video): the PM meets the two instructors, one on the course and one on the product and its progress; or two managers call the PM in. The person who opens the meeting, the convener, needs a role on the request and holds one seat, in person; their other roles on the request stay out of that meeting. The convener writes the topic and ticks the seats, up to six (the request's five roles and the content instructor); the people of the ticked seats get a Jira notification, which Jira sends by email. The PM may add a summary of the meeting (500 characters) and a claim label for each seat (80 characters): an assistant takes a seat by its label. No meeting starts by itself: the convener chooses the kind (a plan, which works towards one direction and counts each seat's last word as information only, or a debate: for, against or pass), or lets the AI chair propose it, then starts round 1 with the minutes each speaker has (1 to 3) and the length of the whole meeting (15 to 20 minutes). Seats speak in turn, the convener's own seat first; the server keeps the time, the panel shows whose turn it is and the time left and warns 2 minutes before the end, and once the time is over nobody speaks. The convener may skip the speaker whose turn it is, extend the meeting once by 5 minutes before it ends, or end it early. Three rounds (take a stand, question and prove, settle); one person gives one statement a round, whatever seats they hold, 500 characters with its fix. Someone who cannot come presses one of two buttons, and nothing is sent otherwise: A, their own handover in four parts (where the work stands, where it is going, what they can and cannot do, what they want said), spoken by their own assistant or, if they tick it, by the app's AI; or B, the built-in delegate, which speaks from the PM's summary and the seat's label. Either is marked as AI, only its sender changes or withdraws it, and the person speaking in their turn makes it give way. The chair is AI and holds no seat, view or vote: it reads only this meeting and the handovers sent to it, keeps to the topic, marks a statement that tries to steer the other assistants (the mark stays in the minutes; an assistant speaks only on its person's handover, so what it says counts as that person's word and is never set aside), and after each round writes a board that names every statement by number and drafts the outcome and steps. Rovo has the chair first; if no board has come 2 minutes after the chair's turn began, the app's own AI (Forge LLM) writes it. What people typed reaches that model as data, never as its instructions. The app's AI spends at most an estimated US$2 a day per site (UTC): each call is charged at its worst case before it is made and settled afterwards, and a call that would pass the cap is not made; the developer variable `CONCORDIA_AI_CHAIR=off` turns it off. A direction needs at least one person's own word, and only the convener sets it; the convener or the PM may leave the topic for next time or cancel the meeting, and a site administrator may do so only once the meeting's time is over. The outcome then goes out as Jira comments: each role gets the outcome, what is still open and its own steps; each assistant reads only its own role's steps, and the PM's assistant reads them all. Minutes are put together by fixed rules with a checksum, and can be copied or downloaded as a Markdown file.

The panel calls a proposal a **request**, conditions **requirements** and sign-off **approval**. A general setup with seven departments (Product, Engineering, QA, Security, Legal, Marketing, Support & Ops) is available at deployment time via the developer Forge variable `CONCORDIA_PROFILE=general` (installers cannot switch profiles in the panel).

## How it fits together

![Architecture: every way in reaches one service layer](docs/images/architecture.png)

![The five sign-offs, in order](docs/images/five_step_flow.png)

![Who signs off: every step, its signer, and an assistant seat under each person](docs/images/seat_map.png)

### Architecture

Every way in reaches one service layer, so the same rules apply to a person in the panel, a Rovo agent and an outside assistant. Everything runs on Atlassian Forge; the manifest declares no external network permission.

```mermaid
flowchart TB
  P["Jira issue panel<br/>people approve here"] --> S
  R["5 Rovo agents, 1 skill<br/>verify, draft, chair"] --> S
  M["Atlassian MCP, 34 tools<br/>your own assistant"] --> S
  V["2 workflow validators"] --> S
  T["Scheduled triggers"] --> S
  S["One service layer<br/>identity · admission gate · sign-off chain<br/>release time by fixed rules · assistant seats · record"]
  S --> SQL[("Forge SQL<br/>SHA-256 hash chain")]
  S --> KV["Key-value storage"]
  S --> RT["Realtime"]
  S --> J["Jira: mention comments,<br/>properties, sub-tasks"]
  S --> TG["Teamwork Graph<br/>read only"]
  S --> LLM["Forge LLM<br/>AI meeting chair"]
```

### Five sign-offs

```mermaid
flowchart TB
  N["Each role states what it needs"] --> W["One release time, from fixed rules"]
  W --> A["1 Cross-review"] --> B["2 PM draft review"] --> C["3 Final cut and subtitles"] --> D["4 Release sign-off"] --> E["5 Double review"] --> PUB["Publish record<br/>a person publishes, then records it"]
  A & B & C & D & E -. "send back with a reason" .-> X["Earlier approvals voided<br/>release re-planned"]
  X -. "new version or Ready for review" .-> A
  DEP["PM on announced leave:<br/>the deputy signs as Stand-in"] -.-> B
  DEP -.-> C
```

### Who signs off

Each step pairs the person who approves with an assistant seat. The assistant checks evidence and drafts; only the person approves.

```mermaid
flowchart TB
  subgraph S1["1 Cross-review"]
    direction LR
    H1["Peer instructor<br/>approves"] --- G1["Assistant seat<br/>cannot approve"]
  end
  subgraph S2["2 PM draft review"]
    direction LR
    H2["PM<br/>approves"] --- G2["Assistant seat<br/>cannot approve"]
  end
  subgraph S3["3 Final cut and subtitles"]
    direction LR
    H3["PM<br/>approves"] --- G3["Assistant seat<br/>cannot approve"]
  end
  subgraph S4["4 Release sign-off"]
    direction LR
    H4["Director<br/>approves"] --- G4["Assistant seat<br/>cannot approve"]
  end
  subgraph S5["5 Double review"]
    direction LR
    H5["Second manager<br/>approves"] --- G5["Assistant seat<br/>cannot approve"]
  end
  S1 --> S2 --> S3 --> S4 --> S5
  DEP["PM deputy seat<br/>during the PM's leave"] -.-> S2
  DEP -.-> S3
```

A seat shows Checking, Draft ready, Verified · ready or Done, and a send-back returns it to Checking. There is one assistant seat per role per request. On a signing step only someone who holds that role, or the active PM deputy, can take it. The content instructor, who signs nothing, may also have a seat, set up by an instructor or an admin; the outside video editor has none.

## Rovo, MCP and Teamwork Graph

Five Rovo agents (instructor, release PM, sign-off and coordination, which share one Rovo skill, and the meeting chair, which reads only its own meeting), and an Atlassian MCP server (`rovo:mcp`) with 34 tools. The panel flow works without Rovo.

Teamwork Graph is read only, as the signed-in person, through six read scopes. It gives the goals an issue supports (when the Jira due date has passed, the goal's target date drives the plan), the teams a person is in (an admin can give a whole team a department), and recent issue comments (the Instructor agent quotes the sentence that sets a condition; a person in that role decides). If the graph cannot be read, the sign-off chain works without it. It has returned data only on development sites with earlier releases (6.1.0, 7.2.0, 7.3.0, listed in the app README appendix), not on this code; on the production site (2.0.0 and 2.6.0) the read ran too and found no goal, team or comment to read (server logs `earlier_runs/logs_prod_walk_1205.txt` and `earlier_runs/logs_prod_kan12.log` in the evidence pack); the screens and notes of those runs are kept in the review evidence pack, not in this repository (`earlier_runs/docs_evidence/`: a screen of 6.1.0, a note on 7.2.0 with its read time, and 7.3.0); on the real site the recent-comments read returned 0 comments, so that part is covered by `teamwork.graph.test.js` only.

## What it does not do

No student tickets, claim board, subtitle comparison, video generation or publish blocking on any video platform, and no connection to messaging, spreadsheet or ticketing systems. Notifications are @mention comments on the Jira issue.

In short: labels that people or agents type are shown as written and not checked; Concordia does not open evidence links; one course team per site; the whole chain must be approved before the release work has to start.

A meeting approves no step and changes no requirement, plan or version; at most 3 meetings are open on a request at once and 10 are held per request (cancelled ones not counted). **Download minutes** has not been tried inside the Jira panel on a live site; **Copy minutes** gives the same record in shorter form.

Four problems found in the review of the previous batch (dated in the appendix) are fixed in this repository, and `forge-app/test/review1217.recheck.test.js` checks each one (each failed on the code before the fix): a request opened by an assistant and never viewed in the panel now still blocks its issue after the issue moves; approving on an out-of-date screen says it was not done instead of naming someone else's approval; a dropped connection says so and offers Retry; and a deputy covering the PM is no longer shown the leave form. Production 2.6.0 was not checked for them.

<details>
<summary>All known limits</summary>

An assistant's seat label and a file label are text a person or agent types; they are shown as written and are not checked (a label can say anything, so read it with the name next to it). Of two agents taking the same seat at the same moment, one is refused; one agent can seat itself on any number of roles it holds. The seat of a role other than the PM stays if its person later loses the role (only PM seats are cleared when cover starts or ends). The seat button is named "Vacate", so it is not mistaken for the leave a person notes in advance. A new step target date has to be today (UTC) or later. A date that passed before its step was approved stays the one that step is measured against, even if the PM moves or clears it; a PM can still move a date before it passes. An approval, a send-back, a withdrawal and a decision on an escalated request are written to the record first, and are refused if that entry cannot be written. For other actions the action still goes through: the failure is logged and the record is marked incomplete, which the record check shows and which keeps the release gate closed; an entry that was written but whose pointer was not is checked against the record itself and does not keep it closed (if the database, the key-value store and Jira all fail together, only the log has it). Admin and role-grant changes go to a global chain not surfaced in the panel. In the course setup, a request always opens with all five roles, roles cannot be added or removed afterwards, decision-maker overrides to approve over the chain are disabled (escalations can only re-open or reject), and the committed workflow validator checks that all five role approvals are on file. The cross-review guard checks the account that opened the request, so if another role such as the PM opens a request on an instructor's behalf, that instructor can still sign step 1. If a stand-in with no role of their own opens a request with a role an instructor handed over, that instructor cannot. The list of voided sign-offs on the chain card is kept in settings, not in the hash-chained record. Choosing the file to review for the first time after prior approvals exist, or changing it later, voids earlier approvals and restarts step 1 (concurrent signing during a version update is refused or voided inside the version lock); if storage fails mid-way through changing the file to review or moving a release earlier, the request stays locked in recalculation until the hourly job recovers it. Reading an overdue request through most read-tagged MCP tools settles it at once, as the hourly job would; `get-context-action` also stores the comment references it issues. The whole chain must be approved before the release work has to start (a request with no date asked for is planned 72 hours out). One course team per site: the roles, the PM deputy and leave apply to every video.

</details>

## Try to break the sign-off rules

```bash
cd forge-app && npm ci && npm run fuzz:course
```

About 40 seconds on a laptop (36.38 s in `logs/fuzz_course_patches_20261218.log` of the review evidence pack), no Jira site needed. It plays 500 random histories of the five-step chain (sign out of turn, sign two roles, sign while on leave, send back, change the version) and 50 runs of up to 24 rounds of 60 calls at once on a local SQL stand-in. After each one a separate checker, which does not use the app's own permission code, looks for a broken rule. Last run, 2026-12-18: 2,528 approvals stored, 12,312 refused and 1,004 send-backs in the random histories; no rule broken there or in the bursts (this test did not find the same-role race listed under known issues above; a review seat did). Limits: one process on one machine, not Forge SQL and not several servers.

What one absence costs, on the same back end in memory (`cd forge-app && npm run away`, under a second): five sign-offs by four people (the PM signs two of them), each pressed two hours after its turn starts, finish in 10 hours. With the PM away for two days and no deputy it takes 54 hours; with three days away the request runs out of time at 73 hours with 2 of 5 signed. With a PM deputy named it stays 10 hours. The two-hour pace and the days away are the script's assumptions, not measurements of a team; `test/fuzz.course.test.js` asserts these four numbers in `npm test`.

## Read next

- App, permissions, install, walkthrough and limits: [`forge-app/README.md`](forge-app/README.md)
- Tool rules for third-party agents (MCP): [`skills/concordia-mcp/SKILL.md`](skills/concordia-mcp/SKILL.md)
- Threat model (its numbers, limits and names are checked against the code by `forge-app/test/docs.controls.test.js`): [`docs/THREAT_MODEL.md`](docs/THREAT_MODEL.md)

Built for Atlassian Codegeist 2026 (Apps for Business Teams). Licence: MIT, see [`LICENSE`](LICENSE).

[install]: https://developer.atlassian.com/console/install/e096a4fb-1eb4-4b6e-9e91-6c3cf02d00c6?signature=AYABeLhdiaHFe1SopEKAgv3i8%2FgAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBV6a97bNiXSaFeiWJoJmutwAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDMTGSTKtiPNaBWcNbAIBEIA7AJMdfZ2YOg%2B1rFssZ8vL8hUPvsfdhehys%2FAdororoRdWCS1fJxhCGEhaYjyMk4%2BMqAWfKW4j0M6HE%2F4AB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgGEcsTp2FFRahq4KcjfHw44AAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMkf5FMJ7BTaxmoTJUAgEQgDvFWIakrJxev2HVpLy2ZYDn%2BkbD4DShhY0saphfKXwWYhrIYoHEK4MJe5qPev0n4MxAqm%2FoHFdwA%2BY9SQAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAUTMTPVAMVSfDyAyhM7CoPsAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAxwnw3v0I%2FkFO56BJ8CARCAOxM7c4BKjjTiz%2Fp1OL2z0Xy70Mvl5pNPiS78yzH69WnqK7639%2B7covsC56HyyK7MxcHBD%2B%2F27i677r7%2FAgAAAAAMAAAQAAAAAAAAAAAAAAAAAO3bicp8hvVzNtvc8GnVfTv%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADJX8Ekap62P%2FQxqXgPbmTYO3GslHtCJ2LWqEWCNI6RFATh5QOKU4hS1DEWqb8vw%2BJ7o%2FC7GT4vN6Sol6aTjbWv9%2BvA%3D&product=jira

## Appendix: earlier live checks (history)

The current batch is 2026-12-18 (the code and test scripts in this repository). Everything in this appendix ran on earlier releases. It shows the sign-off chain, the assistant seats over MCP and the Rovo agents working on a live site at the time; it does not cover what changed since (the one-role-per-person rule, the stricter release gate and text checks, meetings), which the current test scripts cover until the new release is installed.

- 2026-12-17, review of the previous batch: the four panel and validator problems found there are fixed on this code (see the limits above).
- 2026-12-07: first written into this README: in the release recorded for the demo video, all 67 record entries match their checksums (the raw check was not kept; it cannot be re-checked now).
- 2026-12-07, production, a panel screenshot from before the one-role-per-person rule (one person holds every step but the director's):

  ![Concordia Jira issue panel on 2026-12-07: whose turn it is and when it ships](docs/images/panel_your_turn.png)

Status as of 2026-12-09:

Production version 2.6.0 (since 2.3.0: fewer repeated reads on each press, the what-if preview honours release dates, **Try sample** shows which step it is on, stricter sign-off rules, and the course team always signs in order) is installed on a fresh test site. The code in this repository is newer than 2.6.0 (the one-role-per-person rule in the course setup, a stricter release gate and stricter free-text checks); the live checks below name the version they ran on where that was recorded, and the newer code is covered by the automated tests until it is installed.

<details>
<summary>Every live check, with its date, and its version where that was recorded</summary>

No raw log or recording of these checks is part of this repository, so they cannot be re-checked from it alone. The earlier notes, measurement tables and a few server logs are kept in a review evidence pack that is not part of this repository (`earlier_runs/`: `mcp_runs_20261209/C_RESULTS.md`, `rovo_runs_20261209/RESULTS.md` and the server logs named below); one screen recording stays on the author's computer. Each entry below says which of its figures match those files; the others stay unverified.

- 2026-12-19, production 3.5.0, an ordinary request on a test site with four accounts (the PM through the MCP server): a person holding Peer Instructor pressed **Approve plan** with **No file chosen yet** and was refused with "Not approved yet: choose the file to review first"; after the PM chose a file label in the panel the same person's approval went through and the chain moved to step 2. Not recorded in a kept log.
- 2026-12-19, production 3.3.0, an ordinary request on a test site, walked by four real accounts in turn (Peer Instructor, Director, Second Manager through the panel; the PM through the panel and the MCP server): requirements from all five roles, plan chosen, five approvals in order, decision committed, record chain valid (25 entries), two follow-up sub-tasks. A PM approval out of turn through the MCP server was refused ("out of turn"). That build let the Peer Instructor approve with no file chosen and the steps pass with no check evidence; the first is refused from 3.5.0, the second still is not. The assistant connection listed 31 of the 34 tools. No kept log.
- 2026-12-09, production 2.6.0, one account holding every role (allowed in 2.6.0; the current code allows it only on an administrator's own **Try sample** request): a five-role request with requirements and a deliverable version, two approvals, a send-back at step 3 (refused until a reason was typed) that cancelled the earlier approvals, **Ready for review**, five approvals and an early publish record. A person pressed every approval and the send-back; the record chain verified (51 entries). A short server log of that day (`earlier_runs/logs_prod_kan12.log` in the evidence pack) has no error in it, but it holds only a few reads and not the approvals or the send-back; the 51-entry chain count has no raw file and stays unverified.
- 2026-12-08, production 2.4.0, timings: **Try sample** about 40 seconds and a later press about 5 to 17 seconds before the screen updated; the judge path was written as about 8 minutes (steps 1 to 3 about 4) and the judge guide as 10 to 15 minutes. No raw timing log is in this repository; the measurement table `mcp_runs_20261209/C_RESULTS.md` in the evidence pack (from a screen recording that stays on the author's computer) gives **Try sample** about 40 seconds and the planning press about 17 seconds. The other figures here (5 to 17 seconds, about 8 minutes, 10 to 15 minutes) are not in that table and stay estimates.
- 2026-12-08, production 2.4.0, the judge walkthrough by hand with one account holding every role (sample request, five sign-offs, a send-back, publish record): no step failed. From pressing approve to the next step on screen took 10 to 15 seconds (seven approvals, 9.9 to 14.5 seconds, median 11.4, in `mcp_runs_20261209/C_RESULTS.md` in the evidence pack, measured from a screen recording that is not in this repository).
- 2026-12-08, production 2.4.0, a second MCP client, a desktop app: it took a seat, was refused with the missing items returned only to it, attached a test evidence link and got **Verified · ready** once the person had set the deliverable version. The person confirmed the draft in the panel, which moved the chain to step 2.
- 2026-12-08, development site, Rovo, with a request open: the Instructor agent suggested a requirement with the quoted comment and a person adopted it; the Release PM agent listed what was waiting on whom; its first try at a release one day later did not work (a code error ignored the date condition, present since 2.3.0), and after the fix in development 7.41.0 a second try gave 25 hours later and saved nothing (`rovo_runs_20261209/RESULTS.md` in the evidence pack); the Sign-off agent was refused while no deliverable version was set, then drafted an approval that stayed a draft.
- 2026-12-07, production 2.3.0, first-time MCP connection: a command-line client added the endpoint as a new server, signed in with the person's Atlassian account (no key to type), read who the caller is and the request, and took a seat.
- 2026-12-07, production 2.3.0, the assistant path with one account: it opened a four-role request (possible in 2.3.0; a course request now always has all five roles) and sent the requirements, took a seat, was refused with the missing items returned only to it, attached evidence and got **Verified · ready** once the person had set the deliverable version. The person confirmed the draft in the panel, which moved the chain to step 2. The endpoint the panel's **Copy link** shows is the one the client uses.
- 2026-12-07, Forge demo site, Rovo: the Coordination agent read a sample request through Get progress map and Get blockers and named the three roles still owing their requirements (development install, version not re-checked). All four course agents were opened in Rovo chat there and each answered one starter question; at that point the account held no role and no request existed, so each reported that it could see nothing for that account.
- 2026-12-06, development site: the assistant verification (missing items returned privately, then **Verified · ready**, then a person confirms).
- 2026-12-05, production 2.0.0, the judge walkthrough by hand with one account holding every role (sample request, five sign-offs, a send-back, PM leave, early publish record, Record and All releases): no step failed (no raw log is in this repository; a written walk note exists outside it). Version 2.1.0 fixed six findings from that walk.
- 2026-12-03, development 7.28.0, two accounts: PM deputy cover and **Got it**, and an assistant seat with a drafted approval.

</details>

Not run live yet: a chain with five real people, and the two Jira workflow validators.

Details and limits: [`forge-app/README.md`](forge-app/README.md).
