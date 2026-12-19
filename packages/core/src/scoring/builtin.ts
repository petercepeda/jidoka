import type { Ticket } from '../tickets.js';
import type { Check, CheckOutcome } from './types.js';
import { acceptanceCriteria, hasStackTrace, hasErrorText, isAnchored, namedPaths, newPaths } from './text.js';

const pass = (detail?: string): CheckOutcome => (detail ? { status: 'pass', detail } : { status: 'pass' });
const fail = (detail?: string): CheckOutcome => (detail ? { status: 'fail', detail } : { status: 'fail' });
const skip = (detail?: string): CheckOutcome => (detail ? { status: 'skipped', detail } : { status: 'skipped' });

const body = (t: Ticket) => `${t.title}\n${t.description}`;
const isCrash = (t: Ticket) => t.type === 'bug' && (hasStackTrace(body(t)) || hasErrorText(body(t)));

// ------------------------------------------------------------------ readiness

const anchored: Check = {
  id: 'anchored', dimension: 'readiness', weight: 20,
  title: 'Anchored in code',
  asks: 'Name at least one file, symbol, endpoint or error message the work touches.',
  convention: 'Specification by example: a requirement tied to something concrete can be checked; one tied to nothing cannot.',
  evaluate: (t) => (isAnchored(body(t)) ? pass() : fail('nothing concrete is named')),
};

const anchorsResolve: Check = {
  id: 'anchors-resolve', dimension: 'readiness', weight: 20,
  title: 'What it names exists, in one repository',
  asks: 'Fix the paths that do not exist, and say which repository the work belongs to.',
  convention: 'Definition of Ready: dependencies identified. A path that resolves nowhere, or only in another repository, makes the ticket impossible for one session to complete.',
  evaluate: (t, ctx) => {
    const paths = namedPaths(body(t));
    if (paths.length === 0) return skip('no paths named');
    if (!ctx.resolvePaths) return skip('no repository mapping configured');
    const r = ctx.resolvePaths(paths);
    if (!r) return skip('paths could not be resolved');
    const fresh = newPaths(body(t));
    const missing = r.missing.filter((p) => !fresh.has(p));
    if (missing.length > 0) return fail(`not found: ${missing.join(', ')}`);
    if (r.onlyElsewhere.length > 0) return fail(`only in another repository: ${r.onlyElsewhere.join(', ')}`);
    if (r.missing.length === paths.length) return skip('every file named is one to create'); // nothing here could be looked up (G3)
    return pass();
  },
};

const criteria: Check = {
  id: 'criteria', dimension: 'readiness', weight: 20,
  title: 'Says how you would know it worked',
  asks: 'Add acceptance criteria that name an observable outcome.',
  convention: 'Acceptance-criteria practice (Given/When/Then; INVEST: Testable). A crash states its own success condition, so it is not asked.',
  evaluate: (t) => {
    if (isCrash(t)) return skip('a crash states its own success condition');
    return acceptanceCriteria(t.description) ? pass() : fail('no acceptance criteria');
  },
};

const failureCase: Check = {
  id: 'failure-case', dimension: 'readiness', weight: 10, notFor: ['spike'],
  title: 'Says what happens when it goes wrong',
  asks: 'Add at least one criterion for the failure or edge case (invalid input, empty result, timeout, no permission).',
  convention: 'Acceptance-criteria practice: criteria cover negative cases, not only the happy path.',
  evaluate: (t) => {
    const c = acceptanceCriteria(t.description);
    if (!c) return skip('no acceptance criteria to read');
    return /\b(error|invalid|fail(s|ure|ed)?|empty|timeout|time out|unauthori[sz]ed|forbidden|not found|not_found|missing|denied|reject|edge case|offline|retry|unavailable|unreachable|expired|expires|exceeds?|quota|rate limit)\b/i.test(c)
      ? pass()
      : fail('criteria name no failure case');
  },
};

const turnsOff = /\b(disable|turn(ing)? off|switch(ing)? off|shut(ting)? down|deprecate|decommission|remove the (flag|job|feature)|kill switch|stop (the )?(job|sync|service))\b/i;
const undo = /\b(re-?enable|turn(ed|ing)? back on|switch(ed)? back on|roll ?back|revert|restore|undo|reverse|counterpart|to turn it (back )?on)\b/i;

const reversible: Check = {
  id: 'reversible', dimension: 'readiness', weight: 20,
  title: 'Says who undoes it',
  asks: 'Say what turns this back on, or link the ticket that does.',
  convention: 'Change-management practice: a change that alters state declares how it is reversed.',
  evaluate: (t) => {
    const text = body(t);
    if (!turnsOff.test(text)) return pass('turns nothing off');
    if (undo.test(text)) return pass();
    if (t.links.some((l) => l.relation === 'relates' || l.relation === 'blocks' || l.relation === 'blocked_by')) return pass('linked to a related ticket');
    return fail('turns something off and names nothing that turns it back on');
  },
};

