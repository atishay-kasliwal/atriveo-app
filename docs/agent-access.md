# Agent access

Muse, Dots, ChatGPT and your personal agent use Atriveo through one MCP endpoint on the dashboard server. They don't use the website. Started 2026-12-09.

**Version 1** supports two flows: replying with a general resume, and replying with a resume built for a job description. Later flows (applying, follow-ups and so on) are added the same way, one at a time. Each new flow ships with its tools, its steps and its tests.

- Code: [scripts/agent-mcp.mjs](../scripts/agent-mcp.mjs), wired in [scripts/tailor-server.mjs](../scripts/tailor-server.mjs) before the dashboard's login check, next to the Muse bridge.
- Tests: `npm run test:agent` ([tests/agent/](../tests/agent/)).

## How an agent connects

| | |
|---|---|
| Endpoint | `POST <AGENT_PUBLIC_URL>/integrations/agent/mcp` |
| Protocol | MCP over Streamable HTTP. The server returns plain JSON, keeps no sessions and has no event stream (GET returns 405). |
| Sign-in | `Authorization: Bearer <the agent's key>` |
| Browsers | Refused: any request with an `Origin` header gets 403. |

Each agent has **its own key**. A key opens only this endpoint and never any dashboard route. Every call is logged with the agent's name, so you can see what each agent did and switch any one of them off.

### Making a key

```sh
node scripts/setup-agent-key.mjs dots        # or muse, chatgpt, personal ...
```

The script writes the key to an owner-only file, `~/.playatriveo/integrations/agent-dots.key`, and never prints the key itself. It prints the line to add to `AGENT_KEYS` on the server. That line contains a SHA-256 hash, not a secret. Give the key file's contents to the agent yourself.

To stop an agent, remove its entry from `AGENT_KEYS` and restart the server. To give it a new key, run the script again with `--rotate`.

### Server settings (dashboard.env)

| Setting | What it does |
|---|---|
| `AGENT_KEYS` | `muse:<hash>,dots:<hash>,chatgpt:<hash>,personal:<hash>`. Empty or missing means no agent gets in. |
| `AGENT_LINK_SECRET` | Long random text used to sign the 15-minute download links. Without it, agents get the file but no link. |
| `AGENT_PUBLIC_URL` | The server's public address, used to build those links (for example `https://tailor-relay.atriveo.com`). Without it there is no link. |
| `AGENT_BUILD_CAP` | Most resumes one agent may build in 24 hours (default 25). Reusing an already-built resume doesn't count. |
| `AGENT_OAUTH` | `on` turns on the ChatGPT sign-in. It also needs `AGENT_PUBLIC_URL` (https) and `TAILOR_TOKEN`. |
| `AGENT_OAUTH_APPROVE_URL` | The Allow / Deny page (default `https://apply.atriveo.com/api/auth/agent`). |
| `AGENT_OAUTH_REDIRECTS` | Override the allowed redirect URIs (comma-separated; an entry ending in `/` is a prefix). |

<a id="sign-in-chatgpt"></a>
### ChatGPT (and claude.ai): sign in instead of a key

ChatGPT can't send a key. It connects with an OAuth 2.1 sign-in, and you approve it once ([scripts/agent-oauth.mjs](../scripts/agent-oauth.mjs) and [functions/api/auth/agent.ts](../functions/api/auth/agent.ts)).

**Connecting it:** in ChatGPT, add a connector (developer mode) with the URL `https://tailor-relay.atriveo.com/integrations/agent/mcp` and authentication **OAuth**. Leave the client ID and secret empty. Then:

