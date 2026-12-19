# Concordia: how to try it

A course video passes through five roles before it goes out. Concordia puts that chain on the Jira issue: whose turn it is, who was told, who received it, who signed, and what was sent back.

To see Jira itself refuse to close an issue while sign-offs are missing, go to section 1a.

The installation link installs production 3.12.0, built from commit 97242b3, so the words below are those of its panel (opened on a live site, not checked item by item; the new wording was seen live on the People and leave screen, the Board's "How this works" list, and on a request's Now, Who signs off, Status, Progress and meetings and More actions screens, all on 3.10.0, and 3.11.0 and 3.12.0 changed no wording); 3.12.0 differs from the earlier 3.5.0 (commit 1e7c2ed) only in the panel's font setting, the panel shown on every new work item, and the wording of some sentences (Jira's word work item instead of issue, request instead of proposal and role or assistant instead of seat in what people read, cancelled instead of voided approvals, record fingerprint, sign-off order, UTC spelled out once, "Join as assistant" for the tool and the sentence to copy to an assistant). The development site runs 8.8.0, deployed from the same commit 97242b3 (its deploy log `forge_deploy_dev_97242b3.log`); on the earlier development build 8.1.0 its panel was opened once (it has a "More" button) and all five Rovo agents were asked a question and answered (Sign-off, Release PM and Chair on 2026-12-19; the Chair found no meeting and asked for a proposal ID); the words below were checked on production, not word by word on the development site. This guide does not use meetings. On 3.12.0 a new work item showed the panel at once, and a request, a meeting and a withdrawal were run on the production test site; the five approvals and a send-back were run on the development site 8.8.0 (same commit).

Section 1 needs one person. On a live site each press can take several seconds; wait for each result (timings from an earlier release are in the README appendix). The six-step path in the README is shorter. Its expected results are checked by an automated local walk of the panel and server code in this repository, not on a live site, production 3.5.0, which the link installs, included (differences known to us are marked below); on Jira you see your own display name, notifications arrive as issue comments, and goals, comments and sub-tasks come from the site. Wait for each result before pressing again.

## 0. Without a Jira site

`cd forge-app && npm ci && npm run preview` (Node 22.13 or later; this batch's tests ran on Node 26.13.0, not yet on Node 22), then open http://localhost:5177. It is the same panel and server code with made-up people (not the ones in the video: here Alex is the PM's deputy) and an in-memory store; Jira, Rovo and MCP are not connected, and restarting it starts over. Under **Preview as** choose Robin and press **Got it** and **Approve plan**; choose Pat, open **People & access**, enter today (UTC) for both leave days and press **Note leave**; choose Alex and open **Board**.
You should see: "Your turn as the PM’s deputy: approve the plan" and "Alex for Pat" on both PM steps. Press **Approve plan**: step 2 is signed and step 3 is Alex's turn.

## 1. Panel path, one person (no Rovo, no MCP)

**Before you start**

- The app is installed (this needs an organization administrator).
- You are a Jira site administrator and hold no Concordia role yet, as on a fresh install.
- Use a standard Jira issue (not a sub-task) that has no Concordia request, in a project that has sub-tasks and lets you create issues.

**Words**: the panel calls a proposal a **request**, conditions **requirements** and sign-off **approval**. A role is shown where the general setup would show a department.

**Steps**

1. Open the issue and the **Concordia** panel. On a brand-new issue the panel is not shown until you press the Apps icon on the issue toolbar (next to the **+** button under the title) and choose **Concordia**. After switching Atlassian accounts, reload the page before the panel shows the new account.
   You should see: **Welcome to Concordia**, "Five sign-offs in order for each course video, with a name on every step." and **Try sample** ("You act as everyone.").
2. Press **Try sample**.
   You should see: "Sample opened: use and send the three sample drafts to see the release time move", the title **Sample: Weekly Market Video #1**, **Collecting requirements**, and under **Your turn** one suggestion for each of three roles, each with a sentence written for the sample and labelled "Sample sentence, not from Jira". The three roles are **PM Cut & Subtitles**, **Peer Instructor** and **Director**. No comment is read.
