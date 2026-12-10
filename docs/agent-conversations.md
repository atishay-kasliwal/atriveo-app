# Agent conversations

Every conversation Dots and Muse have is kept in Atriveo, **word for word with a short summary**, and linked to whatever it is about: people, jobs, companies, resumes and drafts.

- Code: [scripts/agent-conversations.mjs](../scripts/agent-conversations.mjs) (the tools and the links), wired into the MCP door in [scripts/agent-mcp.mjs](../scripts/agent-mcp.mjs)
- Tests: `npm run test:agent` ([tests/agent/conversations.test.mjs](../tests/agent/conversations.test.mjs))
- How agents connect: [agent-access.md](agent-access.md). Drafts and approvals: [agent-workflow.md](agent-workflow.md).

## Two kinds

| `with` | `channel` | What it is |
|---|---|---|
| `user` | `chat` | The agent's own chat with you: what you asked, what it answered or did |
| `others` | `gmail`, `linkedin`, `other` | A thread with someone else: a recruiter, a hiring manager, a referral |

Atriveo can't read the agents' chats or your inbox itself, so **the agents send them**. The instructions every agent gets say to save every conversation. Each flow (resumes, follow-ups, first messages) ends with "Last: save_conversation". An agent that keeps working without saving gets a reminder in its tool results (see Reminders).

## Example

Dots reads Priya's LinkedIn reply asking for your resume, drafts an answer, and you approve it in Dots's chat. Dots then saves two conversations:

1. **The LinkedIn thread** (`with: others`, `channel: linkedin`, `conversation_key`: the thread's link). It includes Priya's message and your answer, word for word with times, plus the summary "Priya asked for a resume; sent the SWE one".
2. **Its chat with you** (`with: user`, `channel: chat`). It includes "Can you reply to Priya Raman with my SWE resume?", Dots's answer and your "yes send it", plus a summary.

Atriveo links both to Priya, and through her to Northwind Labs. The thread is also linked to the draft Dots sent and that draft's job. Next week, before writing to Priya again, Muse calls `find_conversations` with Priya's person_id and sees all of it.

## Tools

| Tool | Changes anything? | What it does |
|---|---|---|
| `save_conversation` | Adds or extends a conversation | `with`, `channel`, `summary`, `messages` (`[{from, text, at?}]`, oldest first). The first time also needs a `title`. Optional links: `person_ids`, `job_urls`, `companies`, `custom_ids`, `tracks`, `draft_ids`. To add to a conversation, pass the same `conversation_key` (a thread or chat link) or the `conversation_id` it returned. |
| `find_conversations` | No | By `person_id`, `job_url`, `company`, `query` (words in titles, summaries and messages), `with` or `agent`: up to 20, newest first, with summaries and links. With `conversation_id`: that one, word for word (its last 300 messages, plus how many came earlier). |

### Saving again is safe

- **Only new messages are added.** A message counts as already saved when the same speaker said the same text (spacing aside) at the same time, give or take 2 minutes, or when one side has no time. Agents can send the whole conversation every time.
- **The summary is replaced** by the newest one. The title stays unless a new one is sent.
- **A thread is one record**, even when both agents save it: the record is matched on `conversation_key`, and `agents` lists who saved it. A chat with you belongs to the agent it was with. Other agents can read it but not add to it.
- **Two saves at the same moment** can't lose or duplicate messages: each save checks the record's version and retries.

### `from`

`user` (also "you", "me", your name) is you. The agent's own name, or `dots` / `muse`, is an agent. Anyone else is "them", the other person.

### Links

What the agent names, plus what Atriveo can tell for sure:

- **People:** `person_ids`. In a thread, also the sender whose name matches a Network person's exactly. Also any Network person named in full (two words or more) in a message, the title or the summary.
- **Drafts** (`draft_ids`) bring in their person, job and company.
- **Jobs** (`job_urls`) are looked up in jobs, staffing jobs and applications for title and company. A link Atriveo doesn't know is kept, without a title.
- **Companies:** those named, plus the company of every linked person and job. "Northwind Labs" and "Northwind Labs Inc" count as one.
- **Resumes:** `custom_ids` (checked) and `tracks`.
- Each link records how it was made (`agent`, `draft`, `from`, `named`, `person`, `job`).

**A bad link never loses the conversation.** An unknown person_id, draft_id or custom_id is left out and listed under `ignored` in the result. A time that isn't a date is saved as no time, with a `warning`.

### Limits

- At most 500 messages and 1 MB per call. **A long conversation goes in parts:** save again with the same `conversation_key`. The "too large" error says so.
- At most 3,000 messages and 3 million characters per conversation. Beyond that the agent gets `too_big`, and saves the rest under a new key ("… part 2").

### Errors

| `error` | When | What the agent does |
|---|---|---|
| `bad_request` | `with` and `channel` don't match (a chat with you is `chat`; a thread isn't), a missing summary, a new conversation without a title, a message without text, an unknown field | Fix it and call again |
| `not_found` | A `conversation_id` that doesn't exist, or another agent's chat | Leave it out to start a new one |
| `too_big` | The conversation hit 3,000 messages or 3 million characters | Save the rest under a new key |
| `changed` | It kept changing while saving (three tries) | Call again |