const LAYERS = [/\b(front-?end|ui|screen|component)\b/i, /\b(back-?end|server|service|api|endpoint)\b/i, /\b(database|schema|migration|table)\b/i,
  /\b(infra(structure)?|deploy(ment)?|pipeline|terraform|docker)\b/i, /\b(docs?|documentation|readme)\b/i, /\b(mobile|ios|android)\b/i];

const oneDeliverable: Check = {
  id: 'one-deliverable', dimension: 'readiness', weight: 20,
  title: 'One deliverable',
  asks: 'Split this into separate tickets, one per independently shippable piece.',
  convention: 'INVEST: Small. A ticket that asks for several layers at once is several tickets.',
  evaluate: (t) => {
    const text = body(t);
    const layers = LAYERS.filter((r) => r.test(text)).length;
    const alsos = (text.match(/\b(and also|in addition|as well as|while we'?re at it|plus,)\b/gi) ?? []).length;
    if (layers >= 4) return fail(`touches ${layers} layers`);
    if (alsos >= 2) return fail('several separate asks joined together');
    return pass();
  },
};

const waitingOn: Check = {
  id: 'waiting-on', dimension: 'readiness', weight: 15,
  title: 'Names what it is waiting on',
  asks: 'Link the ticket this depends on, or say that it is done.',
  convention: 'Definition of Ready: dependencies identified. INVEST: Independent.',
  evaluate: (t) => {
    const prose = /\b(blocked by|depends on|waiting (on|for)|needs? .* to (land|merge|ship)|after .* (lands|merges|ships)|once .* is (done|merged))\b/i.test(body(t));
    if (!prose) return pass('no dependency stated');
    const linked = t.links.some((l) => l.relation === 'blocked_by');
    return linked ? pass() : fail('a dependency is stated in prose with no linked ticket');
  },
};

const reproducible: Check = {
  id: 'reproducible', dimension: 'readiness', weight: 20, appliesTo: ['bug'],
  title: 'Can be reproduced',
  asks: 'Add a stack trace, an error message, ids, or steps to reproduce.',
  convention: 'Defect-report conventions (IEEE 1044, ISTQB): steps to reproduce, actual versus expected, evidence.',
  evaluate: (t) => {
    const text = body(t);
    const evidence = hasStackTrace(text) || hasErrorText(text) || /steps to reproduce|to reproduce:/i.test(text)
      || /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i.test(text);
    return evidence ? pass() : fail('no evidence a person could follow');
  },
};

const spikeQuestion: Check = {
  id: 'spike-question', dimension: 'readiness', weight: 20, appliesTo: ['spike'],
  title: 'Asks one answerable question',
  asks: 'State the question this spike answers, and what would count as an answer.',
  convention: 'Timeboxed spikes (XP): a spike states its question and what would answer it.',
  evaluate: (t) => (/\?|\b(question|we need to (know|decide|find out)|determine whether|find out (whether|if|how))\b/i.test(body(t)) ? pass() : fail('no question in it')),
};

const testScope: Check = {
  id: 'test-scope', dimension: 'readiness', weight: 10, notFor: ['spike'],
  title: 'Says whether tests are in scope',
  asks: 'Say whether tests are expected, and of what kind.',
  convention: 'Definition of Done: the testing expectation is explicit.',
  evaluate: (t) => (/\b(tests?|specs?|coverage|unit|integration|e2e|qa)\b/i.test(body(t)) ? pass() : fail('tests unmentioned')),
};

const VAGUE = /\b(modern|clean|nice|intuitive|user-?friendly|robust|seamless|better|improved|gracefully|polished|snappy|fast enough|good)\b/i;

const checkable: Check = {
  id: 'checkable', dimension: 'readiness', weight: 5,
  title: 'States criteria as something to check, not a feeling',
  asks: 'Replace adjectives with something observable: a value, a message, a state, a threshold.',
  convention: 'Acceptance-criteria practice: criteria name observable outcomes.',
  evaluate: (t) => {
    const c = acceptanceCriteria(t.description);
    if (!c) return skip('no acceptance criteria to read');
    if (!VAGUE.test(c)) return pass();
    const concrete = /\d|`[^`]+`|"[^"]+"|\b(returns?|shows?|displays?|status|responds?|emits?|writes?)\b/i.test(c);
    return concrete ? pass() : fail('criteria reduce to an adjective with nothing to check it against');
  },
};

const verifiableLocally: Check = {
  id: 'verifiable-locally', dimension: 'readiness', weight: 5, notFor: ['spike'],
  title: 'Can be checked without a live dependency',
  asks: 'Name a local way to verify: a command, a mock, a seed, a fixture.',
  convention: 'Testability: verification that needs a live environment cannot be run by an agent or in CI.',
  evaluate: (t) => {
    const text = body(t);
    const live = /\b(in (staging|production|prod)|manually|by hand|on prod|against (staging|production))\b/i.test(text);
    const local = /\b(mock|stub|fixture|seed|unit test|local(ly)?|test command|`(npm|yarn|make|pytest|rspec|go test|cargo test)[^`]*`)/i.test(text);
    if (!live && !local) return skip('verification is not described');
    return local ? pass() : fail('verification is only possible against a live environment');
  },
};

// ------------------------------------------------------------------ hygiene

const needsField = (t: Ticket, f: Ticket['fetched'][number]) => t.fetched.includes(f);

const why: Check = {
  id: 'why', dimension: 'hygiene', weight: 20,
  title: 'Says why it matters',
  asks: 'Say who benefits and why now ("so that ...").',
  convention: 'User-story practice (INVEST: Valuable): the value is stated.',
  evaluate: (t) => (/\b(so that|in order to|because|so we can|to (reduce|avoid|improve|prevent|enable)|motivation|impact)\b/i.test(body(t)) ? pass() : fail('no stated value')),
};

const described: Check = {
  id: 'described', dimension: 'hygiene', weight: 15,
  title: 'Has a description',
  asks: 'Add a description.',
  convention: 'Definition of Ready: described.',
  evaluate: (t) => (t.description.trim().length >= 40 ? pass() : fail('title only or nearly')),
};

const estimated: Check = {
  id: 'estimated', dimension: 'hygiene', weight: 15, notFor: ['epic'],
  title: 'Has an estimate',
  asks: 'Add an estimate.',
  convention: 'Definition of Ready: estimated (INVEST: Estimable).',
  evaluate: (t) => (!needsField(t, 'estimate') ? skip('estimate field was not requested') : t.estimate !== undefined ? pass() : fail()),
};

const prioritised: Check = {
  id: 'prioritised', dimension: 'hygiene', weight: 10,
  title: 'Has a priority',
  asks: 'Set a priority.',
  convention: 'Definition of Ready: prioritised.',
  evaluate: (t) => (!needsField(t, 'priority') ? skip('priority field was not requested') : t.priority && !/^none$/i.test(t.priority) ? pass() : fail()),
};

const hasParent: Check = {
  id: 'parent', dimension: 'hygiene', weight: 10, notFor: ['epic'],
  title: 'Hangs off an epic or parent',
  asks: 'Link the ticket to its parent.',
  convention: 'Work-breakdown practice: work traces to a goal.',
  evaluate: (t) => (!needsField(t, 'parent') ? skip('parent field was not requested') : t.parentKey ? pass() : fail()),
};

const categorised: Check = {
  id: 'categorised', dimension: 'hygiene', weight: 10,
  title: 'Has a component or label',
  asks: 'Add a component or label.',
  convention: 'Backlog hygiene: tickets can be found and routed.',
  evaluate: (t) => {
    if (!needsField(t, 'components') && !needsField(t, 'labels')) return skip('components and labels were not requested');
    return t.components.length > 0 || t.labels.length > 0 ? pass() : fail();
  },
};

const owned: Check = {
  id: 'owned', dimension: 'hygiene', weight: 10,
  title: 'Has an owner',
  asks: 'Assign an owner.',
  convention: 'Definition of Ready: owned.',
  evaluate: (t) => (!needsField(t, 'assignee') ? skip('assignee field was not requested') : t.assignee ? pass() : fail()),
};

const timeboxed: Check = {
  id: 'timeboxed', dimension: 'hygiene', weight: 10, appliesTo: ['spike'],
  title: 'Timeboxed',
  asks: 'Say when to stop.',
  convention: 'Timeboxed spikes (XP): a spike says when to stop.',
  evaluate: (t) => (/\btime-?box|\b\d+\s*(h|hrs?|hours?|days?|d)\b|\bhours? max\b/i.test(body(t)) || t.estimate !== undefined ? pass() : fail('no timebox and no estimate')),
};

export const BUILTIN_CHECKS: Check[] = [
  anchored, anchorsResolve, criteria, failureCase, reversible, oneDeliverable, waitingOn, reproducible,
  spikeQuestion, testScope, checkable, verifiableLocally,
  why, described, estimated, prioritised, hasParent, categorised, owned, timeboxed,
];

/**
 * Questions that need a model to read the ticket. Declared and reported as unanswered rather than
 * implemented badly with keywords (G7): two tickets can read identically by every keyword and differ
 * in exactly the one fact that matters.
 */
export const TIER2: { id: string; title: string; reason: string }[] = [
  {
    id: 'selection-rule', title: 'Says how old and new are chosen between',
    reason: 'A ticket that replaces something while keeping the old path alive should state the rule that selects between them; no keyword separates a ticket that states it from one that does not.',
  },
  {
    id: 'scope-fit', title: 'Asks for what the goal needs',
    reason: 'Whether the ask is larger or more prescriptive than its goal needs requires reading intent.',
  },
];
