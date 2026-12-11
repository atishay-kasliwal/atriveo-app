# Agent workflow

Dots and Muse read your Gmail and LinkedIn themselves and write first messages, replies and follow-ups. Atriveo keeps the record, and **nothing is sent until you approve it**: on this page, or in the agent's own chat. Then exactly what you approved goes out, including any edit you made. The agent sends it. For an email you can choose Atriveo instead, which sends it from your Gmail.

Agents also **pick today's jobs** for you (see [Today's picks](#todays-picks)), **find the people behind your jobs** (see [People for your jobs](#people-for-your-jobs)), **keep your loops** (see [Loops](#loops)) and **improve your resume bank** (see [Resume bank](#resume-bank)). You approve the list and apply yourself; only you finish a loop; only you change a resume bullet.

- Page: **apply.atriveo.com/agent-workflow** (the **Agents** tab)
- Code:
  - [scripts/agent-workflow.mjs](../scripts/agent-workflow.mjs): the tools, the page's data, the phone push and Atriveo's Gmail sender
  - [scripts/agent-picks.mjs](../scripts/agent-picks.mjs): today's picks (tools, the Picks widget's data, what Today shows)
  - [scripts/agent-loops.mjs](../scripts/agent-loops.mjs): the loop tools (the loops themselves are [scripts/loops.mjs](../scripts/loops.mjs), [loops.md](loops.md))
  - [scripts/agent-job-people.mjs](../scripts/agent-job-people.mjs): people for your jobs (tools, the widget's data, Remove / Undo)
  - [scripts/agent-bank.mjs](../scripts/agent-bank.mjs): the resume bank tools, the proposals and Use it / Not this (the save is [scripts/bank-draft.mjs](../scripts/bank-draft.mjs), [bank-page.md](bank-page.md))
  - [src/apply/AgentWorkflowPage.tsx](../src/apply/AgentWorkflowPage.tsx): the page; [src/apply/BankProposal.tsx](../src/apply/BankProposal.tsx): one proposed wording (also on the Bank page)
  - [functions/agent/[[path]].ts](../functions/agent/%5B%5Bpath%5D%5D.ts): the agents' own page (People & messages, First messages, Today's jobs, Loops, Bank)
- How agents connect: [agent-access.md](agent-access.md) (the MCP door, ChatGPT sign-in, the /agent page)

## What happens, step by step

Example: Priya, a recruiter, replies on LinkedIn asking for your resume.

1. Dots reads Priya's reply on LinkedIn.
2. Dots calls `find_person`. If Priya isn't in your Network yet, it calls `add_person` with her name, title, company, LinkedIn link and profile picture.
3. Dots calls `log_event` (`reply_received`) with her message word for word and when she sent it. It goes into Priya's Network history and the Activity list.
4. Dots writes the reply, picks the Software Engineer resume, and calls `ask_approval`.
5. The draft shows on the Agent workflow page, and your phone gets a push: "Dots drafted a reply to Priya Raman".
6. You approve in either of two places:
   - **In Dots' chat.** Dots shows you the whole message there, and you answer "yes send it", or ask for a change. Dots calls `record_chat_approval` with your words exactly and the final text.
   - **On the Agent workflow page.** You tap **Approve**, **Edit** then Approve, or **Skip**.
7. Dots calls `check_approval`. It gets `approved` with the exact text, sends that text on LinkedIn with the resume, and calls `mark_sent`. Atriveo refuses `mark_sent` if the text differs from what you approved.
8. Priya moves to **Waiting on them** until she replies (72 hours on LinkedIn, 7 days on Gmail).

## First messages

Example: you applied to Backend Engineer at Northwind Labs on Wed, Dec 9.

1. Dots calls `list_first_messages_due`. It returns:
   - the jobs you applied to in the last 7 days, each with the people Atriveo already knows at that company, how many were written to this week, and whether Atriveo built a resume for that job
   - people in your Network added in the last 14 days whom nobody has written to yet
2. Dots finds the recruiter on the posting or on LinkedIn, and adds them with `add_person` (never a guessed email address).
3. Dots picks the form:
   - an **email** when it has their address
   - otherwise a **LinkedIn invite note** (the note on a connection request, at most 200 characters), or a **LinkedIn message** if you are already connected
   - an invite sent without a note is logged with `log_event` `invite_sent`, and the first message follows once they accept