## Reminders

When an agent calls `log_event`, `ask_approval`, `record_chat_approval`, `mark_sent` or `build_resume_from_jd`, and **that agent** hasn't saved a conversation in the last 2 hours, the result carries `save_conversation: "Save this chat with the user, and each Gmail or LinkedIn thread …"`. Read-only tools don't remind.

## Privacy

- The words are kept only in Mongo `agent_conversations` on the Oracle server.
- The call log (`agent_calls`) still keeps **no message text**: for `save_conversation` it keeps only how many messages and characters, plus the lengths of the title and summary. For `find_conversations` it keeps the length of `query`.
- Any agent with a key can read every conversation (`find_conversations`). Atriveo is single-user, and shared memory is the point.

## Data

```
agent_conversations {
  _id: "cv_…", scope: "thread" | "chat:<agent>", key, agents: [..], with: user | others, channel, title, summary,
  messages: [{from, role: user | agent | them, agent?, text, at}],
  links: {people: [{id, how}], jobs: [{url, title, company, known, how}], companies: [{name, how}],
          resumes: [{track | custom_id, how}], drafts: [{id, how}]},
  messageCount, chars, startedAt, lastAt, createdAt, updatedAt, version
}
```

Indexes: `{scope, key}` (unique), `{lastAt}`, `{agents, updatedAt}`, `{links.people.id}`, `{links.jobs.url}`.

## On the Agents page

The Conversations widget, the conversation reader, a person's saved conversations and the per-agent "saved today" line are described in [agent-workflow.md](agent-workflow.md#the-page).

## On the agent page (Dots)

Agents in a browser save conversations on https://apply.atriveo.com/agent/conversations ([functions/agent/[[path]].ts](../functions/agent/%5B%5Bpath%5D%5D.ts)). It calls the same two tools, under the agent's name.

- **The guide:** save every conversation at the end of each task, word for word, with a summary of your own. Search before writing to someone. The other desk pages end with the same step.
- **Save a conversation:**
  - **What it is:** my chat with the user (`with: user, channel: chat`), a Gmail thread, a LinkedIn conversation, or somewhere else.
  - **Its link:** the `conversation_key`. Saving again with the same link adds only new messages.
  - **Title** and **Summary**.
  - **The messages**, pasted one after another, each starting on a new line:

    ```
    [2026-12-09 10:44 AM] Priya Raman: Could you send me your resume?
    And are you free this week?
    [] user: yes send it
    ```

    The brackets hold the time in New York time (the same format as the other forms, or ISO); empty brackets mean no time. A line that doesn't start that way goes on with the message above. Who said it: `user`, the agent's own name, or the person's full name.
  - **What it is about:** a posting link, companies (comma between them), a general resume or one built for a job.
  - Opened from a person's page (`?person=`) or a draft's page (`&draft=`), the form links that person and draft, and the list on the right shows conversations about them.
- **After saving**, the conversation's page shows:
  - how many messages were new and how many were already saved
  - links it couldn't make (e.g. "no such resume") and times it couldn't read
  - the summary, what it is linked to, and every message with its date
  - **Save more of it**: the same conversation (`conversation_id`), with the title and summary filled in
- **Refused before saving:** a paste whose first line isn't a message, an empty message, or more than 500 messages at once (save the rest from the conversation's page). The form takes 600,000 characters; the server takes 1 MB.
- **Saved:** search by a name, company or words in it, newest first (20).
