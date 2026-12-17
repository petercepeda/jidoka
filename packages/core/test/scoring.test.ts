import { test } from 'node:test';
import assert from 'node:assert/strict';
import { auditTicket, buildRubric, BUILTIN_CHECKS, GRADE_LABELS, skipContainers, sortByReadiness, TIER2 } from '../src/scoring/index.js';
import type { AuditContext, Check } from '../src/scoring/index.js';
import type { Ticket } from '../src/tickets.js';
import { byId, FIXTURES } from './fixtures/tickets.js';

const rubric = buildRubric().checks;

// Pretend one repository holds everything except the billing service, which lives elsewhere.
const ctx: AuditContext = {
  resolvePaths: (paths) => ({ missing: [], onlyElsewhere: paths.filter((p) => p.startsWith('services/billing/')) }),
};
const audit = (id: string) => auditTicket(byId(id).ticket, rubric, ctx);
const failed = (a: ReturnType<typeof audit>) => a.results.filter((r) => r.status === 'fail').map((r) => r.id);

test('every built-in check says which convention it comes from (G4)', () => {
  for (const c of BUILTIN_CHECKS) assert.ok(c.convention.length > 20, `${c.id} needs a convention`);
});

test('check ids are unique, so a result can always be traced to one check', () => {
  const ids = BUILTIN_CHECKS.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
});

// ------------------------------------------------------------------ the tripwire (G5)

test('every ticket that stalled fails the check that explains the stall', () => {
  for (const f of FIXTURES.filter((x) => x.outcome === 'stalled')) {
    const a = audit(f.id);
    for (const id of f.explainedBy ?? []) assert.ok(failed(a).includes(id), `${f.id} should fail "${id}" but failed [${failed(a).join(', ')}]`);
  }
});

test('no ticket that ran clean scores below one that stalled, on readiness (G5)', () => {
  const clean = FIXTURES.filter((f) => f.outcome === 'clean').map((f) => ({ id: f.id, s: audit(f.id).readiness.score! }));
  const stalled = FIXTURES.filter((f) => f.outcome === 'stalled').map((f) => ({ id: f.id, s: audit(f.id).readiness.score! }));
  const lowestClean = clean.reduce((a, b) => (b.s < a.s ? b : a));
  const highestStalled = stalled.reduce((a, b) => (b.s > a.s ? b : a));
  assert.ok(lowestClean.s >= highestStalled.s,
    `lowest clean ${lowestClean.id}=${lowestClean.s} fell below highest stalled ${highestStalled.id}=${highestStalled.s}\n` +
    FIXTURES.map((f) => `  ${f.id.padEnd(24)} ${f.outcome.padEnd(11)} R${audit(f.id).readiness.score} H${audit(f.id).hygiene.score}`).join('\n'));
});

test('the tripwire is scoped to readiness: the most groomed ticket stalled (G5)', () => {
  assert.equal(audit('overscoped-detailed').hygiene.score, 100);
  assert.equal(byId('overscoped-detailed').outcome, 'stalled');
});

// ------------------------------------------------------------------ two scores (G1, G2)

test('detail is not readiness: the thorough ticket outranks the short one on hygiene and loses on readiness (G2)', () => {
  const long = audit('overscoped-detailed');
  const short = audit('short-clean');
  assert.ok(long.hygiene.score! > short.hygiene.score!);
  assert.ok(long.readiness.score! < short.readiness.score!);
});

test('a crash with a trace is highly ready and poorly groomed: the two scores disagree on purpose (G1)', () => {
  const a = audit('bug-trace-no-value');
  assert.equal(a.readiness.grade, 'ready');
  assert.notEqual(a.hygiene.grade, 'ready');
});

test('queue order follows readiness alone; hygiene never reorders it (G1)', () => {
  const sorted = sortByReadiness(FIXTURES.map((f) => audit(f.id)));
  const scores = sorted.map((a) => a.readiness.score!);
  assert.deepEqual(scores, [...scores].sort((x, y) => x - y));
});

test('the same grade has different words on each dimension, so a healthy ticket never reads like a bug (G1)', () => {
  assert.notEqual(GRADE_LABELS.readiness.not_ready, GRADE_LABELS.hygiene.not_ready);
});

// ------------------------------------------------------------------ not checked is not a pass (G3)

test('a field that was never requested is skipped and out of the score, not failed and not passed (G3)', () => {
  const a = audit('short-clean');
  const est = a.results.find((r) => r.id === 'estimated')!;
  assert.equal(est.status, 'skipped');
  assert.match(est.detail ?? '', /not requested/);
});

test('the same missing field FAILS once it was requested, because then it is the ticket\'s fault (G3)', () => {
  const t: Ticket = { ...byId('short-clean').ticket, fetched: ['estimate'] };
  assert.equal(auditTicket(t, rubric).results.find((r) => r.id === 'estimated')!.status, 'fail');
});

test('without a repository mapping the path check is unanswered rather than failed (G3, G9)', () => {
  const a = auditTicket(byId('cross-repo-path').ticket, rubric, {});
  assert.equal(a.results.find((r) => r.id === 'anchors-resolve')!.status, 'skipped');
});

test('a path that exists only in another repository fails: one run cannot do this ticket (G9)', () => {
  assert.ok(failed(audit('cross-repo-path')).includes('anchors-resolve'));
});

test('a dimension where nothing could be decided has no score, not zero (G3)', () => {
  const t: Ticket = { key: 'X', title: 't', description: '', type: 'epic', components: [], labels: [], links: [], fetched: [] };
  const only = auditTicket(t, rubric.filter((c) => c.id === 'estimated'));
  assert.equal(only.hygiene.score, undefined);
});

