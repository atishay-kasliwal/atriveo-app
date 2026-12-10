# Agent workflow

Dots and Muse read your Gmail and LinkedIn themselves and write the replies and follow-ups. Atriveo keeps the record, and **nothing is sent until you approve it**: on this page, or in the agent's own chat. Then the agent sends exactly what you approved, including any edit you made.

- Page: **apply.atriveo.com/agent-workflow** (the **Agents** tab)
- Code:
  - [scripts/agent-workflow.mjs](../scripts/agent-workflow.mjs): the tools, the page's data and the phone push
  - [src/apply/AgentWorkflowPage.tsx](../src/apply/AgentWorkflowPage.tsx): the page
  - [functions/agent/[[path]].ts](../functions/agent/%5B%5Bpath%5D%5D.ts): the agents' own page (People & messages)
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

## The page

- **Header:** each agent with its picture and when it was last active. One line says how many messages wait for you.
- **Your turn:** four drafts side by side, oldest first. Each card shows:
  - the person's photo (from Network) or their initials on their colour
  - the agent's picture in the corner of the photo
  - LinkedIn or Gmail, and why the draft exists
  - the conversation so far, then the draft, marked "Dots drafted · Wed, Dec 9 · 10:44 AM"
  - the resume to attach, if any

  It has three buttons:
  - **Approve** turns the card green ("Dots sends exactly this on LinkedIn").
  - **Edit** lets you change the text (and the subject, on Gmail) before approving.
  - **Skip** means it is never sent.

  A card approved in the agent's chat says **Approved in chat**, with what you told the agent ("You told Dots: 'yes send it'"). **Undo** works until the agent sends it. **Approve all** approves every open card on the page. With more than four drafts, **Next →** moves to the next four. A card stays in place after you decide, so you can undo.
- **Waiting on them:** people who got a message and haven't replied yet, with a bar for how much of the wait has passed.
- **Activity:** everything the agents and you did, grouped by day, filterable by agent. Clicking a draft's line opens its card.
- **Every time shown carries its date**, e.g. "Wed, Dec 9 · 10:44 AM" (New York time).
- The page itself never scrolls; cards, the list and the feed scroll inside. Below 1280 px wide the cards go two by two, and on a phone one under another.

## Tools (MCP door and /agent page)

| Tool | Changes anything? | What it does |
|---|---|---|
| `find_person` | No | Look up by name, LinkedIn link, email or person_id. Returns up to 10, each with recent contacts and any draft waiting. |
| `add_person` | Adds or fills in a Network person | The same LinkedIn link, email or name finds the person already there and only fills blanks. `photo_url` (https://media.licdn.com/ only) is saved as their photo. |
| `log_event` | Network history and Activity | `reply_received`, `message_sent` (something you sent yourself), `connection_accepted`, `no_reply_yet`, `note`. The same event logged again within 3 days is kept once. |
| `list_follow_ups_due` | No | Network's reminders (they replied, follow-up due, gone quiet, outreach check-ins), with any draft already written. |
| `ask_approval` | Adds a draft | The message, `why`, the channel, optionally their last message, a subject (Gmail) and a resume (`track` or `custom_id`). A newer draft for the same person replaces the older one. At most 40 per agent per day. |
| `record_chat_approval` | Draft → approved (in chat) | You approved it in the agent's own chat. `user_words` is your reply word for word, and `text` / `subject` carry a change you asked for there. Only the agent's own pending drafts. The page shows "Approved in chat" with your words, and you can still undo it there until it is sent. Your words never go into the call log. |
| `check_approval` | No | One draft's status, or all of the agent's approved drafts not yet sent. Returns the text **you** approved. |
| `mark_sent` | Draft → sent; Network history | Only for an approved draft, and only if `sent_text` matches the approved text (spacing aside). |

An agent sees only its own drafts. The `follow_up_conversations` prompt gives agents these steps in order.

### Errors

| `error` | When | What the agent does |
|---|---|---|
| `bad_request` | A wrong argument, a reply without text, a subject on LinkedIn, a date in the future | Fix it and call again |
| `not_found` | No such person, or not this agent's draft | Find the person / use its own draft id |
| `missing` | The resume to attach isn't on the server | Send nothing, tell the user |
| `not_approved` | `mark_sent` on a draft that isn't approved | Send nothing; tell the user at once if it already sent it |
| `not_pending` | `record_chat_approval` on a draft that was skipped, replaced or sent | Do what `next` says |
| `text_mismatch` | What was sent isn't what you approved | Send nothing more; tell the user exactly what it sent |
| `daily_cap` | 40 drafts in 24 hours | Stop for the day |

## Agents in a browser (Dots)

On https://apply.atriveo.com/agent, Dots uses **People & messages**:

- **Approved, ready to send:**
  - each approved message with its exact text and the resume to download
  - an **I sent exactly this** button, which calls `mark_sent`
- **Find a person**, **Who needs a message**, and **Add a person**
- **A person's page:**
  - their last contacts
  - **Log what happened**, with the date and time as shown in Gmail or LinkedIn, e.g. `2026-12-09 10:44 AM` in New York time
  - **Draft a message for the user to approve**
- **A draft's page:** its status. "Waiting for the user. Do not send it." stays until you decide. While it waits, Dots can press **The user approved it in my chat**, with your words exactly and the final text.

## Data

- Mongo `agent_drafts`:
  ```
  {_id: "dr_…", agent, personId, channel, text, why, subject, theirMessage, theirMessageAt, attach,
   status: pending | approved | skipped | sent | replaced, createdAt, decidedAt, finalText?, finalSubject?, edited?, sentAt?}
  ```
- Mongo `agent_events` (Activity): `{_id: "ev_…", at, agent ("you" for your taps), kind, personId, channel, draftId?, text}`.
- Network: replies, sent messages and notes go into `network_people.history`, so Network, follow-up reminders and "last contact" see them.
- A note no longer hides a reply that is still waiting for an answer: the reply reminder looks at the last reply or message, not at notes.
- The call log (`agent_calls`) keeps only the length of message text, never the text.

## Phone

Each new draft is pushed once to the Atriveo app on your phone: "Dots drafted a reply to Priya Raman". Tapping it opens the page. Only drafts from the last 6 hours are pushed, so turning push on never floods the phone. This uses the existing Web Push setup (`PUSH_EVENT_USER_ID`, VAPID).

## Console routes (behind the dashboard token)

- `GET /agent-workflow`: `{drafts, waiting, activity, agents}`. Drafts are every pending one, plus those decided in the last 24 hours.
- `POST /agent-workflow/decide`: `{id, action: approve | skip | undo, text?, subject?}`. A sent draft can't be undone. A replaced draft can't be approved.

## Not yet

- Atriveo sending Gmail itself on Approve. Today the agent sends, after your approval.
- Finding new people (task 6) and the other agent tasks.

## Tests

`npm run test:agent`:

- `tests/agent/workflow.test.mjs`:
  - the whole flow over the MCP door and the console routes
  - skip, undo and replacement
  - follow-ups due
  - photo safety
  - the phone push
- `tests/agent/web.test.mjs`: People & messages on the /agent page, with dates shown.
