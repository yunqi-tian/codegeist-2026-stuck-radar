# Stuck Radar — skill for third-party agents

Use Stuck Radar's tools to find, explain, and unstick blocked, stale, and
orphaned Jira work. The tools are exposed as an MCP server by the Stuck Radar
Forge app (`rovo:mcp` module).

## Setup

1. Install Stuck Radar from its installation link into your Jira site.
2. Connect your agent to the MCP server URL shown on the app's distribution
   page (`https://mcp.atlassian.com/forge/<app-id>`). The server exposes the
   four tools below. No API keys, no extra services.
3. The tools are read-only. They never post comments or create pages. The
   Jira issue panel posts a suggested next step as a comment; the dashboard
   and the weekly scheduled trigger publish the Confluence digest page.

## Tools

### list-stuck-issues
Ranked stuck issues in a project, highest Stuck Score first.
- Input: `projectKey` (required, e.g. `PROJ`), `maxResults` (optional, default 10, max 25).
- Output: `stuckCount`, and issues with `key`, `summary`, `status`, `score`
  (0–100), `severity` (Critical 70+, Stuck 45+, At risk 25+), `assignee`,
  `reasons` (one line each), and `nextStep`.
- Use for: "what is stuck in this project", stand-up prep, sprint review triage.

### explain-issue
Why one issue is stuck.
- Input: `issueKey` (required, e.g. `PROJ-123`).
- Output: score breakdown (staleness / blocked / orphaned / missing spec /
  overdue), `blockers`, `linkedConfluencePages`, `graphContext` (Teamwork
  Graph: assignee workload, teams, linked goals, recent commenters — or
  `available: false` with a reason when the graph scopes were not approved),
  and `nextStep`.
- Use for: "why is PROJ-123 blocked", "why is this issue stuck".

### suggest-next-step
One concrete next step for one issue, chosen deterministically from its score
breakdown (chase a blocker, assign an owner, post a status update, link the
spec, re-plan the due date).
- Input: `issueKey` (required).
- Output: `nextStep` text plus the score and reasons behind it.
- Use for: "what should I do about PROJ-123".

### generate-digest
A text draft of the week's Stuck Digest for a project.
- Input: `projectKey` (required).
- Output: `digestText` — the top stuck issues with scores, reasons, owners,
  and suggested next steps.
- Use for: "draft this week's digest". Draft only; it creates no page.

## How the Stuck Score works

Deterministic, 0–100, no LLM: staleness 30 (no update in 3–14+ days),
blocked by an unresolved issue 30, no assignee or inactive assignee 20, no
Confluence spec or decision page linked 10, due date passed 10. Done issues
score 0. The same engine powers the Jira dashboard, the issue panel, the
Rovo agent, and the weekly digest, so every surface agrees.

## Rules for agents

- Never invent a project key or issue key — ask the user for it.
- Report tool output as-is, including `notes` that say Teamwork Graph data
  was unavailable. Do not claim graph context you did not receive.
- Keep answers short and structured: ranked list or short explanation, then
  the next step.