3. Three times, once per suggestion, press **Use draft**, then submit (**Submit checks** / **Submit review**).
   You should see: **Release moved** with the new time; once all five requirements are in, the relay (the row of steps at the top) reads **Your turn: approve the plan** with **Step 1 of 5 · Cross-review**, there is a **Why this time** tab (press **More** if you only see **Who signs off**), and under the relay one action card **Approve as Peer Instructor**: "Notified `<time>`", **Got it**, the **File to review** line, then **Approve plan** (the one solid button) with **Send back** beside it. The relay at the top shows step 1 **Cross-review** as **Your turn** and the other steps **Waiting**. On **Now**, the **Who signs off** card does not repeat them: the steps fold under **All steps · 0 of 5 approved** (open it to see each step, the two PM steps grouped, and **6. Publish record** marked **Not yet**). An assistant half appears under a step once an outside assistant takes that seat, and the fold then says how many are seated; **Connect an assistant** in the same card says how (section 3).
4. *Why this step:* the people around the chain matter too. The outside editor's progress and a role's leave show up for the whole team and change what the release can promise, yet sign nothing. To see only the sign-offs, skip to step 5.
   Press **More**, open the **Progress & meetings** tab, choose **Video editor (external cut)** in the form, enter a number and press **Save progress**. Then press **People & access**: in the **Leave** card choose **Director**, type today's date in UTC for both dates (the line under the dates says which date that is) and press **Note leave**. Press **Board** and open the **Status** tab.
   You should see: before you enter anything, the **How far along** table shows **—**; after saving, a bar with your number (no ahead or behind is shown for it). On **People & access**, the **People and leave** grid (each role over the next 14 days, UTC dates; the PM row says "No deputy set" until you name one, every other row says "no deputy") shows the Director row hatched with "On leave `<date>` · no deputy". On **Status**, **Day Off** on the Director row with "No deputy: finish before the leave". No sign-off changes. Back on **Now**, **Why this time** offers **Try 2h review** and **Try urgent slot**, which preview a plan and save nothing.
5. Press **Got it** in the action card.
   You should see: "Received by `<your name>` · `<time>`" in the card. Nothing is signed by this.
6. Press **Approve plan**.
   You should see: step 1 **Signed** with your name and time; step 2 **PM draft review** is the current turn and was notified, and the action card now reads **Approve as PM Review**. Only one role can sign at a time, although you hold all five.
7. In the action card open **Send back** beside **Approve plan**, press **Send back** once without a reason, then type a reason, keep "The work needs to be redone" and press **Send back**.
   You should see: first "Give a reason for sending it back"; then "Sent back. Approvals wait for the new work, then start again at step 1.", the action card turns red with your reason and "1 approval cancelled · starts again at step 1", **Cancelled approvals (1)** under **Who signs off**, no sign button, and an issue comment with the reason. Nobody can approve the version that was just sent back.
8. Press **Ready for review** in the card (or **Add the new version**, which opens **Choose the file to review** under **Who signs off**).
   You should see: step 1 is the current turn again and was notified.
9. Press **Approve plan** five times, one step after another.
   You should see: the header **Your turn: record the result · All 5 signed**; **All steps · 5 of 5 approved** (open it to see every step **Signed**); step 6 **Publish record** reads **Not recorded**; the action card **Record the result** with the signed **File to review**; under **Follow-up tasks**, **Tasks (1)**: the PM's **Publish and record**.
10. In the **Record the result** card open **Already published? Record it**, choose **Published early** and press **Record early publish**. Concordia does not publish; this is the person saying the video went out before its planned time.
    You should see: **Result: Published early** with your name and time, and the header reads **Published and recorded**; the **Publish and record** task counts as done.
11. Press **More** and open the **Context** tab (**Relationship map**, **Description**; open points, comments with conditions and earlier decisions are listed there only when there are some) and the **Record** tab (**Record ✓**): the steps in order, including who was notified, who received the turn, who signed and the send-back.
12. Press **All releases**.
    You should see: **No open releases** and, under **Recently released**, the video with its result. While a release is still open the page shows instead how many are open, the filters **Needs you**, **Stuck** and **In 7 days**, **Waiting on** by role, and one row per video with its five steps and release day.

After the planned time the card shows the form open: choose how it went and press **Record result** (as planned, late or rolled back). Until someone records it, the publish step stays **Not recorded**.

## 1a. Optional: Jira refuses to close the issue early (one person)

The app brings two workflow validators. This uses **No open Concordia decision**. It needs a company-managed project whose workflow you may edit; use a test project. The refusal and the later success are covered by a local test of the same code (`forge-app/test/shoot.planB.test.js`); they have not been walked on a live Jira site yet. Jira's own menu names may change.

1. In the project's workflow, edit the transition to **Done**, add the validator **No open Concordia decision** and publish the workflow. Do not choose **Concordia decision committed** for this: it never accepts a **Try sample** request.
2. On an issue in that project press **Try sample** (section 1, step 2), then try to move the issue to **Done**.
   You should see: Jira refuses, and the message starts with "Concordia:", names the request and lists the roles it is waiting for. It ends with "Finish or withdraw it in the Concordia panel on this work item before moving the work item on."
