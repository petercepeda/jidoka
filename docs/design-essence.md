# Jidoka — design essence

Status: draft 1, for the author to correct before anything is built on it.

## What this document is

A product-neutral statement of the principles Jidoka is built on. It was written
from lessons learned running AI coding agents against real tickets and pull
requests. Every scenario below is invented to illustrate a principle; none is a
record of a real ticket, repository, team or employer. Nothing here should name a
company, a tracker project, a ticket key, an internal tool or a hostname.

## Thesis

Jidoka means automation with a human touch: the machine works on its own, stops
when something is abnormal, and a person decides. For software work that means:

- Agents do the reading, drafting, running and checking.
- The person does the deciding: what to build, whether it is right, whether it
  ships, and what is said under their name.
- The tool's job is to put the right decision, with the right context, in front of
  the person at the right moment, and to make the agent's work cheap to inspect.

The unit of work is not a file or an editor tab. It is a work item: a ticket, the
branch and checkout that hold its code, the runs an agent has made on it, the pull
request that results, and the review drafts around it.

## Core concepts

- **Work item**: the thread that links a ticket, a branch, a checkout, runs, a pull
  request and review drafts. Everything else hangs off it.
- **Run**: one agent process working in one isolated checkout. Short, visible,
  interruptible. Many runs can belong to one work item.
