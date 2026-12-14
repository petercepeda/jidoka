# Jidoka — architecture

Draft 1. Read `design-essence.md` first; principle ids (A1, G1 ...) refer to it.

## Shape

    ┌──────────────── desktop app (Electron, TypeScript) ────────────────┐
    │  renderer: inbox · work item view · diff/briefing · run viewer     │
    │        ▲ typed IPC (commands in, events out)                        │
    │  main process: composition root, single-instance lock, scheduler    │
    └───────────────┬─────────────────────────────────────────────────────┘
                    │ imports
    ┌───────────────▼────────────── @jidoka/core ─────────────────────────┐
    │ model      WorkItem · Run · Draft · Score · Notification             │
    │ store      SQLite (node:sqlite), migrations, transactions            │
    │ runs       stream parser · outcome classifier · state settling       │
    │ scoring    rubric engine · conventions · extension points            │
    │ risk       sensitive paths · likelihood × impact grade               │
    │ tickets    TicketProvider interface · normalized Ticket              │
    │ forge      Forge interface (pull requests, reviews, checks)          │
    │ agents     AgentRunner interface · prompt kinds                      │
    └───────────────┬─────────────────────────────────────────────────────┘
                    │ implemented by adapters (separate packages, later)
       tickets-jira · tickets-github · forge-github (gh CLI) · agent-cli

Core has no UI, no Electron, no network of its own. Everything that touches the outside world
sits behind an interface (I1: degrade, never break), so the whole product can be tested with
fakes and the desktop shell is thin.

## Decisions

1. **Electron, TypeScript throughout.** The valuable logic is Node-shaped: child processes,
   git, the `gh` CLI, files. A Rust shell would only add a language to maintain. Revisit only
   if memory footprint becomes a real complaint.
2. **Core is a library, the app is a client.** Anything worth testing lives in core. A future
   CLI or editor extension is a second client of the same package.
3. **One local database** (`node:sqlite`, single file under the app's data directory), with
   migrations and transactions. Replaces file-per-run JSON: many agents write concurrently
   and the inbox needs cross-item queries. Run event streams stay as append-only files on
   disk beside the database (they are large and write-once); the database holds their index.
4. **Work item is the root aggregate** (design: Core concepts). Ticket reference, branch,
   checkouts, runs, pull request links and drafts all hang off a work item id. State is
   derived from run records (A1), never typed in by hand.
5. **Providers are interfaces.** `TicketProvider` (Jira first, GitHub Issues second as the
   check that the interface is not Jira-shaped) and `Forge` (GitHub first). Provider-specific
   fields live in an `extras` bag on the normalized ticket.
6. **The app is the long-lived process** (A6). It owns polling, notification and settling
   on startup. Runs are child processes that outlive the window only if the user opts in
   (open decision, see below).
7. **Prompts are data with tests** (I2). Each run kind has a prompt builder and tests that
   guard the hazard behind each policy.
8. **Nothing proprietary in the repository** — no company names, ticket keys or internal
   hostnames, in code, fixtures, tests, docs or history. Fixtures are synthetic.

## Core modules

### model
Plain types and small pure helpers. `WorkItem { id, ticket?: TicketRef, title, kind,
createdAt }`, `Run { id, workItemId, kind, status, startedAt, finishedAt?, branch,
checkout, outcome?, usage? }`, `Draft { id, workItemId, kind, body, status }`, `Score`.
Run kinds: implement, spike, refine, decompose, review, reply, fix_checks, address_comments.

### store
`Store` interface plus a SQLite implementation. All writes go through transactions. Reads
return plain objects. Migrations are ordered SQL strings with a version table. An in-memory
SQLite instance is used in tests.

### runs
`parseStream(lines)` → events. `classifyOutcome(events, exitCode)` → `Outcome`
(`complete | blocked | failed | stopped` plus a reason: `success`, `turn_limit`,
`api_error`, `crashed`, `signalled`, `unknown`). `aggregateUsage(runs)` sums cost and
tokens; absent figures stay absent. `settle(run, evidence)` implements A4.

### scoring
`Rubric` (list of `Check`) and `audit(ticket, rubric, context)` → `{ readiness, hygiene,
results[] }`. A check returns `pass | fail | skipped` (G3). Each check has `dimension`,
`weight`, `asks`, `convention` (G4) and optional `appliesTo`/`notFor`. Grades per dimension
with separate vocabularies (G1). Extension points: disable, reweight, declarative checks,
modules, all validated and degrading (G10).

### risk
`matchSensitive(files, entries)`, `parseSensitiveFile(text)`, built-in entries, and
`gradeRisk(facts)` → `low | medium | high` with the driving reason (E1, E2). The caller
supplies facts counted from the pull request's full file list; nothing here asks a model.

### tickets, forge, agents
Interfaces only in this repository's first slices, plus in-memory fakes used by tests.
Adapters arrive as their own packages so a team can ship with only the providers it uses.

## Open decisions

1. **Do runs survive closing the app?** Default proposal: no, runs are tied to the app,
   and on next start they are settled from their recorded evidence (A4). Detached runs add
   a supervisor and failure modes; revisit when there is a real need.
2. **Embedded terminal vs. rendered stream.** Default proposal: render the event stream
   (timeline, tool calls, final message) and offer "open checkout in editor". An attachable
   pty comes later if people want to take over a run.
3. **Run launcher.** The agent is an external command-line program whose invocation lives
   behind `AgentRunner`, so the vendor is replaceable and testable.
4. **Where drafts live.** Pending reviews are held by the forge; Jidoka keeps a local copy
   and the briefing. Local copy is a cache, the forge is the source of truth.
5. **Risk beyond paths, size and tests** (churn, coverage delta, incident history) needs
   data sources; defer until the basics are trusted.

## Build order

1. core: model, store, run outcome (this slice)
2. core: scoring, fixtures, tripwire; risk
3. core: prompt builders for each run kind, with hazard tests
4. adapters: forge-github (gh), tickets-jira, agent-cli
5. app: shell, inbox, work item view, review draft flow
6. tickets-github; polish; packaging
