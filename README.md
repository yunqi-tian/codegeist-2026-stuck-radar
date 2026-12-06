# Stuck Radar

**Find, explain, and unstick blocked, stale, and orphaned Jira work.**

Stuck Radar is a Forge app for Jira + Confluence, built for Codegeist 2026
(category: **Apps for Software Teams**; bonus targets: **Best Teamwork Graph
integration**, **Best Agents**, **Best app with Atlassian MCP**).

Every team has work that quietly stalls — blocked by a dependency nobody
chased, untouched for weeks, owned by no one, its spec decision buried in a
Confluence page. Jira shows status, not *stuckness*. Stuck Radar computes a
deterministic **0–100 Stuck Score** for every open issue, explains exactly
why it is stuck, and turns it into one concrete next step — in Jira, in
Confluence, and via a Rovo agent.

## What it does

1. **Stuck Work dashboard** (`jira:projectPage`) — a ranked list of stuck
   issues for the project, with filters (blocked / stale / orphaned / no spec /
   overdue), severity lozenges, and a one-line "why stuck" per row.
2. **"Why stuck?" issue panel** (`jira:issuePanel`) — on any issue: the score
   breakdown, its blockers and blocked-by chain, linked Confluence pages, and
   Teamwork Graph context about the people around it. The **Post as comment**
   button posts the suggested next step as a Jira comment in one click.
3. **Weekly Stuck Digest** (scheduled trigger + `confluence:macro` +
   `confluence:globalPage`) — every week the app creates or updates a
   Confluence page listing the top stuck issues, owners, and suggested actions.
   The same digest can be generated on demand from the dashboard.
4. **Rovo agent "Stuck Radar"** (`rovo:agent` + four reusable `action`s) —
   ask in Rovo chat: "What's stuck in this project?", "Why is PROJ-123
   blocked?", "Draft this week's digest." The agent calls the same
   deterministic actions the UI uses.
5. **Teamwork Graph read layer + MCP** (`rovo:mcp` + `skill.md`) — the graph
   enriches "why stuck" with relationships JQL cannot see (the owner also
   carries four other open issues, a goal depends on this epic). The same four
   actions are exposed as MCP tools for Claude Code, Cursor, and VS Code.

## How the Stuck Score works

Deterministic, 0–100, no LLM, identical on every run:

| Signal | Points | Rule |
| --- | --- | --- |
| Staleness | 30 | No update in 3–14+ days (ramps linearly) |
| Blocked | 30 | Blocked by at least one unresolved issue |
| Orphaned | 20 | No assignee, or the assignee is inactive |
| Missing spec | 10 | No Confluence page linked or mentioning the issue |
| Overdue | 10 | Due date passed (ramps over 7 days) |

Severity: Critical 70+, Stuck 45+, At risk 25+, OK below 25. Done issues
score 0. The next step is chosen deterministically from the breakdown:
blocked → chase the blocker; orphaned → assign an owner; stale → post a
status update; no spec → link the spec; overdue → re-plan the due date.

## Architecture

```
src/scoring.js         Pure deterministic engine (unit-tested, no Forge imports)
src/digest-content.js  Pure digest builder: Confluence storage format + plain text
src/jira.js            Jira REST: JQL search, issue fetch, linked Confluence pages, comments
src/confluence.js      Confluence REST: digest page create/update, space list
src/teamwork-graph.js  Teamwork Graph client (curated GraphQL, retries, paging)
src/settings.js        App settings + digest history in Forge KVS (@forge/kvs)
src/digest.js          Weekly digest trigger handler
src/actions.js         Four Rovo/MCP actions (all read-only GET)
src/resolvers.js       UI resolvers for the dashboard, panel, and Confluence surfaces
src/frontend/          UI Kit frontends: dashboard.jsx, panel.jsx, digest.jsx
prompts/prompt.md      Rovo agent prompt
skill.md               MCP skill file for third-party agents
```

One engine, four surfaces: the dashboard, the issue panel, the Rovo agent,
and the MCP server all call the same scoring code, so they can never
disagree. The Teamwork Graph layer is additive only — every graph call is
wrapped so a missing scope or a Preview API failure degrades to a clear
"graph unavailable" note while Jira + Confluence data keeps working. The app
works fully without Teamwork Graph or Rovo.

## Cost