- **Kind**: what a run is for. Implement, spike (research), refine (propose better
  ticket text), decompose (split into subtasks), review (draft a review of someone
  else's pull request), reply (draft answers to authors), fix-checks, address-comments.
- **Draft**: anything an agent proposes that will carry a person's name or change a
  shared system. Drafts are inspected and submitted by a person.
- **Scores**: readiness (can an agent execute this?), hygiene (is it well formed?),
  risk (how much attention does this change deserve?). Never blended.

## Principles

Each has a rule, the reason, an illustrative scenario, and what it means for the build.

### A. Runs and state

**A1. A run says how it ended, and the tool believes it.**
Rule: Read the outcome from the agent's structured closing event, not from prose or
exit codes alone. The exit code says whether a run is over; the closing event says
why it stopped and what it spent.
Why: Inferring status from the tail of a log (does it end in a question mark?) is
wrong often enough to matter.
Scenario: A run exits non-zero twice. One ran out of its turn budget halfway through
and should be resumed; the other asked for a model that does not exist and will fail
identically every time. Only the structured reason tells them apart.
Build: Persist the event stream per run. Derive status from it. An error flag
overrules a "success" subtype. Distinguish "hit the turn limit" from "crashed" from
"could not start", and word the notification differently for each.

**A2. A task is a branch, not a session.**
Rule: Every continue, retry and resume is a new run on the same branch. Group runs
under the work they belong to; the card is headed by the newest run.
Build: Group by workspace plus branch. Totals (cost, tokens) are summed across the
group; turns are shown per run only, because per run they are a budget and summed
they mean nothing.

**A3. Where the work landed is discovered, not assumed.**
Rule: A run may leave its checkout. When it ends, find the repository and branch the
work actually went to and use those for pull-request lookups and resumes.
Build: Record the working directory seen in the run's transcript events. Keep both
the intended and the effective location.

**A4. Stored state is a cache of reality and must be settled.**
Rule: On startup, settle runs still marked running from what they recorded before
the app went away (closing event first, exit code otherwise). A run that finished
cleanly while the app was closed is complete, not stopped.
Build: Atomic state writes (temp file plus rename); a reader must never see a
truncated file. Cost or token figures that were never recorded are absent, not zero.

**A5. Costly or consequential automation is off by default and bounded when on.**
Rule: Automatic fixing of failing checks, if offered, acts only on the transition into
failure, at most once per pull request, never onto a live run on the same branch, and
never on a draft.
Scenario: A fix pushes, checks run again and are still red. That is a new failing
commit, and without the once-per-pull-request rule it would loop all afternoon.
Build: Manual buttons have no such limit, since a person asks each time. Any button
that costs money or takes minutes says so, disables itself while it runs, and refuses
a duplicate concurrent run for the same work item and kind.

**A6. One process owns background work.**
Rule: Only one instance polls and notifies for a given work item.
Build: The desktop app is a single long-lived process with a single-instance lock.
Notifications fire once per transition (conflicts, changes requested, new comment,
checks failed, merged, closed), keyed to the newest comment's timestamp rather than
a count, because a count can stay still while something new arrives.

**A7. Never silently run weaker than asked.**
Rule: If policy forbids the permission mode an unattended run needs, fall back to the
next mode and say so. Otherwise the run refuses every edit and ends "complete" having
changed nothing.

### B. Starting work

**B1. New work starts from the remote's current base branch.**
Rule: Fetch, then cut from the remote base branch, not from whatever the working copy
has checked out. Starting from a feature branch drags unrelated commits into the pull
request; starting from a stale main reintroduces fixed bugs.
Build: Find the base from the remote's default, then common names, then ask the
remote. Every step may fail; fall back to last-fetched state, then to HEAD, and tell
the person when the fallback changes the outcome.

**B2. A continuation lands on the existing branch.**
Rule: Fetch and fast-forward only when it is a clean fast-forward and no checkout
holds the branch. Behind: move it. Ahead: leave it (unpushed work). Diverged: leave it
and warn, because picking a side loses someone's commits. Checked out elsewhere: skip.

**B3. Plan first, or go.**
Rule: Two modes. Auto-pilot reads the ticket and implements. Plan-first replies with
understanding, approach and open questions, and ends on a question so the run stops as
blocked for approval. Whether a ticket has enough to go on is a judgement for the run,
not a check against which fields are filled in.
Chosen by the person: there is one Build button, and the work just starts. The run settles open
questions itself and records what it decided in the pull request. It stops with a plan only when
nothing in the ticket or the code settles the matter and a wrong guess would be costly (data,
access or money, an outside dependency, clearly different readings, or far more work than the
ticket suggests). The plan carries the run's own choices, so approving it needs no answers.
Anything the person adds while approving is an instruction, and the build follows it.
Rule: Answering a question is not approving the plan. When a plan-first run returns
forks and the person picks options, ask for the revised plan, not for code. Record on
the work item that plan approval is still pending, so it holds across later runs.
Scenario: Two answered questions were enough to send a plan-first run straight into
implementing a plan nobody had read, because the approval state lived in the prompt
rather than on the record.

**B4. Keep tool bookkeeping out of the repository.**
Rule: Checkouts live inside the workspace so they share tooling and caches, but the
tool's directory is excluded through the clone's local exclude file, never a tracked
ignore file. Editor watcher and search exclusions go in user settings, not in the
workspace's tracked settings, where they could be committed by accident.

### C. Pull requests

**C1. A work item's pull request must be proven, not guessed.**
Rule: Take what the run reported opening; else look up by head branch; only then search
by ticket key, and a search hit is not evidence on its own. A searched pull request
must name the ticket in its title, body or branch, on token boundaries, so key 386
cannot claim key 3868's work.
Scenario: A tracker search matched a number inside an unrelated, merged pull request
and the card offered a stranger's pull request for a day.
Build: Kinds that never produce code (spike, refine, decompose, review) are excluded
from pull-request discovery. The exclusion is load-bearing: otherwise a spike adopts
the implementation pull request for its ticket and starts counting someone else's
checks and comments.

**C2. Three kinds of feedback, and unresolved is the real question.**
Rule: Track failing checks, review threads, and check annotations (findings attached
to lines of the diff by a check, which have no author, thread or resolved state, and
can exist on a check that passed). Resolved state, not comment count, decides whether
a thread needs anything. A thread whose lines moved still counts.
Build: Unresolved threads need a graph query; the simple pull-request view cannot
answer it. Remember which annotations a session has already been sent to judge so the
same one is not re-judged on every push. Absent annotations (query failed) are not the
same as zero.
Note: Replying to a thread does not resolve it, and only a person can. The badge may
stay up after a session until someone ticks threads off. That is the honest accounting.

**C3. Reviewer comments are questions first.**
Rule: When addressing a reviewer's comment, the run first establishes why the code is
the way it is, then replies with that intent instead of complying when the change would
break a passing check, re-break one the branch was changed to fix, contradict the
ticket's acceptance criteria, or when the reviewer looks to be missing context. It
edits only when confident the change is right on the merits. Every thread gets a reply
either way.
Scenario: A reviewer asks "why not inline this helper?" The helper exists because a lint
rule fails otherwise. Complying would silently re-break the build.
Note: This applies to reviewers' comments. The person's own redirections are
instructions, not opened for debate.

**C4. Fix the cause, not the check.**
Rule: A fix-checks run reads the failing checks off the pull request now, names them,
finds the real failure output, and fixes the cause. It does not weaken, skip or delete
the check.

### D. Agent speech under a person's name

**D1. Say it was an agent.**
Rule: Anything the agent posts through the person's credentials ends with one fixed line
disclosing that. Signing beats ghost-writing: a reviewer can tell which replies a person
stands behind, and the person's own comments read as a second voice rather than more of
the same.
Build: The line is a literal in one place, not worded by each run. It goes on comments
only, not on commit messages or pull request descriptions, where it would follow the
work into history. Make it configurable and, for reviews, put it once on the summary.

**D2. Draft, never post.**
Rule: A drafted review is created as a pending review that only the person can see. The
agent never submits, approves, requests changes or resolves anything. Those decisions
are the person's, and the comments go out under their name.
Build: If a pending review already exists (only one is allowed), stop and say so rather
than replace it. Replies to authors attach to the pending review through the graph API,
because the simple reply endpoint posts immediately; if that fails, put the text in the
final message, not another posting path.
Exception, chosen by the person: when they pick review threads on their own pull request and
ask for them to be addressed, the replies to those threads are posted as the run finishes,
with the byline. The picking is the approval. Nothing else is posted: new review comments
stay pending, and resolving threads, approving and requesting changes stay the person's.
Text written for GitHub is checked for markdown hazards first (bare HTML tags, at-mentions).

**D3. Tone follows how much it matters.**
Rule: Every drafted comment opens with a label that sets its register: Blocker and Issue
are direct (what goes wrong, what to do); Suggestion and Nit are light, a hint or
question, with a one-click suggested change when mechanical; Question asks properly when
intent is unclear; Praise is one specific sentence.
Rule: Length caps are on explanation, per label (Blocker 3 sentences, Issue 2, Question
2, Suggestion 1, Nit 1, Praise 1). The fix itself is outside the cap. A link is allowed
only to something the run has confirmed exists.

**D4. The reviewer can be wrong.**
Rule: When replying to an author, check their answer against the code. If they fixed it,
acknowledge briefly. If they explained why it is right and they are, concede plainly. If
the disagreement stands, say why once; let a nit or suggestion go.

**D5. A briefing for the reviewer, not the author.**
Rule: Each drafted review opens with a short briefing visible only in the app: what the
change does and why, where to look first, what the run is unsure about (read in the code
versus inferred), and what to check by hand before submitting. It exists so the model's
confidence is not mistaken for a verdict.

### E. Risk

**E1. Risk is likelihood times impact, counted by software.**
Rule: The grade is the higher of how likely the change is to be wrong (size, how many
top-level areas it spreads across, whether tests changed with it) and how bad it would
be if it were (sensitive paths touched, how hard to undo). A small change to a payments
path can outrank a large one to the docs.
Build: Counts and matches are computed from the full file list and handed to the run as
facts. A grade built on figures the model estimated itself differs between two runs of
the same review. The grade says where to look first; it never approves or blocks.

**E2. The list of sensitive paths is team policy, read from a trusted place.**
Rule: The list lives in a committed file in the repository and is read from the pull
request's base branch, never the head, so a change cannot edit the list and grade itself
down. A change to the list file is always flagged high.
Rule: Always say where the list came from: the repo's file, the tool's short built-in
list (migrations, auth, CI workflows, container and infrastructure definitions, lockfiles,
environment files), or the run's own judgement. A default must never read as team policy.
Rule: "No such file" and "could not ask" are different. Never tell a reviewer a careful
list does not exist because a lookup failed. One bad entry is skipped and reported, not
a reason to discard the rest. Keep the list short; if everything is sensitive the grade
says nothing.

### F. Prose sessions: spike, refine, decompose

**F1. Their deliverable is text.**
Rule: These runs read as much as they need and change nothing: no branch, no commit, no
pull request. The final message is the deliverable, captured verbatim on the work item. A
run that finishes with nothing to say is a success, and "finished empty" is recorded
differently from "not finished".

**F2. Recommendation first, evidence second, limits third.**
Rule: Spike output has three parts in order: a plain-language recommendation for whoever
decides (about 150 words, no code names), the evidence with files and line numbers for
whoever acts, and an explicit statement of what it did not establish, required even when
the answer is clear. Numeric limits are used because vaguer wording did not hold (about
700 words overall). If the work is more than one piece, end with a recommended split.
Rule: A spike also judges the ticket: where it asks for more than the goal needs, or
prescribes a mechanism where only the outcome matters, say so and say whether that comes
from the code or from general practice. Before settling, look for what has already been
tried or decided, and name any decision it goes against.

**F3. Read the remote's current base branch.**
Rule: A spike reads a detached checkout of the freshly fetched base branch. Unmerged work
is read only when the question is about it and is labelled unmerged. Other repositories
are read from their own remote base, not from whatever their working copy has checked out.

**F4. Follow-ups carry the previous findings.**
Rule: Each run is a fresh process with no memory. A reply to a spike sends the prior
findings word for word and asks for a complete revised version, not a reply, because the
new text replaces the old.

**F5. Provenance on every proposed line.**
Rule: A refinement says where each proposed line comes from: stated in the ticket,
derived from the code or its history (naming the file or commit so a reader can check),
or proposed by convention because nothing says it. A gap that none of these can fill
stays a visible open question for the ticket's owner. An invented requirement gets
built; a visible gap gets asked about.
Rule: A refinement never decides what is the team's to decide: scope, priority, or which
of two designs to take. Its output is headed "Proposed text", not "Findings", because the
two are trusted differently.

**F6. Decomposition output is parsed, so its shape is a contract.**
Rule: Each level-three heading is a subtask's title and what sits under it is its
description; anything above the first heading is an overview for the reviewer. Split along
seams, not layers; prefer fewer pieces; a ticket already small enough comes back as one;
a choice nobody has made stays a question.

**F7. Open decisions are structured so they can be answered.**
Rule: A proposal that leaves real choices lists them (2–5 concrete options each, one
marked recommended) in a machine-readable block. The app walks the person through the
choices (each skippable), then starts a second session with the first brief, the first
draft and the decisions, labelling what follows from them. The block is stripped from
anything sent to the tracker. Estimates and ownership stay as prose.

**F8. Prose sessions never write to the tracker.**
Rule: They are told not to, even when they have the tools. Reporting belongs to whatever
asked for the work; two writers means duplicate comments nobody can attribute.

### G. Scoring tickets

**G1. Two scores, because they are two questions.**
Rule: Readiness asks whether an agent can execute the ticket without stopping to ask.
Hygiene asks whether it is well formed by the conventions a team grooms against. They
disagree often, and one blended number hides which problem you have.
Scenario: One ticket is immaculately groomed (every field, a description, an estimate) but
is a spike with no question in it. Another is a stack trace with no stated value, no
estimate and no owner, yet carries everything a run needs. A blended score calls both
mediocre and tells you nothing.
Build: Queue order, row colour and the gate to start a run follow readiness alone.
Hygiene is reported, never gating. The two use separate grade vocabularies, because "not
ready" is right for a run-blocking gap and wrong for merely ungroomed.

**G2. Detail is not readiness.**
Scenario: A ticket specifying source and target for five layers is the most thorough in a
sample and the most expensive to run, because it asks for five things at once. A
three-sentence ticket with one acceptance criterion runs clean. Scoring must be able to put
the short one above the long one.

**G3. "Not checked" is not a pass.**
Rule: A check that cannot decide is skipped, stays out of the score, and is reported as
not checked. "The ticket does not say" and "we never asked" are different findings and only
one is the ticket's fault. A field is judged only if it was actually requested.

**G4. Every check cites a convention.**
Rule: Each check names the established practice it comes from (INVEST, Definition of Ready,
acceptance-criteria practice, defect-report conventions, timeboxed spikes, change-management
reversibility). That makes an ask arguable rather than arbitrary. Local run history may be
attached as evidence, labelled as local, and is never a check's sole justification. A check
justified only by "it happened to us once" is a check to delete.

**G5. A tripwire against drift.**
Rule: Keep a small set of fixtures with known outcomes and assert two things on readiness:
every ticket that stalled fails the check that explains the stall, and no ticket that ran
clean scores below one that stalled. If a rubric change breaks that, the change contradicts
observed outcomes, however reasonable it sounds. The tripwire is not a source of criteria:
a handful of tickets from one team cannot define quality. It is scoped to readiness only.

**G6. Calibrate on first runs of implementation work only.**
Rule: Only the oldest implementation run of a ticket is evidence about the ticket's text.
Later runs are review rounds or fixes; prose sessions are not implementation attempts. Run
count is not a quality signal: one ticket took many runs entirely in healthy review rounds,
another's failures died before recording a turn.

**G7. Checks the catalogue should contain (as questions).**
Readiness: names something in code; what it names exists, in one repository; says how you
would know it worked (a crash states its own success condition); says what happens when it
goes wrong; says who undoes it (a change that turns something off names what turns it back
on); one deliverable; names what it waits on; can be reproduced (bugs); asks one answerable
question (spikes); says whether tests are in scope; criteria are checkable, not feelings;
can be verified without a live dependency.
Hygiene: says why it matters; has a description; has an estimate; has a priority; hangs off
a parent; has a component or label; has an owner; spikes are timeboxed.
Some checks need a model to read the ticket (for example, whether a ticket that replaces
something while keeping the old path alive says how the two are chosen between). Declare
them as unanswered rather than implementing them badly with keywords.
Note: scope checks by issue type with both "applies to" and "not for"; a type nobody has
invented yet should inherit the general checks rather than escape them.

**G8. Skip containers.**
Rule: Epics and initiatives are not work; every readiness question is asked of their
children. Filter after the search, not in the query, because a "not in" clause errors on
projects with no type of that name.

**G9. Cross-repository tickets are a finding.**
Rule: Resolve the paths a ticket names against tracked files in the configured repositories.
A path that resolves only in a repository other than the primary one means one run cannot do
this ticket. A ticket whose components match no configured product is left unchecked on
purpose, not handed to the first product in the list.

**G10. The rubric is extensible and degrades, never crashes.**
Rule: Teams can disable a check, reweight it (zero means report but do not score),
declare new checks from patterns with no code (any, all, none, required section, required
field), or load modules. Every extension is validated on the way in. A bad one is dropped
and the reason shown above the list, because a check that silently did not run looks
exactly like a check that passed. Nothing about the criteria may be hard-wired to one
team, project or repository.

### H. Writing to the tracker

**H1. Few writes, all reviewed.**
Rule: Only three kinds of write exist: add a comment, replace a description, create
subtasks. Each goes through one function behind a review-then-confirm step that names
exactly what will happen and who will see it (a comment is visible to everyone who can see
the ticket and mailed to watchers). The tool does not transition, assign, estimate or link.
Those are decisions with owners.
Rule: The document that gets posted is the document the person has read. If a note for a
ticket is already open, post that, edits included, rather than regenerating. The ticket a
document belongs to is read from the document's own heading, so an edited or copied note
still goes to the right ticket. Different document kinds are told apart by fixed headings,
so a subtask list cannot be posted as a comment.

**H2. Overwrites keep what they overwrite.**
Rule: Replacing a description appends the old text under an "Original description"
heading. A proposal's own title and bare "Summary" heading are stripped first, since the
tracker already shows the key. After a write, the badge changes from "proposed" to
"applied". A proposal counts as applied if the ticket's description carries the generated-by
line naming that exact session.

**H3. Creation is idempotent and bounded.**
Rule: Look up the project's subtask type (it is named differently on different sites)
and the subtasks the ticket already has. Show every title to be created and every one
skipped. Skip titles that already exist so a retry after a partial failure completes the
list rather than duplicating its front. Create one at a time; stop at the first failure and
say exactly what was created; delete nothing on failure; cap per click. Refuse when the
ticket is itself a subtask or the project has no subtask type. The person can edit the list
as a document first, and creating again creates what the document says.

**H4. Round-trip fidelity.**
Rule: Converting markdown to the tracker's document format must never drop a word. A lost
line there is a false record of what was posted, not a cosmetic bug. Read ticket
descriptions exactly as a run would receive them, so the audit judges the same text.

### I. Robustness and tone of the product

**I1. Everything that shells out or reaches the network degrades.**
Rule: A missing repository, a checkout mid-rebase, an expired credential or an offline
network leaves a result shorter, never broken. A failed query is absent, not empty.

**I2. Prompts are the product.**
Rule: Most of what the tool does well or badly on a real ticket is the wording of the
prompts it sends. Treat a prompt change as a product change, not a refactor, and give each
policy above (C3, D1, D3, F2, F5) a test that guards the hazard it exists for.

**I3. No code in rendered pages, only data.**
Rule: The host renders markup and passes data as JSON; page code is a real source file,
bundled, never a template string. One bad escape sequence inside a string once killed every
button in a panel, invisibly to the type checker. Tests assert the page loads its bundle
under its security policy, that the element ids the script attaches to exist, and that the
embedded payload parses in every mode. A renamed button is a dead button.

**I4. Comments and tests say what hazard they guard.** Test titles are prose. A code
comment names the failure that motivated the code.

**I5. Credentials are stored once.** A second copy of a token is a second place for it to
leak from and go stale. Config shown in a document or log is always redacted.

## What Jidoka drops from its sources

- The names, branding and extension-host architecture of both predecessors.
- Any binding to one tracker's data model. Jira is the first provider; the model must
  not assume it.
- Any binding to one company's CI, code-quality service, cloud auth or hosting.
- The split into two programs with one depending on the other's private files.
- Terminal-per-run in an editor as the only view of a run.

## Decisions Jidoka must make that its sources did not

1. A single work-item model that owns state, replacing task files keyed by ticket key.
2. A ticket-provider interface and a provider-neutral ticket shape, with extras kept in a bag.
3. A single local store with transactions (the sources used one JSON file per run; fine
   at small scale, racy with many concurrent agents).
4. Whether runs survive the app closing (detached processes versus tied to the window).
5. Whether the merge-risk grade grows beyond paths, size and tests into churn, coverage
   delta and incident history, and where that data comes from.
6. How the desktop app embeds a live terminal or stream for a run.
7. A unified inbox: reviews waiting on me, tickets needing refinement, runs awaiting
   approval, with one decision surface and one place to resume.

## Fixture design (replaces real tickets)

Synthetic tickets that reproduce properties, not content:

- Long and over-scoped: names five layers with exact paths and symbols, asks for all of
  them. High detail, low readiness (one deliverable fails).
- Short and clean: three sentences, one checkable criterion. Lower hygiene, high readiness.
- Reversible-change pair: one ticket turns something off and names nothing that turns it
  back on; its counterpart links back and states how to undo.
- Spike with no question; spike with a question but no timebox.
- Bug with a trace and no stated value (high readiness, low hygiene).
- Ticket naming a path that exists only in a different repository.
- Ticket whose acceptance criteria are adjectives ("clean", "modern", "handled gracefully").
- Ticket that replaces a system while keeping the old one, with and without a rule for
  choosing between them (the case no keyword check can separate).
- Two tickets each stating an estimate in different custom fields.

Each fixture carries the outcome it is meant to reproduce (ran clean, stalled, stalled and
why) so the tripwire in G5 can be asserted. All text is authored fresh.