1. ChatGPT calls the door, gets a 401 that points at `/.well-known/oauth-protected-resource`, and reads `/.well-known/oauth-authorization-server`.
2. ChatGPT sends your browser to `/oauth/authorize`. Atriveo checks the client and its redirect URI, keeps the request for 10 minutes, and sends you to **apply.atriveo.com/api/auth/agent**.
3. On that page, signed in with Google (the usual sign-in first if you aren't), you see **"Connect ChatGPT to Atriveo?"** with what it will be able to do, and **Allow** or **Deny**.
4. **Allow:** the page tells the dashboard server, using the website's own `TAILOR_TOKEN`, and your browser goes back to ChatGPT with a one-time code (5 minutes). **Deny:** ChatGPT gets `access_denied`.
5. ChatGPT trades the code and its PKCE verifier at `/oauth/token` for an **access token (1 hour)** and a **refresh token (30 days)**. Each refresh replaces both.

**What makes it safe:**
- **Only these redirect URIs ever get a code:** `https://chatgpt.com/connector_platform_oauth_redirect`, `https://chatgpt.com/connector/oauth/<id>`, and Claude's `https://claude.ai/api/mcp/auth_callback` and `https://claude.com/api/mcp/auth_callback`. Change the list with `AGENT_OAUTH_REDIRECTS`.
- **Clients:** ChatGPT's own client document (CIMD, `https://chatgpt.com/oauth/client.json`) is read only from chatgpt.com, claude.ai or claude.com, and must name itself. Dynamic registration (`/oauth/register`) also accepts only the redirect URIs above. A registered client nobody signs in with is deleted after a day.
- **PKCE S256** is required. Every authorization response carries `iss`.
- **A code works once.** Using it a second time cancels whatever it got. A refresh token that was already replaced, if used again, cancels the whole sign-in.
- **Tokens:** only their SHA-256 is stored (Mongo `agent_oauth_tokens`). The call log names the agent `chatgpt` (or `claude`).
- **The Allow / Deny page** works only for an allowed Google account. Its form is tied to the request and to you, it can't be shown inside another site, and the dashboard routes it calls (`/integrations/agent/oauth/pending` and `decide`) need the website's server token.
- **Off** unless `AGENT_OAUTH=on`.

**Seeing and cancelling sign-ins:**

```sh
docker exec atriveo-dashboard node /app/scripts/agent-oauth-admin.mjs list
docker exec atriveo-dashboard node /app/scripts/agent-oauth-admin.mjs revoke chatgpt   # or a sign-in id, or all
```

A cancelled sign-in stops working at once, and the agent has to be approved again.

<a id="the-agent-page"></a>
### Agents in a browser: the /agent page

Some agents can't connect to an MCP server at all. Dots (a ChatGPT Plus "Dot") is one: custom MCP connectors are for ChatGPT Business and Enterprise/Edu only. These agents use **https://apply.atriveo.com/agent** in their browser instead ([functions/agent/[[path]].ts](../functions/agent/%5B%5Bpath%5D%5D.ts), [scripts/agent-web.mjs](../scripts/agent-web.mjs)).

- **Sign-in:**
  - In the agent's browser, open /agent, type the agent's name (`dots`), and press **Sign in with Google** (you sign in).
  - That browser gets an `atriveo_agent` cookie for 90 days and **never** the console's sign-in.
  - The cookie carries no email and is signed with a key of its own. Even renamed to the console's cookie, it opens nothing else.
- **On the page:**
  - The steps to follow.
  - **Which general resume?** Type the role and press **Find**; the page marks one "Use this one" (Software Engineer when unsure). Each resume has a **Download PDF** button.
  - **Resumes already built**, searchable by company and title.
  - **Build a resume for a job description**: the whole text, company, exact title. **Build** opens a page that checks back every 5 seconds until the PDF is ready to download, or shows why it failed.
- **People & messages** (/agent/people): find or add a person, log what happened, draft a message for the user to approve, and send only what is under *Approved, ready to send* ([agent-workflow.md](agent-workflow.md#agents-in-a-browser-dots)).
- **Conversations** (/agent/conversations): save a conversation word for word with a summary, add to one saved before, search them, and read one ([agent-conversations.md](agent-conversations.md#on-the-agent-page-dots)).
- **Builds run in the background.** A build can take longer than one web request may last (Cloudflare cuts off at about 100 s), so the page starts the build and checks the job (Mongo `agent_web_jobs`, kept a day).
- **Same tools as the MCP door:** the same checks, the same call log (under the agent's name) and the same build queue. On a refusal the page says to stop. A form mistake, like a too-short description, says to fix it and build again.
- **Cancelling:** sessions are listed and cancelled with `agent-oauth-admin.mjs` (`revoke dots`). The agent's browser goes back to the sign-in page at once.
- The page reaches the dashboard server at `/integrations/agent/web/*`, using the website's `TAILOR_TOKEN` plus the session id. No new settings are needed.

## The two flows

The server sends these steps to every agent as its MCP **instructions** and as two **prompts** (`reply_with_general_resume` and `reply_with_custom_resume`). Every agent gets the same steps from the same place.

### Flow 1: reply with a general resume
*When: a recruiter on Gmail or LinkedIn asks for a resume, and there is no job description.*

1. Read the conversation and find the role it is about.
2. Call `list_general_resumes` with `role` set to that role, and use its `suggested` track. When nothing clearly fits, it suggests **Software Engineer**; use that.
3. Call `get_resume_pdf` with that track.
4. Attach the PDF to the reply (the file itself, or download it from `url` within 15 minutes) and send it.
5. If `get_resume_pdf` says the file is missing, **do not send any resume**. Tell the user and stop.

How the track is picked (`suggestTrack`, checked in this order, first match wins):

| Track | Role mentions |
|---|---|
| Forward Deployed Engineer | forward deployed, FDE, solutions / customer / field / deployment engineer |
| Data Analyst | data analyst, analytics, business intelligence, BI, reporting analyst, dashboards |
| Data Scientist | data science, statistics, research / applied scientist, quantitative |
| AI Engineer | AI, ML, machine learning, LLM, deep learning, NLP, generative AI, agents, computer vision |
| Software Engineer | software, backend, frontend, full stack, platform, infrastructure, developer, SWE, SDE, **and anything else** |

### Flow 2: reply with a resume built for a job description
*When: the recruiter sent a job description, or a link to one.*

1. Get the **full** job description text. If it's a link, open it and copy the whole posting. Never summarize it.
2. Find the company, the role title (exactly as written) and the location. Never invent the title or the company.
3. Call `list_custom_resumes` with that company and title. If a matching resume is there and available, skip to step 5 with its `custom_id`.
4. Call `build_resume_from_jd` with `jd`, `company`, `title` and `location`.
5. Call `get_resume_pdf` with the `custom_id`.
6. Attach the PDF to the reply and send it.
7. If `build_resume_from_jd` or `get_resume_pdf` returns an error, **do not send any resume, not even a general one**. Tell the user the reason and stop.

## Tools

Each tool's `inputSchema` is both what agents see and what the server checks (`validateArgs`), so the two can't disagree.

| Tool | Changes anything? | Input | Returns |
|---|---|---|---|
| `list_general_resumes` | No | `role?` | the 5 resumes `{track, title, available, updatedAt}`; with `role`, also `suggested {track, title, why}` |
| `list_custom_resumes` | No | `company?`, `title?` (contains, case ignored) | `{custom_id, company, title, location, editedByUser, available, createdAt}`, newest first, at most 50 |
| `build_resume_from_jd` | Adds one resume under Resumes → Your resumes | `jd` (300–30,000 characters), `company`, `title`, `location?` | `{custom_id, company, title, location, reused}` |
| `get_resume_pdf` | No | exactly one of `track` or `custom_id`; `include_file?` (default true) | `{filename, bytes, sha256, resume, url, urlExpiresAt}` plus the PDF as an embedded resource |

First messages, follow-ups and replies have nine more tools: `find_person`, `add_person`, `log_event`, `list_follow_ups_due`, `list_first_messages_due`, `ask_approval`, `check_approval`, `record_chat_approval` and `mark_sent`. Nothing is sent before the user approves it, on the Agent workflow page or in the agent's own chat. The agent sends an approved email itself, unless it asks Atriveo to send it from the user's Gmail. See [agent-workflow.md](agent-workflow.md).

Picking today's jobs has four more: `list_todays_jobs`, `pick_todays_jobs`, `check_picks` and `record_picks_approval`. The user approves the list, on the Agents page or in the agent's chat, and applies; agents never apply. See [agent-workflow.md](agent-workflow.md#todays-picks).

Loops have three more: `list_loops`, `add_loop` (from the user's own words; the user confirms it) and `update_loop` (a note, or a suggested done the user answers with Done or Not yet). See [agent-workflow.md](agent-workflow.md#loops).

The resume bank has three more: `list_bank_gaps`, `record_fact` (the user's own words about one entry) and `propose_bullet` (a wording from the facts only; the user uses it or not on the Bank or Agents page). Agents never change the bank. See [agent-workflow.md](agent-workflow.md#resume-bank).

People for your jobs has two more: `list_jobs_needing_people` and `link_person_to_job` (the recruiter, hiring manager or team behind a recent pick or application; linking sends nothing). See [agent-workflow.md](agent-workflow.md#people-for-your-jobs).

Every conversation the agents have (their chat with the user, and each Gmail or LinkedIn thread) is saved word for word with a summary through two more tools, `save_conversation` and `find_conversations`. See [agent-conversations.md](agent-conversations.md).

`build_resume_from_jd` runs the same pipeline as the Resumes page's **Start from a job description** (`startPasted` → `tailorOneAc`). The result is one page, built from your bank bullets, with your email in the header. Builds run one at a time and usually finish in under a minute. Sending the same description again returns the resume already built (`reused: true`), as long as its PDF is still there. The resume is never attached to a job or an application, and never appears on Today.

### Errors

A refusal comes back as a tool result with `isError: true` and `{error, message, next}`. The `next` field tells the agent exactly what to do.

| `error` | When | `next` |
|---|---|---|
| `bad_request` | Arguments don't match the schema: description too short, title missing, both `track` and `custom_id`, an unknown argument | Fix the arguments and call again |
| `missing` | The PDF isn't on the server | **Stop**: don't send a resume, tell the user |
| `build_refused` | The builder refused, with its reason (for example an eligibility block) | **Stop** |
| `build_failed` | The build broke. Server details stay on the server. | **Stop** |
| `daily_cap` | This agent hit `AGENT_BUILD_CAP` | **Stop** |
| `unavailable` | No database connection | **Stop** |

### Download links

`GET /integrations/agent/file/<token>/Atishay%20Kasliwal.pdf` needs no key. The token itself is the permission. It is signed with `AGENT_LINK_SECRET` and carries the file's path, its SHA-256, the agent's name and an expiry 15 minutes out. An expired or forged link returns 404. If the file changed after the link was made, it returns 409, so an old link never serves a different resume. A path outside the resume folder is refused.

## What agents can't do

- Change the words on a resume, delete a resume, or put another email on it
- Send a message the user hasn't approved, or a different text than the one approved
- Reach anything else in Atriveo: jobs, applications, Today, the bank, settings

## Call log

Mongo `agent_calls`: `{agent, tool, at, ok, args, error?, message?, reused?, ms}`. The log never stores job description text (only its length, `jdChars`) and never stores files.

## Tests

`npm run test:agent`:

- `tests/agent/web.test.mjs` runs the /agent page end to end. It covers:
  - signing an agent's browser in, which gives the agent cookie only
  - the agent cookie opening nothing in the console, even renamed
  - Flow 1 (role → PDF; missing → stop)
  - Flow 2 (build → waiting page → download; refused → stop; form mistakes)
  - cancelling a session
  - the server routes' token checks
- `tests/agent/oauth.test.mjs` runs the ChatGPT sign-in end to end: the dashboard server and the real Allow / Deny page, bundled, calling it the way the website does. It covers:
  - discovery
  - Allow → code → tokens → the door
  - refresh rotation, and cancelling on reuse
  - Deny
  - single-use codes, PKCE, redirect URI, resource
  - the 10-minute, 5-minute and 1-hour timeouts
  - refused clients and redirect URIs
  - DCR, including client secrets
  - the page's protections
  - cancelling a sign-in
  - the Google sign-in coming back to the page

- `tests/agent/mcp.test.mjs` runs over HTTP against a temp resume folder and an in-memory Mongo. It covers:
  - keys, and the door's refusals (wrong key, browser, GET, not JSON, too large, batches); an agent key opens no dashboard route
  - the MCP handshake, tools and prompts
  - track picking, including the Software Engineer default
  - Flow 1: right PDF, link download, missing → stop
  - links: expiry, changed file, forged token, path escape
  - Flow 2: check, build, reuse, call log without the description text; every refusal; the per-agent daily cap
- `tests/agent/workflow.test.mjs` runs follow-ups and replies end to end ([agent-workflow.md](agent-workflow.md#tests)).
- `tests/agent/real-build.test.mjs` runs Flow 2 with the real pipeline: a one-page real PDF, no job or application touched, the same description reused.

## Deploying

Merge to `main`, then deploy the dashboard from a clean `origin/main` as usual. On the server:

1. Make the keys (`setup-agent-key.mjs`). Put `AGENT_KEYS`, `AGENT_LINK_SECRET` and `AGENT_PUBLIC_URL` in dashboard.env.
2. Restart the dashboard.
3. For ChatGPT: add `AGENT_OAUTH=on` to dashboard.env and restart. The website needs no new settings: the Allow / Deny page uses its existing `TAILOR_ORIGIN` and `TAILOR_TOKEN`. Check that `/.well-known/oauth-authorization-server` answers.
4. Check from outside that `POST /integrations/agent/mcp` with no key returns 401. Then, with a key, `tools/list` returns the 27 tools (server 1.7.0).

## Next

More flows, each one with its tools, steps and tests together.
