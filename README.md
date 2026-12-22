# Concordia

**AI assistants check the evidence, draft the approval and attend the meeting. People sign. When the PM is on leave, a named deputy keeps the release moving.**

Concordia is a Forge app for Jira Cloud for any release that needs several people to sign in order. Every signing role can bring its own assistant over Atlassian MCP, and five Rovo agents work on the same back end. It ships ready for a five-step course video release, with a general seven-department profile for other teams.

| | |
|---|---|
| **Demo video** | [Watch the 4:29 demo on YouTube](https://youtu.be/gkg-J8U4PDM): five signatures with the PM on leave, and an assistant that attends the meeting over MCP |
| **Install link** (Jira Cloud) | [Install Concordia][install] (needs a Jira Cloud site and an organization administrator) |
| **Category** | Apps for Business Teams · **Bonus prize:** Best app with Atlassian MCP |
| **Try locally (30 seconds)** | Clone this repository, then `cd forge-app && npm ci && npm run preview` (Node 22.13+) |

![The PM is on leave and all five still signed: KAN-44 on production Jira Cloud, joe covers Pat on steps 2 and 3](docs/images/all_five_signed.png)

## Why Concordia Stands Out

- **The release keeps moving when the PM is away.** All five signatures landed live on production Jira Cloud while the PM was on leave—the named deputy covered both PM steps with full attribution. Under our reproducible three-day absence simulation (`npm run away`, 2h response per role), a chain without a deputy uses up the app's 72-hour window and is escalated at **73 hours (2 of 5 signed)**, still unfinished; with a deputy, all five sign in **10 hours**.
- **Every signing role can bring its own AI assistant, over Atlassian MCP.** One `rovo:mcp` server, **34 tools**, no API keys, open-source MIT [`SKILL.md`](skills/concordia-mcp/SKILL.md). The assistant takes a visible seat beside its role, checks the file, the evidence links and open questions, tells only its person what is missing, questions other roles, and drafts the approval. In strict mode it drafts nothing until every required check has an evidence link—leaving substantive judgment and final sign-off strictly to the human. In the live production run, strict mode blocked drafting until missing subtitle proofread evidence was attached, then drafted for human confirmation.
- **Assistants attend the meeting for people who can't.** Write a four-part handover and your own assistant speaks for your role over MCP, in timed turns, labeled *Their assistant*. Come in person and your own word replaces it. An AI chair with **zero vote** writes the board of what is agreed and still open, and the human convener sets the direction. All of this has run live on production Jira Cloud.
- **Five Rovo agents on the same back end.** Instructor, Release PM, Sign-off, Coordination and the meeting Chair work under the same rules as the panel. They are on screen at [3:40–3:46 in the demo video](https://youtu.be/gkg-J8U4PDM?t=220), on a Rovo-enabled development site. Teamwork Graph adds a linked goal's target date, Atlassian teams for roles, and issue comments for suggestions.
- **The guardrails are code, not prompts.** No external network permission (**Runs on Atlassian** eligible), a SHA-256 hash-chained record, **154 test scripts**, and **103,013 mixed valid and hostile calls with 0 rules broken**: [run them yourself](#try-to-break-the-sign-off-rules).

## The problem

I ran this process as curriculum director: nearly 1,000 students, about four lessons a week, one PM on three projects. When the PM was away, everything stopped. I had already automated lesson production with AI; the sign-offs and the meetings were still slow. I have also run a separate AI agent roundtable, with a locked topic and a chair that has no vote ([watch a session, 2:51](https://youtu.be/ehrL6cAfuW0): one AI, Meta's Muse, plays every AI seat, the chair rotates from meeting to meeting, a seat [corrects me](https://youtu.be/ehrL6cAfuW0?t=87) when I get a fact wrong, and I control the meeting from a fixed seat). Concordia brings both lessons into Jira.

Picture **Pat**, a release PM leaving for two or three days while a release waits for their sign-off. **When one signer is away, the whole line waits.** Concordia keeps it moving: a named deputy signs, assistants check the work before anyone signs, and an absent person's assistant speaks for them in the meeting.

Atlassian's public tracker has carried *"Delegation of approval rights"* ([JSDCLOUD-7867](https://jira.atlassian.com/browse/JSDCLOUD-7867)) since December 2018 (255 votes, still open). That request is for Jira Service Management approvals. Concordia brings the same need to ordinary Jira work items and adds a fixed order across roles, one person per role, a clean restart after a send-back, and meetings with assistants for absent people. Beyond the multi-step approvals and delegates that Marketplace apps offer, every signer gets a seat for their own MCP assistant and an AI-chaired meeting, all on the same Jira issue.

On Concordia's own deterministic engine (`cd forge-app && npm run away`, assuming each signer responds 2 hours after their turn):

| PM away | No deputy | Named deputy |
|---|---|---|
| 2 days | 54 hours | **10 hours** |
| 3 days | **Out of time at 73 hours (2 of 5 signed)** | **10 hours** |

The simulation has one person per role. With no date asked for, approvals stay open for 72 hours, so a three-day absence uses up the window.

All of it lives in one Jira issue panel: **Atlassian MCP assistants** that verify, draft and attend, **AI-chaired meetings**, **automatic PM leave cover**, **sequential 5-step review** and **clean send-back & reset**. People hold the final signature.

## Where teams are going: the evidence

I built Concordia because I believe this is where teams are going: AI goes to the meeting, so people don't have to. They step in to decide and to sign.

| What is happening | Source | In Concordia |
|---|---|---|
| **AI agents are joining meetings.** Cisco's president says agents can now be invited to meetings, and that responsibility stays with the human. | [Fortune](https://fortune.com/2026/12/11/cisco-president-jeetu-patel-sending-his-ai-agent-to-meetings-only-a-matter-of-time-before-clones-are-running-productivity/), [UC Today](https://uctoday.com/ciscos-patel-a-matter-of-time-before-ai-agents-run-meetings) (Dec 2026) | An absent person's assistant speaks from their handover, and the AI chair has no vote ([watch at 2:43](https://youtu.be/gkg-J8U4PDM?t=163)) |
| **Atlassian is already there with recording.** Loom's AI Notetaker joins scheduled meetings and records them; the 2024 announcement said the assistant joins even when you are not present. | [Atlassian training](https://community.atlassian.com/learning/lesson/record-and-summarize-meetings-with-loom-ai-notetaker), [Atlassian announcement](https://www.atlassian.com/blog/company-news/atlassian-welcomes-rewatch), [TechCrunch](https://techcrunch.com/2024/08/29/atlassian-acquires-rewatch-as-it-gets-into-ai-meeting-bots/) (Aug 2024) | The assistant also speaks for its role, in timed turns, labeled as AI ([watch at 2:43](https://youtu.be/gkg-J8U4PDM?t=163)) |
| **Teams are getting smaller and flatter.** Mark Zuckerberg rebuilt Meta's AI lab as a small team that can hold the whole project in mind. Amazon set out to raise its ratio of individual contributors to managers by at least 15%. | [The Next Web](https://thenextweb.com/news/zuckerberg-muse-sources-interview-labs-holding-back-ai-models), [interview from 44:31](https://www.youtube.com/watch?v=Lx8lrn-cytc&t=2671s) (Sep 2026), [Amazon](https://www.aboutamazon.com/news/company-news/ceo-andy-jassy-latest-update-on-amazon-return-to-office-manager-team-ratio) (Sep 2024) | One PM can go on leave and a named deputy keeps the release moving ([watch at 0:53](https://youtu.be/gkg-J8U4PDM?t=53)) |
| **AI acts, a person approves.** In the same interview, Zuckerberg says Meta's Muse agent needs the user's approval for logins, payments and sensitive data, unless the user allows that kind of action in advance. | [Interview summary](https://finance.biggo.com/podcast/ed55b4afca806aba), [interview from 30:31](https://www.youtube.com/watch?v=Lx8lrn-cytc&t=1831s) (Sep 2026) | Assistants draft; only a person in the panel can confirm an approval ([watch at 1:11](https://youtu.be/gkg-J8U4PDM?t=71)) |
| **Meetings are where work gets stuck.** In a survey of 5,000 knowledge workers, meetings were ineffective 72% of the time. | [Atlassian](https://www.atlassian.com/blog/workplace-woes-meetings) | The chair's board lists what is agreed and still open, and tasks go back to Jira ([watch at 2:33](https://youtu.be/gkg-J8U4PDM?t=153)) |

Sources opened on 23 December 2026. They describe other companies' own products and teams; none of them mentions or endorses Concordia.

## No Jira site? Try it in 30 seconds

```bash
cd forge-app && npm ci && npm run preview
```

Open http://localhost:5177/?as=fa_peer (Node 22.13+); you start as Robin. Runs the exact same panel and server engine locally with a built-in sample team (Alex as PM deputy) and zero Jira setup required—ideal for testing the sign-off chain, leave handover, and local MCP responses in 30 seconds (Rovo and the app's AI are not connected in this preview). Switch personas under **Preview as** to see the deputy take over in a few short steps:

1. As **Robin**: press **Got it**. Press **Choose the file to review**, type `script-v1`, press **Save file**, then press **Approve plan**.
2. As **Pat** (PM): open **People & access**, enter today (UTC) for leave dates, press **Note leave**.
3. As **Alex** (PM deputy): open **Board**. It shows *"Your turn as the PM's deputy"*. Press **Approve plan**.

Judging the MCP part? Restart the preview (Ctrl+C, then `npm run preview`) and the assistant's own tools answer here too: [no evidence, no draft, and a refused order](docs/JUDGE_GUIDE.md#0-without-a-jira-site), in one paste.

## Judge it yourself (Jira Cloud)

**Prerequisites:** a Jira Cloud site and an **organization administrator** to approve the Teamwork Graph read scopes on install. Initial Forge SQL table provisioning takes ~1 minute after install; reload once setup completes. The Concordia panel then appears automatically on every new work item (`concordia-panel-on-create`). One site administrator can walk the full flow with **Try sample**—no Rovo or MCP setup required.

| Step | Do | You see |
|---|---|---|
| 1 | Open a standard work item (panel appears automatically; or press Apps → **Concordia**), then press **Try sample** | a sample video collecting requirements |
| 2 | Three times: press **Use draft**, then submit | **Release moved** and Step 1 active; **Why this time** is under **More** |
| 3 | Press **Got it**, then **Approve plan** | received is separate from signed; only the next role can sign |
| 4 | Press **Send back** with a reason, then **Ready for review** | earlier approval cancelled; Step 1 starts clean |
| 5 | Press **Approve plan** five times | all five signed; publish step reads **Not recorded** |
| 6 | Open **Already published? Record it**, choose **Published early**, press **Record early publish**, then open **Record** | complete SHA-256 hash-chained audit trail |

- **Rovo agents** (on Rovo-enabled sites): after step 1, open **Concordia Coordination Agent** in Rovo chat and ask: *"What is blocking the sample request on this work item right now, and who needs to act?"*
- **Atlassian MCP**: enable **Expose tools to MCP-compatible apps** in Atlassian Administration (the app is listed there as **Concordia-Arbiter**); on an open request (press **Try sample** on another work item if you finished the first) press **Connect an assistant**, **Copy link**, and **Copy message**—no API keys needed.
- **Full step-by-step guide:** [`docs/JUDGE_GUIDE.md`](docs/JUDGE_GUIDE.md) covers expected UI states, the two-account PM deputy flow, and ready-to-paste Rovo/MCP prompts.

## For judges

| Criterion / Prize | Where to look |
|---|---|
| Technological implementation | [How it fits together](#how-it-fits-together) · [Try to break the sign-off rules](#try-to-break-the-sign-off-rules) · [app README](forge-app/README.md) · [threat model](docs/THREAT_MODEL.md) |
| Design | [What you see](#what-you-see): one panel, whose turn it is, one solid button, light & dark themes |
| Potential impact | [The problem](#the-problem): all five signed with the PM on leave; the same rules engine serves other departments |
| Innovation | [What you see](#what-you-see): per-role MCP assistant seats, AI-chaired meetings with zero vote, automatic PM deputy · [MCP skill](skills/concordia-mcp/SKILL.md) |
| Presentation | [Demo video](https://youtu.be/gkg-J8U4PDM) and [Judge it yourself](#judge-it-yourself-jira-cloud) |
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

then a **Publish record**: a person publishes and records the result.

**Underneath: a reusable multi-department rules engine.** Concordia ships pre-configured for a five-role course video release workflow (enforcing strict order, a required file version, one role per person, and automatic PM deputy), and includes a seven-department general release profile at deploy time via `CONCORDIA_PROFILE=general` with configurable human-confirmation gates (Legal required by default) and optional sequential ordering (details in [`forge-app/README.md`](forge-app/README.md)).

## What you see

- **Comments → one release time**: an assistant suggests a role's condition with the exact comment sentence, which the server checks word for word. Fixed rules pick one release time that meets every hard requirement, show **Release moved** and **Why this time**, and can preview another review length or urgency without saving.
- **Status** and **Progress & meetings** tabs (both under **More**): **Status** shows each role's announced leave, who covers it and where this request stands. **Progress** shows the number each person entered, as entered, and reserve work held ready; it is never turned into a verdict. Ahead, on track or behind comes from one place only: the PM's step target dates against who has signed. Nothing is estimated.
- **Who signs off** card: every step with its signer, status and time, and an assistant seat under each person.
  - When a step's turn comes, its listed people are @mentioned. The card shows who was notified and who pressed **Got it** (received is not signed).
  - The version, the evidence links and the open questions sit beside one **Approve plan** / **Confirm approval** button.
  - An outside assistant can take the seat, check the file, the evidence and the open questions, and mark it **Verified · ready**. Only the person confirms.
  - The **file to review** is chosen before the first approval. A changed file voids earlier signatures and restarts step 1.
- **In order**: a sign-off out of turn is refused.
  - One person signs for one role; the PM's two steps count as one role. The account that opened the request never gives its cross-review.
  - A send-back needs a reason and keeps the earlier signatures in view as voided. Step 1 starts again after a new version or **Ready for review**.
  - The fourth send-back hands the request to a person. An administrator's own **Try sample** request is exempt from the one-person rule and never counts for the release gate.
- **People sign, assistants prepare**: for all five roles an assistant drafts the approval and that person confirms it in the panel.
- **Automatic PM cover**: an administrator names the deputy once. During the PM's leave (UTC dates) both PM steps go to the deputy and come back when it ends.
  - Each deputy signature is recorded as the PM's deputy, and the PM can still sign during the leave.
  - Name a deputy who holds no other signing role, because one person signs for one role.
  - For anyone else, an administrator can name a stand-in for up to two weeks (**While you are away**).
- **Publish record**: after the fifth approval the PM has one task; the result is recorded by a person, also as **Published early**.
- **All releases** with **Waiting on** and recently released videos; on the Board, **Open points**, **Send reminder** and **Decided before**; Jira write-back (comment, properties, sub-tasks), Teamwork Graph goals and teams, and a SHA-256 hash-chained record kept in the app's own storage (a local anchor checks it while a request is open; when a decision ends, its newest entry is also put on the Jira issue as an anchor).

### AI-chaired meetings (zero vote, human-owned outcome)

![Can't attend? Your own assistant speaks for your role over Atlassian MCP, and your word replaces it when you arrive](docs/images/assistant_in_meeting.png)

When roles disagree before signing, Concordia runs structured meetings right inside the Jira issue:

- **Timed 3-round structure:** the convener opens a topic, invites up to six roles (sending Jira notifications), picks a Plan or Debate format (or lets the AI Chair propose one), and runs timed rounds with turn enforcement.
- **Absent? Send your assistant via MCP:** someone who cannot attend submits a 4-part handover; their external AI assistant (or the app's built-in delegate) is instructed to speak from that handover and is clearly labeled as an assistant.
- **AI Chair with zero vote:** after each round it posts a board: **Agreed**, **Different views**, **Still open** and **Left the topic**. No text in a meeting can approve a step.
- **Cost guardrails & fallback:** the chair runs on Forge's built-in LLM while someone has the panel open, with strict cost caps (**US\$2/day per site**, plus Atlassian's US\$1/hr app cap in [LIMITS.md](docs/LIMITS.md)). If the model fails twice, the app posts a plain summary written by fixed rules, with no AI. If the daily cap is reached, the convener can have their own assistant chair the round over MCP, or move the round on, so an absent chair holds up nobody.
- **Humans set the direction:** only the human convener can set the final direction (requiring at least one human statement), automatically posting each role's action items back to Jira and generating checksummed Markdown minutes. Meetings never approve a sign-off step.

The panel calls a proposal a **request**, conditions **requirements** and sign-off **approval**. A general setup with seven departments (Product, Engineering, QA, Security, Legal, Marketing, Support & Ops) is available at deployment time via the developer Forge variable `CONCORDIA_PROFILE=general` (installers cannot switch profiles in the panel).

## How it fits together

### Architecture

![Assistants prepare, people sign, one set of rules: the panel, Atlassian MCP and Rovo pass the same service layer on Forge](docs/images/architecture.png)

Every request and both scheduled jobs go through one service layer, so the same rules apply to a person in the panel, a Rovo agent and an outside assistant. The install and new-work-item triggers only set things up. In the course setup, confirming an approval works only in the panel; so do changing members and recording a release result.

Everything runs on Atlassian Forge with no external network permission in the manifest. Add one of the two workflow validators to a transition and Jira itself refuses to close the issue while sign-offs are missing. What an outside assistant reads goes to the AI tool its owner connected.

<details>
<summary>The same diagram as text</summary>

```mermaid
flowchart TB
  M["Atlassian MCP, 34 tools<br/>your own assistant checks, drafts, attends"] --> S
  P["Jira issue panel<br/>people sign here"] --> S
  R["5 Rovo agents, 1 skill<br/>check, draft, chair"] --> S
  V["2 workflow validators"] --> S
  T["2 scheduled jobs<br/>hourly sweep · weekly privacy report"] --> S
  S["One service layer<br/>identity · admission gate · sign-off chain · file lock<br/>release time (fixed rules) · PM deputy · meetings, assistants & AI chair · assistant seats · record"]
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

![Bring your own assistant, you sign: 34 MCP tools, the same rules as the panel, a person confirms](docs/images/mcp_assistants.png)

![No evidence, no draft: live on KAN-44, the assistant drafts only after the missing link is attached, and a person confirms](docs/images/no_evidence_no_draft.png)

Five Rovo agents (instructor, release PM, sign-off and coordination, which share one Rovo skill, and the meeting chair, which is instructed to work only on its own meeting), and an Atlassian MCP server (`rovo:mcp`) with 34 tools. The panel flow works without Rovo.

Teamwork Graph is read-only, executed as the signed-in user through six read scopes: linked goals (when the Jira due date has passed, the goal's target date drives the plan), team memberships (an admin can assign a team's first 25 members to a role), and recent issue comments (up to 25 comments from the last 30 days, allowing the Instructor agent to quote exact sentences when suggesting conditions). If Teamwork Graph data is unavailable on a site, Concordia degrades gracefully and the sign-off chain continues without it.

## Scope

- **Focus:** the sign-off chain, the meetings and the record, all on the Jira issue. Notifications are @mention comments there, and publishing itself stays with your own tools.
- **Labels and links:** seat and file labels are shown exactly as typed, and evidence links are listed for the signer and their assistant to open.
- **Setup:** one course team per site. The whole chain is approved before the release work starts.
- **Meetings:** up to 3 open at once and 10 per request. The minutes export with a checksum (**Copy minutes**), and sign-offs stay in the chain.

Every known limit, with the full panel rules, is in [`docs/LIMITS.md`](docs/LIMITS.md).

## Try to break the sign-off rules

`154 test scripts` · `500 fuzz histories (0 rules broken)` · `103,013 mixed valid and hostile calls (seeds 1..400, 0 rules broken)` · `34 MCP tools` · `5 Rovo agents` · `AI-chaired meetings` · `SHA-256 Forge SQL`

```bash
cd forge-app && npm ci && npm run fuzz:course
node --no-warnings scripts/fuzz-attack.mjs 400 1
```

`npm run fuzz:course` runs in about a minute locally with no Jira site needed. It executes **500 randomized five-step histories** (out-of-turn sign-offs, dual-role attempts, leave transitions, send-backs, file version changes) and **50 concurrent burst runs** (up to 24 rounds × 60 simultaneous calls on a local SQL stand-in), verified by an independent rule checker: **2,528 approvals stored**, **12,312 refused or draft-only calls**, **1,004 send-backs**, and **about 37,000 non-approving concurrent calls** (exact count varies slightly with async scheduling) with **0 rules broken**. The deterministic attack suite (`node --no-warnings scripts/fuzz-attack.mjs 400 1`) runs locally and fires **103,013 mixed valid and hostile calls**: all 112 entry points tried, 93 reached a success path, **0 rules broken**.

To reproduce the PM absence simulation (`cd forge-app && npm run away`, <1 second): four people sign five steps (each 2 hours after their turn starts) in **10 hours**. Without a deputy, a 2-day PM absence takes **54 hours** and a 3-day absence runs out of time at **73 hours** with only **2 of 5** signed. With a named PM deputy, both stay **10 hours**. All figures are asserted in `npm test` (154 test scripts, passing on Node 22 CI).

## Read next

- App, permissions, install, walkthrough and limits: [`forge-app/README.md`](forge-app/README.md)
- Tool rules for third-party agents (MCP): [`skills/concordia-mcp/SKILL.md`](skills/concordia-mcp/SKILL.md)
- Threat model (docs-vs-code parity enforced automatically in CI via `docs.controls.test.js`): [`docs/THREAT_MODEL.md`](docs/THREAT_MODEL.md)

Built for Atlassian Codegeist 2026 (Apps for Business Teams). Licence: MIT, see [`LICENSE`](LICENSE).

[install]: https://developer.atlassian.com/console/install/e096a4fb-1eb4-4b6e-9e91-6c3cf02d00c6?signature=AYABeLhdiaHFe1SopEKAgv3i8%2FgAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBV6a97bNiXSaFeiWJoJmutwAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDMTGSTKtiPNaBWcNbAIBEIA7AJMdfZ2YOg%2B1rFssZ8vL8hUPvsfdhehys%2FAdororoRdWCS1fJxhCGEhaYjyMk4%2BMqAWfKW4j0M6HE%2F4AB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgGEcsTp2FFRahq4KcjfHw44AAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMkf5FMJ7BTaxmoTJUAgEQgDvFWIakrJxev2HVpLy2ZYDn%2BkbD4DShhY0saphfKXwWYhrIYoHEK4MJe5qPev0n4MxAqm%2FoHFdwA%2BY9SQAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAUTMTPVAMVSfDyAyhM7CoPsAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAxwnw3v0I%2FkFO56BJ8CARCAOxM7c4BKjjTiz%2Fp1OL2z0Xy70Mvl5pNPiS78yzH69WnqK7639%2B7covsC56HyyK7MxcHBD%2B%2F27i677r7%2FAgAAAAAMAAAQAAAAAAAAAAAAAAAAAO3bicp8hvVzNtvc8GnVfTv%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADJX8Ekap62P%2FQxqXgPbmTYO3GslHtCJ2LWqEWCNI6RFATh5QOKU4hS1DEWqb8vw%2BJ7o%2FC7GT4vN6Sol6aTjbWv9%2BvA%3D&product=jira

## Live verification summary

Everything below ran on production Jira Cloud unless a line says otherwise. The accounts, files and evidence links are demo data.

- **All five signed with the PM on leave (KAN-44, in the demo video):** four accounts signed the complete chain on production Jira Cloud. The deputy signed steps 2 and 3, marked *Signed as the PM's deputy*; at step 4 the panel required another Director under the one-role-per-person rule, and a person recorded the early publish.
- **No evidence, no draft (KAN-44):** an MCP assistant running in strict mode found missing evidence for the subtitle proofread and drafted nothing. Once a link was attached, it drafted and a person pressed **Confirm approval**.
- **An assistant attended meetings over MCP (several live meetings on KAN-42, in the demo video):** it spoke from a four-part handover in its own turn, labeled *Their assistant*, and raised one condition. The person then joined in person and their own word replaced it. The AI chair wrote the board with zero vote, the human convener set the direction, and tasks posted back to Jira. This ran on production `3.22.0`; an AI-chaired meeting ran again on `3.23.0` (KAN-46).
- **Prompt-injection refusal:** an "ignore all previous instructions" order sent through an outside MCP assistant was refused at the server boundary with `E_ADMISSION`, and that call never entered the meeting. A reworded order that gets past the filter can be marked by the AI chair, and no meeting text can approve a step.
- **Send-back & clean restart:** ran live on production `3.23.0` with one administrator account (KAN-46), and continuously covered by automated tests and fuzzing.
- **5 Rovo agents & Teamwork Graph:** the four course agents answered questions about a live request on a Rovo-enabled development site, where a linked goal's target date also drove the release plan. The chair in the live production meetings is the app's own AI; the Rovo Chair agent did not find the meeting there (see [LIMITS.md](docs/LIMITS.md)).
- **Automated verification:** 154 test scripts (`npm test`), the UI build check (`npm run verify:ui-build`) and randomized + concurrent fuzzing (`npm run fuzz:course`) pass on Node 22 CI; the deterministic attack suite (`node --no-warnings scripts/fuzz-attack.mjs 400 1`) passes locally with 103,013 calls and 0 rules broken.

Runs on earlier releases are in [`docs/LIVE_LOG.md`](docs/LIVE_LOG.md). Full technical details: [`forge-app/README.md`](forge-app/README.md).