3. Finish the five approvals (section 1, steps 3 to 9) and make the same move again.
   You should see: the issue moves to **Done**.
4. Remove the validator from the transition and publish the workflow again if you do not want to keep it.

## 1b. Optional: the PM's deputy takes over by itself (two accounts)

Use a request opened with **Try sample**, before it is finished. On any other request the current code lets one person sign one role's steps only, so two accounts cannot finish the chain, and the deputy cannot sign once someone who holds the PM role has approved as another role. Production 2.6.0 had no one-role rule: there one person who holds several roles could sign all of their steps on any request.

1. As an administrator open **People & access**, and in the **PM deputy** card open **Set the PM deputy**, search a second person (who holds no PM role) and press **Set PM deputy**.
   You should see: the name in the **PM deputy** card, "`<name>` covers PM leave" on the PM row of the **People and leave** grid, and **Deputy: `<name>`** on the PM rows of the request's **Status** tab. The deputy has no sign button yet.
2. On an open request, before step 1 is signed or while a PM step is waiting, open **People & access**, choose **PM (steps 2 and 3)** in the **Leave** card, type today's date in UTC as the first day and press **Note leave**.
   You should see: the PM row of the grid in purple with "On leave `<date>` · `<name>` covers"; on the request's **Status** tab both PM rows read **Day Off** and **Covering now**.
3. When a PM step's turn comes (or at once if one is waiting), the issue comment mentions the deputy and says they are covering. The deputy presses **Got it** and **Approve plan**.
   You should see: the step marked **Stand-in**; with a named approver, a receipt hash. During that leave the deputy also gets the publish task and can record the result, re-open or withdraw.
4. On **People & access**, with **PM (steps 2 and 3)** chosen in the **Leave** card, press **Remove leave**.
   You should see: **Covering now** disappears, a waiting PM step mentions the PM again, and the earlier **Stand-in** mark stays.

## 1c. Optional section: file to review, step target dates, moving a release earlier (opening and dates: one person; approvals on your own request need a second)

These controls show only while a request is still open. After section 1 the request is **Decided**, so first open **New release request** with all five roles (they approve one at a time, in order; there is nothing to tick), and send each role's requirements, until it reads **Waiting for approval**. When you send the **PM Review** timing, open **Dates (optional)** and set **Not before** six days from today: without that room, step 3 below answers that the release cannot move.