$0. No Forge LLM calls (they have no free allowance), no external APIs, no
egress, no paid tiers. Storage is a few small JSON keys in Forge KVS, far
inside the free allowance. All reads run as the user, so results are
permission-filtered.

## Setup (for judges and developers)

Prerequisites: Node.js 22.23.4+ or 24.x, npm, an Atlassian account with a
Forge API token, and a Jira Cloud site (a demo site works best — it ships
with seeded data and Enterprise editions of Jira, Confluence, and Rovo).

```bash
npm install -g @forge/cli
forge login                       # email + API token from id.atlassian.com
cd stuck-radar
npm install
npm test                          # 60 unit tests for the scoring engine, digest, space picker, project fallback, async pool
npm run validate:manifest         # offline manifest + wiring checks
npm run validate:ui               # bundles the three UI Kit frontends
npm run validate:backend          # bundles the seven backend modules
forge lint                        # requires login; runs the official checks
forge deploy -e development
forge install -e development --site <your-site>.atlassian.net --product jira
# or: forge install --demo-site  (90-day seeded demo site, Rovo included)
```

Notes:

- The first `forge deploy` registers the app and replaces the placeholder
  `app.id` in `manifest.yml` with the real app id. Do not edit it by hand.
- Installing the app with Teamwork Graph scopes needs an **organisation
  admin** to approve them. If they are not approved, the "Teamwork Graph
  context" section reports that it is unavailable and everything else works.
- Rovo is a paid feature; on a free developer site it may not be available.
  Use a demo site (`forge install --demo-site`) or a Standard/Premium trial.

## Configuration

Open the **Stuck Radar** project page in Jira and scroll to **Digest
settings**:

- **Confluence space key** — where the weekly digest page is written.
  Leave it blank and the digest auto-detects a space: first the space most
  linked from the project's stuck issues' Confluence pages, then the space
  of those pages by content id (classic `viewpage.action` links carry no
  space key in their URL), otherwise the first space with a usable key the
  app can see. A detected key is saved here, so the weekly trigger uses
  it too. If no space can be found, the digest says so plainly instead of
  failing with a raw Confluence error.
- **Digest projects** — comma-separated project keys the weekly trigger covers.
  Leave it blank and the trigger covers the first project with stuck work.
- **Minimum score shown** — dashboard threshold (default 25).

Without a project with stuck work, the weekly trigger logs a skip message
and does nothing. The digest can also be generated on demand from the
dashboard or from the Confluence digest page.

## Trying it

1. Open a Jira project and click **Stuck Radar** in the project navigation.
   Pick a project; the ranked stuck list appears.
2. Open any issue and look at the **Why stuck?** panel. Try **Post as
   comment** — it posts the suggested next step as a comment.
3. In Confluence, add the **Stuck Radar digest** macro to a page, or open
   the **Stuck Radar Digest** global page.
4. In Rovo chat, try the agent **Stuck Radar**: "What is stuck in this
   project?", "Why is PROJ-123 blocked?", "Draft this week's digest."
5. For MCP: connect Claude Code, Cursor, or VS Code to
   `https://mcp.atlassian.com/forge/<app-id>` and read `skill.md` for the
   four tools.

## Testing

```bash
npm test                  # 27 unit tests, node:test, no network, no Forge
npm run validate:manifest # 60 manifest + wiring checks (offline)
npm run validate:ui       # esbuild bundles the 3 UI Kit frontends
npm run validate:backend  # esbuild bundles the 7 backend modules
forge lint                # official checks (requires login)
```

The scoring engine and digest builder are pure functions and are covered by
unit tests, including boundaries (staleness ramp, overdue ramp, done issues
score 0, score capped at 100, determinism) and the digest (top-10 cap, empty
week, HTML escaping). Live Jira/Confluence/Teamwork Graph behaviour is
validated by installing on a demo site and exercising the dashboard, panel,
digest, and Rovo agent — see `build-log.md` for the status of each check.

## Submission notes (Codegeist 2026)

- Category: Apps for Software Teams. Bonuses declared: Best Teamwork Graph
  integration (primary), Best Agents, Best app with Atlassian MCP.
- The app must be installed from an installation link: deploy to production
  (`forge deploy -e production`), then share from the developer console
  (Distribution → Sharing). Keep the production deployment live through
  judging (Jan–Feb 2027).
- Demo video (< 5 min, public YouTube) and the Devpost text description are
  produced from the demo site; the README section "Trying it" is the testing
  script for judges.

## License

MIT.
