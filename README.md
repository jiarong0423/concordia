# Concordia

**AI checks the work. People sign it.** A Forge app for Jira Cloud: five sign-offs in order on the issue, an assistant seat beside each signing role over Atlassian MCP, a deputy who covers the PM's leave by the rules, and a hash-chained record. Only a person presses **Confirm approval**.

**Underneath: a general multi-department rules engine.** Each request names the departments that must answer, fixed rules (not a model) find a release time that meets every hard requirement or name the clash, and the sign-offs go into a hash-chained record. The course video team is the installed list; seven product-release departments also ship (`CONCORDIA_PROFILE=general`, set at deploy time). That setup is narrower: no "Who signs off" card or automatic deputy, and only Legal is person-only unless an approver is named.

| | |
|---|---|
| **Demo video** (2 min 55 s) | https://youtu.be/nIA_yVluQDg |
| **Install link** (Jira Cloud) | [Install Concordia](https://developer.atlassian.com/console/install/e096a4fb-1eb4-4b6e-9e91-6c3cf02d00c6?signature=AYABeLhdiaHFe1SopEKAgv3i8%2FgAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBV6a97bNiXSaFeiWJoJmutwAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDMTGSTKtiPNaBWcNbAIBEIA7AJMdfZ2YOg%2B1rFssZ8vL8hUPvsfdhehys%2FAdororoRdWCS1fJxhCGEhaYjyMk4%2BMqAWfKW4j0M6HE%2F4AB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgGEcsTp2FFRahq4KcjfHw44AAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMkf5FMJ7BTaxmoTJUAgEQgDvFWIakrJxev2HVpLy2ZYDn%2BkbD4DShhY0saphfKXwWYhrIYoHEK4MJe5qPev0n4MxAqm%2FoHFdwA%2BY9SQAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAUTMTPVAMVSfDyAyhM7CoPsAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAxwnw3v0I%2FkFO56BJ8CARCAOxM7c4BKjjTiz%2Fp1OL2z0Xy70Mvl5pNPiS78yzH69WnqK7639%2B7covsC56HyyK7MxcHBD%2B%2F27i677r7%2FAgAAAAAMAAAQAAAAAAAAAAAAAAAAAO3bicp8hvVzNtvc8GnVfTv%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADJX8Ekap62P%2FQxqXgPbmTYO3GslHtCJ2LWqEWCNI6RFATh5QOKU4hS1DEWqb8vw%2BJ7o%2FC7GT4vN6Sol6aTjbWv9%2BvA%3D&product=jira); an organization administrator installs |
| **Category** | Apps for Business Teams · Best app with Atlassian MCP · Best Agents |

`129 test scripts` · `31 MCP tools` · `4 Rovo agents` · `Forge SQL` · `SHA-256 record`: in the release recorded for the video, all 67 entries match their checksums.

## Judge it in about 8 minutes

One person, no Rovo and no MCP needed. You are a Jira site administrator who holds no Concordia role yet. Steps 1 to 3 show the core in about 4 minutes. On a live site **Try sample** takes about 40 seconds and a later press about 5 to 17 seconds before the screen updates (timed on production 2.4.0), so wait for each result. Without an assistant draft, the signing button reads **Approve plan** (with a draft, it reads **Confirm approval**).

| Step | Do | You see |
|---|---|---|
| 1 | Open a standard issue, press the Apps icon on its toolbar, choose **Concordia**, then press **Try sample** | a sample video collecting requirements |
| 2 | Three times: press **Use draft**, then submit | **Release moved** and **Why this time**; step 1 is your turn |
| 3 | Press **Got it**, then **Approve plan** | received is separate from signed; only the next role can sign |
| 4 | In the card press **Send back** with a reason, then **Ready for review** | the earlier approval is cancelled and step 1 starts again |
| 5 | Press **Approve plan** five times | all five signed; the publish step reads **Not recorded** |
| 6 | In **Record the result**, open **Already published? Record it**, press **Record early publish**, then open the **Record** tab | who was told, who received, who signed and what was sent back |

**Rovo, if the site has it** (a plan that includes Rovo, or a Forge demo site): right after step 1, while the sample is collecting requirements, choose **Concordia Coordination Agent** in Rovo chat and ask "What is blocking the sample request on this work item right now, and who needs to act?"

**An MCP client:** an administrator turns on **Expose tools to MCP-compatible apps**; after step 2, while the request is still open, press **Connect an assistant**, **Copy link** and **Copy message**. The assistant can take a seat and check your step; it cannot approve. The PM deputy needs a second account.

## For judges

| Criterion | Where to look |
|---|---|
| Technological implementation | [How it fits together](#how-it-fits-together) · [Rovo, MCP and Teamwork Graph](#rovo-mcp-and-teamwork-graph) · [app README](forge-app/README.md) · [threat model](docs/THREAT_MODEL.md) |
| Design | [What you see](#what-you-see): one panel, whose turn it is, one solid button |
| Potential impact | [The problem](#the-problem): releases that pass several roles and converge on one person; underneath, a general multi-department rules engine |
| Innovation | [What you see](#what-you-see): assistant seats that verify privately and never approve · [MCP tool rules](skills/concordia-mcp/SKILL.md) |
| Presentation | the demo video above and [Judge it in about 8 minutes](#judge-it-in-about-8-minutes); [what was checked live](#status-2026-12-09) |

## The problem

Release conditions hide in comment threads, and in my experience one person ends up holding the whole chain: the company's hidden hub. Concordia turns each role's condition into one release time chosen by fixed rules, shows whose turn it is and who will be away, then runs sequential human sign-off on the same Jira issue.

Concordia is a Forge app for Jira Cloud, in a panel on the Jira issue. It is set up for a course video team of five signing roles in order, with a team status view that also lists the content instructor and the outside video editor:

1. **Cross-review** by the other instructor
2. **PM draft review**
3. **PM final cut and subtitles**
4. **Release sign-off** by the director
5. **Double review** by a second manager

then a **Publish record** that a person fills in after publishing. Concordia does not publish.

## What you see

- **Comments → one release time**: an assistant suggests a role's condition with the exact comment sentence, which the server checks word for word. Fixed rules pick one release time that meets every hard requirement, show **Release moved** and **Why this time**, and can preview another review length or urgency without saving.
- **Status** and **Progress** tabs: **Status** shows each role's announced leave, who covers it and where this request stands. **Progress** shows the number each person entered, as entered, and reserve work held ready; it is never turned into a verdict. Ahead, on track or behind comes from one place only: the PM's step target dates against who has signed. Nothing is estimated.
- **Who signs off** card: every step with its status, signer and time, and an assistant seat under each person. When a step's turn comes, its people are mentioned on the issue; the action card under the relay shows when they were notified and who pressed **Got it** (received ≠ signed), with the version, attached evidence links, any open parallel questions, and the one **Approve plan** / **Confirm approval** button. An outside assistant can take a seat under that role's step, shown by name: it gathers progress, verifies fixed-rule prerequisites (deliverable version, check evidence, open questions) and marks the seat **Verified · ready** when complete, while only the person confirms. A person can bind a **deliverable version** (shown on the approval card; each approval records the version it was given for, and a changed label or link voids earlier signatures and restarts step 1) and the PM can set **step target dates** and preview, then confirm, moving a release up to N hours earlier.
- **In order**: a sign-off out of turn is refused, and the opener cannot cross-review their own video while another instructor exists. A send-back needs a reason, keeps the earlier signatures as voided, and holds approvals until a new version is added or someone allowed presses **Ready for review**; then step 1 starts again.
- **People sign, assistants prepare**: for all five roles an assistant's approval is only a draft until that person confirms it in the panel.
- **Automatic PM cover**: only the PM has a deputy. An administrator names the deputy once; during the PM's announced leave (UTC dates) both PM steps go to the deputy by themselves (notification, reminders, signing, marked **Stand-in**; the publish task and closing a stuck request too) and go back when the leave ends. Other roles have no deputy: the table flags leave that falls before the release. Where a role has a named approver, the approval carries a receipt hash.
- **Publish record**: after the fifth approval the PM has one task; the result is recorded by a person, also as **Published early**.
- **All releases** with **Waiting on** and recently released videos; on the Board, **Open points**, **Send reminder** and **Decided before**; Jira write-back (comment, properties, sub-tasks), Teamwork Graph goals and teams, and a SHA-256 hash-chained record kept in the app's own storage (a local anchor checks it while a request is open; when a decision ends, its newest entry is also put on the Jira issue as an anchor).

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
  R["4 Rovo agents, 1 skill<br/>verify and draft"] --> S
  M["Atlassian MCP, 31 tools<br/>your own assistant"] --> S
  V["2 workflow validators"] --> S
  T["Scheduled triggers"] --> S
  S["One service layer<br/>identity · admission gate · sign-off chain<br/>release time by fixed rules · assistant seats · record"]
  S --> SQL[("Forge SQL<br/>SHA-256 hash chain")]
  S --> KV["Key-value storage"]
  S --> RT["Realtime"]
  S --> J["Jira: mention comments,<br/>properties, sub-tasks"]
  S --> TG["Teamwork Graph<br/>read only"]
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

Four Rovo agents (instructor, release PM, sign-off, coordination) sharing one Rovo skill, and an Atlassian MCP server (`rovo:mcp`) with 31 tools. The panel flow works without Rovo.

## What it does not do

No student tickets, claim board, subtitle comparison, video generation or publish blocking on any video platform, and no connection to messaging, spreadsheet or ticketing systems. Notifications are @mention comments on the Jira issue.

Known limits: an assistant's seat label and a deliverable version label are text a person or agent types; they are shown as written and are not checked (a label can say anything, so read it with the name next to it). A seat is taken without a version check, so two agents taking the same seat at the same moment can overwrite each other; one agent can seat itself on any number of roles it holds. The seat of a role other than the PM stays if its person later loses the role (only PM seats are cleared when cover starts or ends). The seat button is named "Vacate", so it is not mistaken for the leave a person notes in advance. Step target dates accept any valid date, including old ones. The record is written on a best-effort basis: if writing an entry fails, the action still goes through and the failure is logged. The workflow validator asks for a committed decision on the issue and nothing still open; it does not check that the committed request included all five roles. The list of voided sign-offs on the chain card is kept in settings, not in the hash-chained record. With no approvals yet on file, if step 1 approves at the same instant the deliverable version changes, that approval can land on the new version without being voided; if storage fails mid-way through changing the deliverable version or moving a release earlier, the request stays locked in recalculation until the hourly job recovers it. The whole chain must be approved before the release work has to start (a request with no date asked for is planned about three days out). One course team per site: the roles, the PM deputy and leave apply to every video.

## Status (2026-12-09)

Production version 2.6.0 (since 2.3.0: fewer repeated reads on each press, the what-if preview honours release dates, **Try sample** shows which step it is on, stricter sign-off rules, and the course team always signs in order) is installed on a fresh test site.

Checked live:

- 2026-12-09, production 2.6.0, one account holding every role: a five-role request with requirements and a deliverable version, two approvals, a send-back at step 3 (refused until a reason was typed) that cancelled the earlier approvals, **Ready for review**, five approvals and an early publish record. A person pressed every approval and the send-back; the record chain verified (51 entries) and the server log showed no errors.
- 2026-12-08, production 2.4.0, the judge walkthrough by hand with one account holding every role (sample request, five sign-offs, a send-back, publish record): no step failed. From pressing approve to the next step on screen took 10 to 15 seconds (seven approvals, median 11, read from a screen recording).
- 2026-12-08, production 2.4.0, a second MCP client, a desktop app: it took a seat, was refused with the missing items returned only to it, attached a test evidence link and got **Verified · ready** once the person had set the deliverable version. The person confirmed the draft in the panel, which moved the chain to step 2.
- 2026-12-08, development site, Rovo, with a request open: the Instructor agent suggested a requirement with the quoted comment and a person adopted it; the Release PM agent listed what was waiting on whom and tried a release one day later without saving anything; the Sign-off agent was refused while no deliverable version was set, then drafted an approval that stayed a draft.
- 2026-12-07, production 2.3.0, first-time MCP connection: a command-line client added the endpoint as a new server, signed in with the person's Atlassian account (no key to type), read who the caller is and the request, and took a seat.
- 2026-12-07, production 2.3.0, the assistant path with one account: it opened a four-role request and sent the requirements, took a seat, was refused with the missing items returned only to it, attached evidence and got **Verified · ready** once the person had set the deliverable version. The person confirmed the draft in the panel, which moved the chain to step 2. The endpoint the panel's **Copy link** shows is the one the client uses.
- 2026-12-07, Forge demo site, Rovo: the Coordination agent read a sample request through Get progress map and Get blockers and named the three roles still owing their requirements (development install, version not re-checked). All four course agents were opened in Rovo chat there and each answered one starter question; at that point the account held no role and no request existed, so each reported that it could see nothing for that account.
- 2026-12-06, development site: the assistant verification (missing items returned privately, then **Verified · ready**, then a person confirms).
- 2026-12-05, production 2.0.0, the judge walkthrough by hand with one account holding every role (sample request, five sign-offs, a send-back, PM leave, early publish record, Record and All releases): no step failed. Version 2.1.0 fixed six findings from that walk.
- 2026-12-03, development 7.28.0, two accounts: PM deputy cover and **Got it**, and an assistant seat with a drafted approval.

Not run live yet: a chain with five real people.

Details and limits: [`forge-app/README.md`](forge-app/README.md).

## Read next

- App, permissions, install, walkthrough and limits: [`forge-app/README.md`](forge-app/README.md)
- Tool rules for third-party agents (MCP): [`skills/concordia-mcp/SKILL.md`](skills/concordia-mcp/SKILL.md)
- Threat model (its numbers, limits and names are checked against the code by `forge-app/test/docs.controls.test.js`): [`docs/THREAT_MODEL.md`](docs/THREAT_MODEL.md)

Built for Atlassian Codegeist 2026 (Apps for Business Teams). Licence: MIT, see [`LICENSE`](LICENSE).