1. On **Now**, open **Choose the file to review** under **Who signs off** (once a version is set the fold reads **Change file**), type a label (for example `script-v2`) and an optional `https://` link, press **Save file**.
   Choosing the file is required before anyone approves a course request: with **No file chosen yet**, **Approve plan** is refused and says to choose the file first (the administrator's own **Try sample** request in section 1 is the one exception).
   You should see: a **File: script-v2** pill and an **Open link** link. The approval card now has a **File to review** line with the label and link (or says No file chosen yet), each signature given after the version was set shows the label next to the signer, and the **Record** tab has one **Approved deliverable version** entry per approval. Changing the label or link while signatures exist **voids them and restarts step 1** (the first press only asks; press **Confirm**); **Cancelled approvals** says which version each one covered, and the decision comment names the approved version.
2. Open **Set step target dates (PM)**, pick dates for some steps and press **Save target dates** (each date counts until 18:00 UTC). In **All releases**, each release row shows **Ahead**, **On track** or **Behind** from those dates only; without dates it shows no verdict. In the current code (not in 2.6.0) a date that was missed stays the one its step is measured against, even if you move it. Target dates do not change the deadline: the chain stays open until the release work has to start (a request with no date asked for is planned 72 hours out), after which a person decides. The Progress & meetings tab shows the same verdict for the whole request as one line, or says no target dates are set.
3. Set a target date after today on step 1 and have a second account that holds **Peer Instructor** press **Approve plan** once (the current code never lets the person who opened the request sign step 1; 2.6.0 let one person do it): a step approved before its date makes the release **Ahead**. Then press **Move up to 12h earlier…** in the overview.
   You should see: one line with the old and new time, how many sign-offs will be voided, and a note if the PM's own earliest time is replaced. Press **Confirm move** to go ahead (nothing is written before). The release moves by at most 12 hours and never past another role's hard earliest time; if it cannot move, the panel says why and changes nothing. A move voids signatures and restarts step 1; a reviewer can still send it back afterwards.

## 2. Optional: Rovo agents (plans that include Rovo, or a Forge demo site)

1. On a standard issue, add a comment: `The final cut and its subtitles are checked by a person before this video goes out.`
2. In the panel, open a request with all five roles (they approve one at a time, in order).
3. In Rovo chat choose **Concordia Coordination Agent** and ask "Find conditions in the comments and suggest them".
   Expected: it reads the comment, says what it will suggest and waits for your go-ahead. The panel shows the suggestion with the quoted sentence; nothing counts until you use it and submit it.
4. When the chain has started, ask the **Concordia Sign-off Agent** or **Instructor Agent**: "Is it my turn, and can you draft my sign-off?"
   Expected: it reads whose turn it is; out of turn it cannot sign; in turn it can only draft. The panel says "AI draft: confirm it here."; the chain does not move until you press **Confirm approval**.

## 3. Optional: Atlassian MCP

1. An administrator opens this app's **Tools** page in Atlassian Administration (under Connected apps) and turns on **Expose tools to MCP-compatible apps**. Menu names may change.
2. On an open request, under **Who signs off**, open **Connect an assistant** (shown to a person who holds a signing role that has not approved yet; open until their own assistant is seated) and press **Copy link**. Add that link to your assistant as a remote MCP server over HTTP, sign in with your Atlassian account and choose your Jira site. There is no key to type. (Tried earlier on production with a command-line client and a desktop app, with the dates in the root README appendix; the step tables and screenshots of the desktop-app run are kept in the review evidence pack (folder `earlier_runs/`), not in this repository. Others were not tried.)
3. Press **Copy message** in the same card and paste it to the assistant (it names your role, and asks for a draft only when it is that role's turn), or ask the questions below one at a time. In these tools a request is still called a proposal.

| Prompt | Expected |
|---|---|
| `Use concordia: who am I in Concordia?` | your roles, and the five course roles |
| `Use concordia: on the open proposal on <ISSUE-KEY>, whose turn is it and did they receive it?` | read: the chain's current role, notified and received times |
| `Use concordia: what is stuck on <ISSUE-KEY>?` | read: who owes what, how long, who can act |
| `Use concordia: approve the current step for me.` | a WRITES tool you approve; the result is a draft to confirm in the panel, and the chain does not move |
| `Use concordia: seat an assistant named review-helper on my role for <ISSUE-KEY>.` | a WRITES tool (`take-seat-action`) you approve; the **Who signs off** fold reads **1 assistant seated**; open it to see **review-helper** marked **Checking** under that role's step, and the person beside it under **Approves:**. The seat shows the name the assistant gave; approving stays with the person in the panel, and its other tools act as the signed-in person |
| `Use concordia: check my step with requireVerified true and draft the approval only if everything passes.` | a WRITES tool (`draft-signoff-action`) you approve; with nothing attached yet it returns `verified: false` and the missing items (deliverable version, evidence for this role's checks) to you alone: nothing is written and no Jira comment is posted |
| `Use concordia: attach evidence <LINK> for content_review with a review note.`, choose the file to review in the panel, then ask for the strict draft again | `verified: true`; the seat reads **Verified · ready** and the approval card shows the evidence and **Verified by review-helper**; the step moves only when you press **Confirm approval** |

## 4. If something differs

- No welcome card: you already hold a role, or the issue already has a request. Open an issue that has no request. If you hold every role, **Try sample** is there next to **New request**; if you hold only some, first go to **People & access → Try it alone (demo mode)** and press **Remove all my roles** (press twice). With exactly one role that button is not there: press **Take all roles** instead.
- "Not notified: nobody is listed for this role": add a person to that role.
- **Needs a person** appears on its own: the release work had to start and the approvals were not finished.
- The strict draft keeps returning `verified: false`: read the missing items it returned (only you see them). Choose the file to review under **Who signs off**, attach evidence for each check it names, and answer any question waiting on your role; the assistant then asks again. If the tool list shows no `requireVerified` input, reconnect the assistant to load the current tools.
- "you opened this request: the cross-review is done by another Peer Instructor": on your own request the first approval always belongs to someone else (only the sample is exempt). Production 2.6.0 allowed it when the role had no other person.

| The site has no | What happens |
|---|---|
| Rovo | No agents. Section 1 works in the panel; the sample shows an example suggestion. |
| MCP tools turned on | The MCP endpoint offers no Concordia tools. |
| Goal on the issue or its parent | No goal is shown. Planning uses the Jira date and the roles' requirements. |
| Sub-tasks, or permission to create them | The decision comment is written; the follow-up list marks the sub-tasks with "!". |
