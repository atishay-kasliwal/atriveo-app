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

### ChatGPT

ChatGPT connectors sign in with OAuth, not a pasted key. Until OAuth is added (next step), ChatGPT can't connect. Muse, Dots, Claude Code and other agents that can send a header work now.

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

## What agents can't do (version 1)

- Change the words on a resume, delete a resume, or put another email on it
- Reach anything else in Atriveo: jobs, applications, Today, the bank, settings

## Call log

Mongo `agent_calls`: `{agent, tool, at, ok, args, error?, message?, reused?, ms}`. The log never stores job description text (only its length, `jdChars`) and never stores files.

## Tests

`npm run test:agent`:

- `tests/agent/mcp.test.mjs` runs over HTTP against a temp resume folder and an in-memory Mongo. It covers:
  - keys, and the door's refusals (wrong key, browser, GET, not JSON, too large, batches); an agent key opens no dashboard route
  - the MCP handshake, tools and prompts
  - track picking, including the Software Engineer default
  - Flow 1: right PDF, link download, missing → stop
  - links: expiry, changed file, forged token, path escape
  - Flow 2: check, build, reuse, call log without the description text; every refusal; the per-agent daily cap
- `tests/agent/real-build.test.mjs` runs Flow 2 with the real pipeline: a one-page real PDF, no job or application touched, the same description reused.

## Deploying

Merge to `main`, then deploy the dashboard from a clean `origin/main` as usual. On the server:

1. Make the keys (`setup-agent-key.mjs`). Put `AGENT_KEYS`, `AGENT_LINK_SECRET` and `AGENT_PUBLIC_URL` in dashboard.env.
2. Restart the dashboard.
3. Check from outside that `POST /integrations/agent/mcp` with no key returns 401. Then, with a key, `tools/list` returns the 4 tools.

## Next

1. OAuth sign-in so ChatGPT (and claude.ai) connectors can connect.
2. More flows, each one with its tools, steps and tests together.