4. Dots writes it in your voice and calls `ask_approval` with `first_message: true` and `job_url`. For an email it attaches the job's resume (`job_resume: true`), or one it built (`custom_id`).
5. You approve it on this page or in Dots's chat, as with replies.
6. **Who sends it:**
   - LinkedIn: always the agent.
   - Email: **the agent, by default** (since Dec 10). Atriveo can send it from your Gmail instead (the send-only connection Network's "Write email" uses), when the agent asks for it (`send_by: atriveo`) or you pick it on the card. The job's own resume (`job_resume`) can only be sent by Atriveo.
   - Atriveo waits **60 seconds** after Approve, so **Undo** still works, then sends it. The agent is told "Atriveo sends it, do nothing", and `mark_sent` refuses it, so it never goes out twice.

Rules Atriveo enforces (not just tells the agent):

- **First means first.** If you and the person already wrote to each other, `ask_approval` refuses `first_message` and points to the follow-up flow. An invite note alone doesn't count as being in touch.
- **20 people per company per 7 days.** Waiting, approved and sent first messages all count.
- **Invite notes** stay within 200 characters (the limit without LinkedIn Premium). Raise it with `app_settings` `{_id: "agent_workflow", inviteNoteLimit: 300}` (100–1000).
- **A first email** needs their address and a subject.
- **Never mention Atriveo.** A message or subject that does is refused, also when you edit it on the page.
- **No daily limit** on drafts (the earlier 40 a day per agent is gone).

The `first_messages` prompt gives agents these steps in order.

## The page

The page is a set of **widgets**. Each widget is a short summary; clicking it opens a **pop-up** with the whole thing. Esc, the × or a click outside closes a pop-up.

Every widget has the same shape: the title with a count and one button; a line with a thin bar saying where you stand ("3 of 7 handled today", "1 of 15 applied today"); one amber card for what waits on you, which opens where you decide; then compact rows (a picture, a name over one line, one action such as **Review →**).

- **Header:** each agent with its picture, whether it is active, and "14 tool calls today · 3 saved" (conversations saved today). If an agent worked but saved nothing for 2 hours, the line turns amber ("nothing saved in 2 h: reminded"). One line under the title says how many messages wait for you and how many conversations were saved this week.
- **Picks:** "3 of 15 applied today · next batch 4:00 PM" with a bar. A batch waiting for you shows as one card ("Muse picked 10", when, logos), then **Open all N in Matching ↗** and one row per pick you have not applied to yet (logo, company, title, fit, **Open ↗**). Opening opens Matching in a new tab and approves a waiting batch; there is no separate Approve. **See all** and "✓ 3 applied today" open the pop-up. See [Today's picks](#todays-picks).
- **Loops:** first any loop an agent thinks is done, with the agent's reason and **Done** / **Not yet**; then loops an agent added from your chat, waiting for you to confirm; then your open loops, longest waiting first, with the agent's last note. A row opens it on the Loops page. See [Loops](#loops).
- **People for your jobs:** "4 of 7 jobs have people · 7 linked" with a bar. Jobs with nobody yet show as one amber card ("3 jobs have nobody yet", their logos); each job with people is a row (logo, company, the title and first names, their faces). A row, the card or **See all** opens the pop-up. See [People for your jobs](#people-for-your-jobs).
- **Resume bank** (wide): each wording Dots or Muse proposed, side by side: the entry, the score before → after, the new wording (the old one in its tooltip), the agent's reason, and **Use it** / **Not this**. The amber card, a row or **Review** opens the Resume bank pop-up: the cards side by side with the old wording struck through. **Open bank** goes to the Bank page, where the same cards show too. See [Resume bank](#resume-bank).
- **Your turn** (wide): one row per waiting draft (photo, channel, why, the text, "Dots drafted · Thu, Dec 10 · 2:12 PM"). A row, or **Review side by side**, opens the Your turn pop-up at that card.
- **Conversations:** the latest saved conversations, filterable All / With you / Gmail & LinkedIn. **Search all**, or a row, opens the conversation reader (see below).
- **Waiting on them:** people who got a message and haven't replied yet, with a bar for how much of the wait has passed.
- **People this week:** everyone the agents dealt with in 7 days, with how many conversations and drafts. A person opens their history.
- **Activity:** everything the agents and you did, filterable by agent. Clicking a draft's line opens its card; a loop's line opens the loop on the Loops page.

### Your turn pop-up

Four drafts side by side, oldest first. Each card shows:
- the person's photo (from Network) or their initials on their colour
- the agent's picture in the corner of the photo
- LinkedIn or Gmail, and why the draft exists
- the conversation so far, then the draft, marked "Dots drafted · Wed, Dec 9 · 10:44 AM"
- the resume to attach, if any
- on a first message: a **First message** label and a job strip ("Backend Engineer · Northwind Labs · Applied Wed, Dec 9 · 1 of 20 people here this week"); clicking it opens the posting
- on an invite note: a character counter (171 / 200); past the limit it turns red and Approve is blocked
- on an email: **Sent by** Atriveo or the agent. With Atriveo, the button reads **Approve & send** and the card counts down ("Atriveo sends it from your Gmail in 58 s") with Undo until it goes. Without Gmail connected, Atriveo is greyed out ("Connect Gmail first").
- if Atriveo couldn't send it, or Gmail didn't confirm it, a line saying so

It has three buttons:
- **Approve** turns the card green ("Dots sends exactly this on LinkedIn").
- **Edit** lets you change the text (and the subject, on Gmail) before approving.
- **Skip** means it is never sent.

A card approved in the agent's chat says **Approved in chat**, with what you told the agent ("You told Dots: 'yes send it'"). **Undo** works until the agent sends it. A filter above the cards: All / First messages / Replies & follow-ups, with counts. With more than four drafts, **Next →** moves to the next four. A card stays in place after you decide, so you can undo. **Approve these N** ("Approve both" for two) lives only here, where every card can be read first; it approves the open drafts on the page you are looking at (up to four), as if you tapped Approve on each, with your edits. Drafts on the next page wait for you. Each one can still be undone until it is sent.

### Conversation reader

Three columns:
- **Left:** search over titles, summaries, every message and company names, plus the All / With you / Gmail & LinkedIn filter.
- **Middle:** who saved it, the title and summary, then every message word for word, grouped by day. A draft waiting on this conversation shows inline with Approve / Edit / Skip (Edit opens it in Your turn).
- **Right:** what it is linked to: people (open their history), jobs (open the posting), companies, resumes, drafts, and other conversations about the same person.

The last 500 messages are shown; older ones are counted ("N earlier messages").

### A person's history

Clicking a person anywhere opens a pop-up with everything: messages both ways, notes, drafts (waiting, skipped, replaced) and what each agent did, oldest first, with dates. Their saved conversations sit in a row at the top; one opens the reader.

### Rules

- **Every time shown carries its date**, e.g. "Wed, Dec 9 · 10:44 AM" (New York time).
- The page uses the full width of the screen (24 px from each edge, like the header). It never scrolls; widgets and pop-ups scroll inside. Below 1180 px the widgets go two across (each spans 6 of 12 columns), below 900 px one under another (then the page scrolls, as on the phone).
- Flat colours, no gradients.

### Adding a widget

The widgets are a list in `src/apply/AgentWorkflowPage.tsx`:

```ts
const WIDGETS = [
  { id: "turn", cols: 6 },
  { id: "picks", cols: 3 },
  { id: "loops", cols: 3 },
  { id: "bank", cols: 6 },
  { id: "conversations", cols: 3 },
  { id: "activity", cols: 3, tall: true },
  { id: "jobPeople", cols: 3 },
  ...
];
```

To add one (say, today's interviews):
1. Add its id to `WidgetId` and a line to `WIDGETS`. `cols` is how many of the 12 columns it spans (a row should add up to 12); `tall: true` makes it two rows high, and the boxes beside it fill in. The order of the list is the order on the page.
2. Add its body to the `widget` record in the page: a header (`aw-w-head`) and a list that scrolls inside.
3. If it needs data, add it to `workflowBoard` in `scripts/agent-workflow.mjs` (the page loads it in one call) and to `WfBoard` in `src/apply/agentWorkflow.ts`.
4. If clicking it should open more, use the `Popup` component.

## Today's picks

Dots or Muse picks which of today's jobs to apply to: **a batch of up to 10 about every 3 hours**. You approve each batch, then apply yourself. **Agents never apply.**

1. The agent calls `list_todays_jobs` (from your scheduled task every 3 hours, or when you ask). It returns exactly what Today shows, in Today's order:
   - jobs ready to submit, to approve, to fill, and On LinkedIn
   - not jobs you already applied to or dismissed, and not jobs already decided in an approved batch today (`left_out_already_decided` counts them), so each batch is new jobs
   - jobs in a batch still waiting for you are marked "in a batch waiting for the user (Dots)"
   - each with fit, resume ready or not, Resume match (or `resume_match_stale` when the saved score is for an older PDF), where, when posted, and Easy Apply
   - the daily goal (`app_settings` `{_id: "agent_workflow", dailyPicks}`, default 15, at most 40), how many it picked today, and `batch`: `size` 10, `every_hours` 3, `last_at`, `next_due_at` and `due`. When a batch is not due yet, `next` says when it is.
2. It calls `pick_todays_jobs` with up to 10 picks, each with a short reason ("Backend, fit 88, resume ready, NYC"), and optionally jobs it thinks you should skip, each with a reason. Every id must be on Today. A new batch replaces one still waiting.
3. You approve it in one of two places:
   - **The Agents page, by opening it (Dec 11):** there is no Approve button. **Open all N in Matching ↗** (in the box or the pop-up) opens the jobs in Matching and approves the batch; opening one job (a row, or **Open in Matching ↗** on its card) approves it too. In the pop-up (**See all**), each card shows the job, fit, the agent's reason and where; **Leave out** takes a job out first (**Put back** undoes it), and a batch is approved without the jobs left out. **Not now** passes on the whole batch. **Undo** works for the rest of the day, unless a newer batch is waiting.
   - **The agent's own chat:** the agent shows you the same batch. When you say yes (or "yes, but not Wayne"), it calls `record_picks_approval` with your words exactly and the jobs you left out. The pop-up shows "Approved in chat" with your words.
4. **On Today:**
   - approved picks come first (after "Later"), in the agent's order, tagged "Picked by Muse" with the reason under the title
   - approved skips are hidden behind **Skipped by agents N** at the bottom. Nothing is dismissed or deleted; click it to see them, tagged "Muse suggested skipping"
5. **Applying from a pick.** **Open all N in Matching ↗** (in the box, on the approved batch, and under each approved batch on Today) opens every pick you have not applied to yet in **its own tab**, so you apply in one tab after another. A browser lets one click open only one tab unless pop-ups are allowed for the site; when it blocks some, the button says so and how to allow them (the blocked pop-up icon in the address bar → Always allow), then the same click opens them all. One pick (a row in the box, **Open in Matching ↗** on its card, **Open ↗** on Today's tab) opens in a new tab too. Each opens **Matching** on that job (`/job-matching?job=<posting>&from=picks`): its resume, fit and **Apply**, with "Picked by Muse · reason" under the title. The saved Matching filters are set aside for it. A job that has left Matching (applied, closed, company hidden) says so instead of showing another one. **Posting ↗** opens the posting itself.
6. **Applied picks are done.** Once you apply (Matching's "I applied", Today's Mark applied, or an application marked applied), the pick shows "✓ Applied · Thu, Dec 10 · 4:05 PM" in green, is greyed and moves to the end; it leaves the box's rows and counts toward "3 of 15 applied today". A waiting batch shows what you already applied to the same way.
7. **The pop-up's tabs:**
   - **Waiting · N** (or **Latest batch**): the batch as cards, as above
   - **Today · N**: every batch today, newest first, one row per job with Apply → or ✓ Applied
   - **History**: the last 14 days, one line per day ("2 of 5 applied · 2 batches" with a bar); open a day to see each batch, who picked it, whether you approved it, and which jobs you applied to

Picks are per day, New York time. Tomorrow starts empty; History keeps the rest.

On the /agent page, Dots uses **Today's jobs** (/agent/jobs): today's jobs with **Pick** / **Skip** and a reason for each, and **Your list today** with **The user approved it in my chat**.

## People for your jobs

Example: Muse picked *Backend Engineer · Northwind Labs* and you approved the batch.

1. Dots calls `list_jobs_needing_people`. It returns the picks you approved in the last 3 days and the jobs you applied to in the last 7, jobs with nobody linked first. A pick you then applied to is one job. Each job comes with who is linked already and the people in your Network who work at that company (`people_you_know_there`).
2. Dots finds Priya Raman (Recruiter, named on the posting) and Sam Lee (Engineering Manager, on LinkedIn), and adds them with `add_person` (LinkedIn link and picture).
3. Dots calls `link_person_to_job` for each, with one line on who they are for this job ("Recruiter named on the posting").
4. The Agents page shows them under the job, with their photo, that line, who linked them and when, and a **LinkedIn ↗** button. Priya's Network history gets "Linked to Backend Engineer · Northwind Labs by Dots: Recruiter named on the posting", and Activity says so.
5. To write to Priya, Dots uses [First messages](#first-messages) as before: you approve every message. Her row then shows **Draft waiting**, **Approved** or **Messaged**; the chip opens the draft.

Linking sends nothing, so agents link **without asking you**. Rules Atriveo enforces:

- **Only your recent jobs.** A job must be an approved pick of the last 3 days (not one you removed from the batch) or an application of the last 7 days.
- **Reachable people only.** The person needs a LinkedIn link or an email in Network.
- **5 people per job.** Linking the same person again changes nothing.
- **Remove is final for agents.** The × on a person takes them off that job; an agent asking to link them to it again is refused (`removed_by_user`). **Undo** shows for a day.

### The pop-up

One card per job (newest first), side by side: the logo, title and company, "Picked by Muse · Fri, Dec 11 · 1:30 PM · Applied Fri, Dec 11 · 5:00 PM", how many of 5 are linked, then each person (photo with the agent's mark, name and role, the line, who linked them and when, **LinkedIn ↗** or **Email**, the draft chip, ×), and **Posting ↗** with the pick's reason. Filter: All / Nobody yet / With people. A person's name opens their whole history.

On the /agent page, Dots uses **People for jobs** (/agent/job-people): the jobs with who is linked and who the user knows there, and a **Link a person to this job** form (person id and who they are).

## Loops

Loops are the things you said you would do (message someone, follow up, apply, prepare): Atriveo reminds you until you tap Done ([loops.md](loops.md)). Dots and Muse help keep them. **Only you finish a loop.**

1. **Adding one.** You tell Muse in its chat "remind me to ask Priya at Northwind for a referral". Muse calls `add_loop` with your words exactly and its reading (summary, tasks, and company, role and person only if you said them). It skips your Mac and waits under **Needs review** on the Loops page, like a thought Codex read, and nothing reminds you until you **Confirm** it there. The Loops page shows "What you told Muse" and "Added by Muse from your chat". The same words from the same agent are the same loop, so a retry never adds a second one.
2. **Progress.** When an agent does something a loop is about (it sent Sarah the message), it adds a one-line note with `update_loop`. The note shows in the loop's Activity and under the loop on the Agents page.
3. **Done?** When a loop, or one task of it, looks done, the agent calls `update_loop` with `propose_done` and why ("Priya replied on Dec 10"). The loop stays open and keeps reminding you. On the Agents page and at the top of the loop on the Loops page: "Dots thinks this is done: …" with **Done** and **Not yet**.
   - **Done** finishes the loop (or just that task) as if you had ticked it, and the story says "Completed (Dots suggested it)".
   - **Not yet** clears the suggestion; the loop carries on.
   - Ticking that task, Done, or Dismiss on the Loops page also answers it. A newer suggestion replaces an older one.

On the /agent page, Dots uses **Loops** (/agent/loops): the open loops with their tasks, next reminder and last note, each with **Add a note** and **Looks done**; loops waiting for you to confirm; and **Add a loop**.

Loops belong to a signed-in user. The agents act for the user the reminders go to (`PUSH_EVENT_USER_ID`, or `LOOPS_AGENT_USER` if set), and otherwise for whoever captured the latest thought.

## Resume bank

Dots and Muse help make your resume bullets stronger. They never change a bullet themselves and never invent a number, result or skill: they ask you, keep what you say, and propose a wording. **Only you change the bank.**

1. **What's weak.** The agent calls `list_bank_gaps` (optionally for one track). It returns:
   - wordings scored under 9 of 10, with what each lacks (the bank's note, e.g. "How many abusive requests did the gateway block?"), the entry's fact, your facts, and the tracks that print it
   - skill gaps: skills that at least 15% of a track's recent postings ask for and no live wording on that track names, with the entries whose facts already show the skill (from the open source page's demand counts)
   - the agent's own proposals and what you decided, and the action verbs still free
   - only wordings a resume can print: an entry hidden from automatic picks (`visibility: {default: false}`, how bank v43 soft-retired AC-008, AC-010 and others) counts only on the tracks whose approved set pins it. Asked about one anyway, `propose_bullet` still works and says `used_by_resumes: false`, so the agent tells you no resume prints it today.
2. **Your facts.** The agent asks you in its chat for the missing number ("about 2,000 a day"). It keeps your answer, word for word, with `record_fact`. It shows under **Fact behind it** on the Bank page, like a fact you typed there. The same words again are kept once.
3. **A proposal.** The agent writes a wording from the facts only and calls `propose_bullet` with its rubric score. It is refused when it breaks a resume builder rule or states a number no fact gives (`rules`), or names a skill the entry's facts don't show (`not_in_facts`). A newer proposal for the same wording replaces the agent's older one.
4. **You decide**, on the Agents page (Resume bank box) or the Bank page (**From your agents**, above Needs your input):
   - **Use it** saves it exactly like **Use this wording** on the Bank page: the builder's reword save, the rules and the number check again, then the score. At 9+ the bank's note clears. Every resume built after that uses it.
   - **Not this** drops it. Nothing changes.
   - If the wording changed since the proposal (you edited it), Use it is refused: ask the agent to propose again.

On the /agent page, Dots uses **Bank** (/agent/bank): what could be better (each weak wording with **Keep the user's fact** and **Propose a wording**, with the five rubric scores), the skill gaps, and its proposals.

## Tools (MCP door and /agent page)

| Tool | Changes anything? | What it does |
|---|---|---|
| `find_person` | No | Look up by name, LinkedIn link, email or person_id. Returns up to 10, each with recent contacts and any draft waiting. |
| `add_person` | Adds or fills in a Network person | The same LinkedIn link, email or name finds the person already there and only fills blanks. `photo_url` (https://media.licdn.com/ only) is saved as their photo. |
| `log_event` | Network history and Activity | `reply_received`, `message_sent` (something you sent yourself), `invite_sent` (a connection request without a note), `connection_accepted`, `no_reply_yet`, `note`. The same event logged again within 3 days is kept once. |
| `list_follow_ups_due` | No | Network's reminders (they replied, follow-up due, gone quiet, outreach check-ins), with any draft already written. |
| `list_first_messages_due` | No | Jobs you applied to in the last 7 days (people known there, how many written to this week, whether the job's resume is built) and new Network people nobody has written to. |
| `ask_approval` | Adds a draft | The message, `why`, the channel, `form` (invite, message, email), optionally their last message, a subject (Gmail) and a resume (`track`, `custom_id` or `job_resume`). For a first message, `first_message: true` and `job_url`. `send_by` (email only): `agent` (default) or `atriveo`. A newer draft for the same person replaces the older one; the same text again returns the draft already waiting. |
| `record_chat_approval` | Draft → approved (in chat) | You approved it in the agent's own chat. `user_words` is your reply word for word, and `text` / `subject` carry a change you asked for there; `send_by` picks who sends an email. Only the agent's own pending drafts. The page shows "Approved in chat" with your words, and you can still undo it there until it is sent. Your words never go into the call log. |
| `check_approval` | No | One draft's status, or all of the agent's approved drafts not yet sent that the agent sends (not the ones Atriveo sends). Returns the text **you** approved and `send_by`. |
| `mark_sent` | Draft → sent; Network history | Only for an approved draft the agent sends, and only if `sent_text` matches the approved text (spacing aside). |

Picking today's jobs:

| Tool | Changes anything? | What it does |
|---|---|---|
| `list_todays_jobs` | No | Today's jobs in Today's order. `track?` (swe, ai, ds, da, fde), `query?` (company or title), `limit` (1–150, default 60). |
| `pick_todays_jobs` | Adds a pick list | `picks` (1–10, each `job_id` and `why`), `skips?` (up to 60), `note?`. Every id must be on Today, once. Replaces this agent's earlier list still waiting today. |
| `check_picks` | No | The agent's list: waiting, approved (with what you left out) or skipped. |
| `record_picks_approval` | List → approved (in chat) | `pick_list_id`, `user_words` (your reply word for word), `drop?` (job ids you left out). Only the agent's own waiting list. Your words never go into the call log. |

Loops:

| Tool | Changes anything? | What it does |
|---|---|---|
| `list_loops` | No | Your loops: `show` open (default), to_confirm, waiting, done or all (never dismissed); `query?`; `limit` (1–100, default 30). Each with its tasks, next reminder, last note and any suggested done. |
| `add_loop` | Adds a loop to confirm | `user_words` (your words, exactly), `summary`, `tasks` (1–8), and `company?`, `position?`, `person?`, `action_type?`, `context?`, `deadline?`, `reminder_hours?`. Waits for you to confirm. |
| `update_loop` | A note, or a suggested done | `loop_id`, and `note`, or `propose_done` with `why` (and `task_id` for one task). Only open loops. Never finishes one. |

People for your jobs:

| Tool | Changes anything? | What it does |
|---|---|---|
| `list_jobs_needing_people` | No | Approved picks of the last 3 days and applications of the last 7. `show` missing (default: nobody linked) or all, `query?`, `limit` (1–80, default 30). Each job: who is linked, `people_you_know_there`, `slots_left`, and `removed_by_user`. |
| `link_person_to_job` | Adds a link; Network history and Activity | `job_id` (or the posting link), `person_id`, `why`. Needs their LinkedIn link or email. At most 5 a job; the same person again changes nothing. Returns `job_url` for `ask_approval`. |

The resume bank:

| Tool | Changes anything? | What it does |
|---|---|---|
| `list_bank_gaps` | No | `track?` (swe, ai, ds, da, fde). Weak wordings (under 9) with what they lack, skill gaps, the agent's proposals and the free verbs. |
| `record_fact` | Adds your fact to an entry | `ac_id`, `user_words` (your words, exactly), `facet?`. Kept once; shown on the Bank page. |
| `propose_bullet` | Adds a proposal | `ac_id`, `facet?`, `text`, `why`, `score {impact 0-3, specificity 0-2, credibility 0-2, clarity 0-2, relevance 0-1}`, `skill?`. Checked against the builder's rules and the facts. Waits for you; never changes the bank. |

An agent sees only its own drafts and lists. The `follow_up_conversations` and `first_messages` prompts give agents the steps in order.

### Errors

| `error` | When | What the agent does |
|---|---|---|
| `bad_request` | A wrong argument, a reply without text, a subject on LinkedIn, a date in the future, a pick that isn't on Today | Fix it and call again |
| `not_found` | No such person, or not this agent's draft | Find the person / use its own draft id |
| `missing` | The resume to attach isn't on the server | Send nothing, tell the user |
| `not_approved` | `mark_sent` on a draft that isn't approved | Send nothing; tell the user at once if it already sent it |
| `rules` | A proposed wording breaks a builder rule (verb, length, a verb used elsewhere) or states a number no fact gives | Fix the wording, or ask the user for the number and `record_fact` it |
| `not_in_facts` | `propose_bullet` with a skill the entry's facts don't show | Ask the user whether and where they used it; `record_fact` first |
| `full` | `link_person_to_job` on a job that already has 5 people | Don't link more; tell the user who is linked |
| `removed_by_user` | `link_person_to_job` for someone you took off that job | Never link them to it again; look for someone else |
| `not_open` | `update_loop` on a loop that is done or dismissed, or a suggested done on one you haven't confirmed yet | Call `list_loops` |
| `not_pending` | `record_chat_approval` (or `record_picks_approval`) on a draft or list that was skipped, replaced or sent | Do what `next` says |
| `text_mismatch` | What was sent isn't what you approved | Send nothing more; tell the user exactly what it sent |
| `already_in_touch` | `first_message` for someone you already wrote with | Use the follow-up flow |
| `company_limit` | 20 people at that company already got a first message this week | Skip the company until next week; tell the user |
| `too_long` | An invite note over the limit | Shorten it |
| `mentions_atriveo` | The message or subject mentions Atriveo | Rewrite it without Atriveo |
| `no_email` | An email for someone with no address in Atriveo | Add it if public, or write on LinkedIn |
| `gmail_not_connected` | Atriveo should send, but Gmail isn't connected | Send it yourself (`send_by: agent`), or tell the user |
| `atriveo_sends` | `mark_sent` on an email Atriveo sends | Don't send it; tell the user at once if it already went |

## Agents in a browser (Dots)

On https://apply.atriveo.com/agent, Dots uses **People & messages**:

- **Approved, ready to send:**
  - each approved message with its exact text and the resume to download
  - an **I sent exactly this** button, which calls `mark_sent`
- **Find a person**, **Who needs a message**, and **Add a person**
- **First messages** (/agent/first): the jobs applied to this week with people known there and the weekly count, and new people nobody wrote to. Opening a person from a job fills in the job link and ticks **First message**. The draft form has the form (invite, message, email) and **Who sends an approved email**.
- **A person's page:**
  - their last contacts
  - **Log what happened**, with the date and time as shown in Gmail or LinkedIn, e.g. `2026-12-09 10:44 AM` in New York time
  - **Draft a message for the user to approve**
- **Conversations** (/agent/conversations): save every conversation word for word; see [agent-conversations.md](agent-conversations.md#on-the-agent-page-dots). A person's page and a draft's page link to the form with that person (and draft) filled in.
- **A draft's page:** its status. "Waiting for the user. Do not send it." stays until you decide. While it waits, Dots can press **The user approved it in my chat**, with your words exactly and the final text.

## Data

- Mongo `agent_drafts`:
  ```
  {_id: "dr_…", agent, personId, channel, form, kind: first | reply, text, why, subject, theirMessage, theirMessageAt, attach,
   company, job?: {url, title, company, appliedAt}, sendBy: agent | atriveo,
   status: pending | approved | skipped | sent | replaced, createdAt, decidedAt, finalText?, finalSubject?, edited?, sentAt?,
   sendAfter?, sendClaim?, sendError?, sentBy?, messageId?, uncertain?}
  ```
- Mongo `agent_picks`:
  ```
  {_id: "pk_…", day: "2026-12-10", agent, status: pending | approved | skipped | replaced, note,
   picks: [{id, kind, company, title, location, track, score, url, why}], skips: [same],
   createdAt, decidedAt?, approvedVia?: page | chat, userWords?, dropped?: [ids]}
  ```
- Loops: `captures` gets `inputType: "AGENT"`, `addedBy`, `lastNote {agent, text, at}` and `proposedDone {agent, why, taskId, at}`; `capture_events` gets `agent_note`, `done_proposed`, `done_declined`, and `suggestedBy` on `task_done` / `completed`.
- Mongo `bank_proposals`:
  ```
  {_id: "bp_…", agent, acId, facet, role, employer, oldText, oldScore, text, why, parts, strength, skill?,
   status: pending | using | approved | skipped | replaced, createdAt, decidedAt?}
  ```
- Your facts from an agent: `bank_overlay` `{_id: "fact:<AC>:<hash>", type: "fact", ac_id, facet, text, source: "chat", agent}`, exported to the entry's `user_facts` like a fact typed on the Bank page.
- Mongo `job_people`:
  ```
  {_id: "jp_<hash of job and person>", jobId, jobUrls: [posting links], title, company, from: [pick, applied], personId, why, agent,
   createdAt, removedAt: null | time, removedBy?: "you"}
  ```
- Mongo `agent_events` (Activity): `{_id: "ev_…", at, agent ("you" for your taps), kind, personId, channel, draftId?, text}`.
- Network: replies, sent messages and notes go into `network_people.history`, so Network, follow-up reminders and "last contact" see them.
- A note no longer hides a reply that is still waiting for an answer: the reply reminder looks at the last reply or message, not at notes.
- **Atriveo's sender** (`startAgentSender`, every 10 s in the dashboard server) sends approved emails whose 60 s are over. Each is claimed first (`sendClaim`), so Undo, a retry or a second server can never send it twice.
  - Gmail refused it: nothing went out. The draft goes back to the agent to send (the job's own resume: it is skipped instead), and the card says why.
  - Gmail didn't confirm it, or the server stopped mid-send (a claim older than 5 minutes): it is marked sent with a note to check Sent, and **never retried**.
- The call log (`agent_calls`) keeps only the length of message text, never the text.

## Phone

Each new draft is pushed once to the Atriveo app on your phone: "Dots drafted a reply to Priya Raman". Tapping it opens the page. Only drafts from the last 6 hours are pushed, so turning push on never floods the phone. This uses the existing Web Push setup (`PUSH_EVENT_USER_ID`, VAPID).

## Console routes (behind the dashboard token)

- `GET /agent-workflow`: `{drafts, waiting, activity, agents, gmail}`. Drafts are every pending one, plus those decided in the last 24 hours.
- `GET /agent-workflow`: also carries `conversations` (`week`, 12 `recent`), `peopleWeek` and `saving` (per agent: tool calls today, saved today, last save, reminded).
- `GET /agent-workflow/person?id=`: one person's whole history (the pop-up), with their conversations.
- `GET /agent-workflow/conversations?q=&with=&agent=&person=`: up to 80 conversations, newest first. `with` is `user` or `others`.
- `GET /agent-workflow/conversation?id=`: one conversation word for word (last 500 messages) with its links. A deleted one answers 400 "That conversation is gone. Reload the page."
- `GET /agent-workflow`: also carries `picks` (`goal`, `day`, `pending`, `approved`, `today` with `applied` per job, and `batch`: `size`, `hours`, `lastAt`, `nextAt`, `due`).
- `GET /agent-workflow/picks/history`: the last 14 days of batches (`{history: [{day, lists, picked, applied}]}`, newest first; each pick has `applied` / `appliedAt`).
- `GET /agent-workflow/picks`: today's approved picks and skips for Today (`{day, picks: [{id, agent, why}], skips}`).
- `POST /agent-workflow/picks`: `{id, action: approve | skip | undo, drop?}`.
- `POST /api/loops/<id>/not-done` (the Loops API, your sign-in): Not yet on an agent's suggestion. Done is the Loops API's usual `/done`.
- `GET /agent-workflow`: also carries `bank` (`pending`, `decided` today). `GET /agent-workflow/bank`: the same, for the Bank page.
- `POST /agent-workflow/bank`: `{id, action: use | skip}`. Use it runs the Bank page's save; a refusal answers 400 "Not used: …" and the proposal stays.
- `GET /agent-workflow`: also carries `jobPeople` (`jobs` newest first, each with `picked`, `appliedAt` and `people`: `{linkId, why, agent, at, removed, person, linkedin, email, draft}`; plus `withPeople`, `people`, `perJob`, `pickDays`, `appliedDays`). A removed link shows for a day, for Undo.
- `POST /agent-workflow/job-people`: `{id, action: remove | undo}`.
- `POST /agent-workflow/decide`: `{id, action: approve | skip | undo, text?, subject?, sendBy?}`. A sent draft can't be undone, nor one Atriveo is sending right now. A replaced draft can't be approved.

## Not yet

- A real run with Dots, and Atriveo sending from Gmail on Oracle, are not checked yet.

## Tests

`npm run test:agent`:

- `tests/agent/workflow.test.mjs`:
  - the whole flow over the MCP door and the console routes
  - skip, undo and replacement
  - follow-ups due
  - photo safety
  - the phone push
  - first messages: who to write to, invite notes, the per-company limit, a first email Atriveo sends after the undo window
  - Atriveo sending: Gmail not connected, refused, unconfirmed
  - the history pop-up
- `tests/agent/picks.test.mjs`: today's picks: what the list holds, picking, replacing, approving on the page (with jobs left out) and in chat, undo, skips on Today, the applied count, batches of 10 every 3 hours (decided jobs leave the list), history, and wrong ids.
- `tests/agent/loops.test.mjs`: loops: the open list, adding from the user's words (once, waiting to be confirmed), notes, a suggested done answered with Not yet and then Done, wrong ids and states, and no user yet.
- `tests/agent/bank.test.mjs`: the resume bank: weak wordings and what they lack, keeping your fact once, a proposal refused for an invented number or a skill not in the facts, replacing, Use it (the wording and score change, the note clears), Not this, a changed wording refused, and skill gaps.
- `tests/agent/job-people.test.mjs`: people for your jobs: which picks and applications count (removed, waiting and old picks don't; a picked job you applied to is one job), linking (once, into Network history and Activity), the rules (no contact, unknown job, 5 a job, removed by you), the page's data, a draft on a linked person, and Remove / Undo.
- `tests/agent/web.test.mjs`: People & messages, First messages, Today's jobs, People for jobs, Loops and Bank on the /agent page, with dates shown.