// ------------------------------------------------------------------ type scoping

test('a spike is not asked what happens when it goes wrong or whether tests are in scope: it ships nothing', () => {
  const a = audit('spike-with-question');
  for (const id of ['failure-case', 'test-scope', 'verifiable-locally']) {
    assert.match(a.results.find((r) => r.id === id)!.detail ?? '', /does not apply/);
  }
});

test('a crash states its own success condition, so it is not asked for acceptance criteria', () => {
  assert.equal(audit('bug-trace-no-value').results.find((r) => r.id === 'criteria')!.status, 'skipped');
});

test('only spikes are asked for a question and a timebox', () => {
  const a = audit('short-clean');
  assert.match(a.results.find((r) => r.id === 'spike-question')!.detail ?? '', /does not apply/);
  assert.match(a.results.find((r) => r.id === 'timeboxed')!.detail ?? '', /does not apply/);
});

test('containers are not work: they are filtered after the search, with a count (G8)', () => {
  const epic: Ticket = { ...byId('short-clean').ticket, key: 'E', type: 'epic' };
  const { kept, skipped } = skipContainers([epic, byId('short-clean').ticket]);
  assert.equal(kept.length, 1);
  assert.equal(skipped, 1);
});

// ------------------------------------------------------------------ the pair no keyword separates (G7)

test('the replace-with-rule pair scores identically on built-ins, and that gap is declared, not hidden (G7)', () => {
  const a = audit('replace-with-rule');
  const b = audit('replace-without-rule');
  assert.equal(a.readiness.score, b.readiness.score);
  assert.ok(TIER2.some((t) => t.id === 'selection-rule'));
});

// ------------------------------------------------------------------ extension points (G10)

test('disabling an unknown check is reported, not silently ignored', () => {
  assert.match(buildRubric({ disable: ['nope'] }).problems.join('\n'), /no check named "nope"/);
});

test('a zero weight reports a check without scoring it', () => {
  const r = buildRubric({ weights: { 'test-scope': 0 } }).checks;
  const a = auditTicket(byId('short-clean').ticket, r);
  const res = a.results.find((x) => x.id === 'test-scope')!;
  assert.equal(res.status, 'fail');
  assert.equal(a.readiness.earned, a.readiness.possible, 'the failed zero-weight check costs nothing');
});

test('a declarative check needs no code, and is scoped by type', () => {
  const r = buildRubric({ custom: [{ id: 'design-link', dimension: 'hygiene', title: 'Links a design', asks: 'Link the design.', convention: 'Team agreement.', weight: 15, appliesTo: ['story'], requireAny: ['design doc', 'figma\\.com'] }] });
  assert.deepEqual(r.problems, []);
  const story = auditTicket(byId('overscoped-detailed').ticket, r.checks).results.find((x) => x.id === 'design-link')!;
  const task = auditTicket(byId('short-clean').ticket, r.checks).results.find((x) => x.id === 'design-link')!;
  assert.equal(story.status, 'fail');
  assert.match(task.detail ?? '', /does not apply/);
});

test('a regex that does not compile is dropped with the reason, and the audit still runs', () => {
  const r = buildRubric({ custom: [{ id: 'bad', dimension: 'hygiene', title: 't', asks: 'a', convention: 'c', weight: 5, requireAny: ['('] }] });
  assert.ok(r.problems.some((p) => /does not compile/.test(p)));
  assert.ok(!r.checks.some((c) => c.id === 'bad'));
  assert.ok(auditTicket(byId('short-clean').ticket, r.checks).readiness.score !== undefined);
});

test('a check that throws is reported as skipped with the reason and never breaks the audit', () => {
  const boom: Check = { id: 'boom', dimension: 'readiness', title: 't', asks: 'a', convention: 'c', weight: 10, evaluate: () => { throw new Error('kaput'); } };
  const r = buildRubric({ modules: [[boom]] });
  const res = auditTicket(byId('short-clean').ticket, r.checks).results.find((x) => x.id === 'boom')!;
  assert.equal(res.status, 'skipped');
  assert.match(res.detail ?? '', /kaput/);
});

test('a module with a malformed check loses that check and says so', () => {
  const r = buildRubric({ modules: [[{ id: 'x' }]] });
  assert.ok(r.problems.some((p) => /missing/.test(p)));
});

test('reusing a built-in id replaces it outright', () => {
  const r = buildRubric({ custom: [{ id: 'why', dimension: 'hygiene', title: 'Custom why', asks: 'a', convention: 'c', weight: 5, requireAny: ['because'] }] });
  assert.equal(r.checks.filter((c) => c.id === 'why').length, 1);
  assert.equal(r.checks.find((c) => c.id === 'why')!.title, 'Custom why');
});
test('readiness order runs either way: ties keep the tracker\'s order, and a ticket with no score is last in both', () => {
  const t = (id: string, score?: number) => ({ id, readiness: score === undefined ? {} : { score } });
  const list = [t('none'), t('mid', 50), t('top', 90), t('mid2', 50), t('none2'), t('zero', 0)];
  const ids = (first: 'lowest' | 'highest') => sortByReadiness(list, first).map((x) => x.id);
  assert.deepEqual(ids('highest'), ['top', 'mid', 'mid2', 'zero', 'none', 'none2']);
  assert.deepEqual(ids('lowest'), ['zero', 'mid', 'mid2', 'top', 'none', 'none2']);
});
