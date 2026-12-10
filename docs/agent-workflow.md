# Agent workflow

Dots and Muse read your Gmail and LinkedIn themselves and write first messages, replies and follow-ups. Atriveo keeps the record, and **nothing is sent until you approve it**: on this page, or in the agent's own chat. Then exactly what you approved goes out, including any edit you made: the agent sends it, or, for an email, Atriveo sends it from your Gmail.

- Page: **apply.atriveo.com/agent-workflow** (the **Agents** tab)
- Code:
  - [scripts/agent-workflow.mjs](../scripts/agent-workflow.mjs): the tools, the page's data, the phone push and Atriveo's Gmail sender
  - [src/apply/AgentWorkflowPage.tsx](../src/apply/AgentWorkflowPage.tsx): the page
  - [functions/agent/[[path]].ts](../functions/agent/%5B%5Bpath%5D%5D.ts): the agents' own page (People & messages, First messages)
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
   - Email: Atriveo, from your Gmail (the send-only connection Network's "Write email" uses), or the agent. A first email defaults to Atriveo when Gmail is connected. The job's own resume can only be sent by Atriveo.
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

- **Header:** each agent with its picture, whether it is active, and "14 tool calls today · 3 saved" (conversations saved today). If an agent worked but saved nothing for 2 hours, the line turns amber ("nothing saved in 2 h: reminded"). One line under the title says how many messages wait for you and how many conversations were saved this week.
- **Your turn** (wide): one row per waiting draft (photo, channel, why, the text, "Dots drafted · Thu, Dec 10 · 2:12 PM"). A row, or **Review side by side**, opens the Your turn pop-up at that card.
- **Conversations:** the latest saved conversations, filterable All / With you / Gmail & LinkedIn. **Search all**, or a row, opens the conversation reader (see below).
- **Waiting on them:** people who got a message and haven't replied yet, with a bar for how much of the wait has passed.
- **People this week:** everyone the agents dealt with in 7 days, with how many conversations and drafts. A person opens their history.
- **Activity:** everything the agents and you did, filterable by agent. Clicking a draft's line opens its card.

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

A card approved in the agent's chat says **Approved in chat**, with what you told the agent ("You told Dots: 'yes send it'"). **Undo** works until the agent sends it. A filter above the cards: All / First messages / Replies & follow-ups, with counts. With more than four drafts, **Next →** moves to the next four. A card stays in place after you decide, so you can undo. **Approve all** lives only here, where every card can be read first; it approves every open card in the pop-up.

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
- The page itself never scrolls; widgets and pop-ups scroll inside. Below 1180 px the widgets go two across, below 900 px one under another (then the page scrolls, as on the phone).
- Flat colours, no gradients.

### Adding a widget

The widgets are a list in `src/apply/AgentWorkflowPage.tsx`:

```ts
const WIDGETS = [
  { id: "turn", title: "Your turn", size: "wide" },
  { id: "conversations", title: "Conversations", size: "half" },
  ...
];
```

To add one (say, today's jobs):
1. Add its id to `WidgetId` and a line to `WIDGETS`. `size` is `wide` (7 of 12 columns), `half` (5), `third` (4) or `full` (all 12); a row should add up to 12; the order of the list is the order on the page.
2. Add its body to the `widget` record in the page: a header (`aw-w-head`) and a list that scrolls inside.
3. If it needs data, add it to `workflowBoard` in `scripts/agent-workflow.mjs` (the page loads it in one call) and to `WfBoard` in `src/apply/agentWorkflow.ts`.
4. If clicking it should open more, use the `Popup` component.

## Tools (MCP door and /agent page)

| Tool | Changes anything? | What it does |
|---|---|---|
| `find_person` | No | Look up by name, LinkedIn link, email or person_id. Returns up to 10, each with recent contacts and any draft waiting. |
| `add_person` | Adds or fills in a Network person | The same LinkedIn link, email or name finds the person already there and only fills blanks. `photo_url` (https://media.licdn.com/ only) is saved as their photo. |
| `log_event` | Network history and Activity | `reply_received`, `message_sent` (something you sent yourself), `invite_sent` (a connection request without a note), `connection_accepted`, `no_reply_yet`, `note`. The same event logged again within 3 days is kept once. |
| `list_follow_ups_due` | No | Network's reminders (they replied, follow-up due, gone quiet, outreach check-ins), with any draft already written. |
| `list_first_messages_due` | No | Jobs you applied to in the last 7 days (people known there, how many written to this week, whether the job's resume is built) and new Network people nobody has written to. |
| `ask_approval` | Adds a draft | The message, `why`, the channel, `form` (invite, message, email), optionally their last message, a subject (Gmail) and a resume (`track`, `custom_id` or `job_resume`). For a first message, `first_message: true` and `job_url`. `send_by` (email only): `atriveo` or `agent`. A newer draft for the same person replaces the older one; the same text again returns the draft already waiting. |
| `record_chat_approval` | Draft → approved (in chat) | You approved it in the agent's own chat. `user_words` is your reply word for word, and `text` / `subject` carry a change you asked for there; `send_by` picks who sends an email. Only the agent's own pending drafts. The page shows "Approved in chat" with your words, and you can still undo it there until it is sent. Your words never go into the call log. |
| `check_approval` | No | One draft's status, or all of the agent's approved drafts not yet sent that the agent sends (not the ones Atriveo sends). Returns the text **you** approved and `send_by`. |
| `mark_sent` | Draft → sent; Network history | Only for an approved draft the agent sends, and only if `sent_text` matches the approved text (spacing aside). |

An agent sees only its own drafts. The `follow_up_conversations` and `first_messages` prompts give agents the steps in order.

### Errors

| `error` | When | What the agent does |
|---|---|---|
| `bad_request` | A wrong argument, a reply without text, a subject on LinkedIn, a date in the future | Fix it and call again |
| `not_found` | No such person, or not this agent's draft | Find the person / use its own draft id |
| `missing` | The resume to attach isn't on the server | Send nothing, tell the user |
| `not_approved` | `mark_sent` on a draft that isn't approved | Send nothing; tell the user at once if it already sent it |
| `not_pending` | `record_chat_approval` on a draft that was skipped, replaced or sent | Do what `next` says |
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
- `POST /agent-workflow/decide`: `{id, action: approve | skip | undo, text?, subject?, sendBy?}`. A sent draft can't be undone, nor one Atriveo is sending right now. A replaced draft can't be approved.

## Not yet

- Picking today's jobs, loops and the resume bank (the other agent tasks).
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
- `tests/agent/web.test.mjs`: People & messages and First messages on the /agent page, with dates shown.
