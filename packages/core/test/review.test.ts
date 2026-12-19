import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_DISCLOSURE, SqliteStore, commentLabel, deserializeReview, explanationSentences, parseReviewDraft,
  reviewDraftViews, sendReviewDraft, serializeReview, toPendingReview, withDisclosure, type Forge,
} from '../src/index.js';
import { sampleWork, seedWork } from './fixtures/sample-work.js';

const msg = (comments: unknown[], summary = 'Looks fine.') =>
  'BRIEFING: what it does.\n\n```jidoka-review\n' + JSON.stringify({ summary, comments }) + '\n```';

test('parse: briefing is kept apart from the review block (D5)', () => {
  const { content, problems } = parseReviewDraft(msg([{ path: 'a.ts', line: 3, body: 'Nit: rename this.' }]));
  assert.equal(content.briefing, 'BRIEFING: what it does.');
  assert.equal(content.comments.length, 1);
  assert.equal(content.comments[0]!.label, 'Nit');
  assert.deepEqual(problems, ['The run did not return a usable overview, so the app shows its free-text notes instead.']);
});
test('parse: labels, caps and bad comments are reported, never silently fixed (D3)', () => {
  const { content, problems } = parseReviewDraft(msg([
    { path: 'a.ts', line: 1, body: 'Nit: one. Two. Three.' },                 // over the 1-sentence cap
    { path: 'a.ts', line: 2, body: 'no label here' },                          // unlabelled
    { path: 'a.ts', body: 'Issue: missing line' },                             // dropped
    { path: 'a.ts', line: 4, body: 'Suggestion: use this.\n```suggestion\nconst x = 1;\nconst y = 2;\n```' }, // fix is outside the cap
  ]));
  assert.equal(content.comments.length, 3);
  assert.equal(content.comments[1]!.label, null);
  assert.ok(problems.some((p) => /Nit on a\.ts:1 runs longer than 1 sentence/.test(p)));
  assert.ok(problems.some((p) => /no label/.test(p)));
  assert.ok(problems.some((p) => /skipped/.test(p)));
  assert.ok(!problems.some((p) => /Suggestion on a\.ts:4/.test(p)));
});
test('parse: no block or broken JSON leaves the prose and says there are no comments', () => {
  assert.equal(parseReviewDraft('just prose').content.comments.length, 0);
  assert.match(parseReviewDraft('just prose').problems[0]!, /did not return a review block/);
  assert.match(parseReviewDraft('x\n```jidoka-review\n{oops\n```').problems[0]!, /not valid JSON/);
});
test('label detection and sentence counting', () => {
  assert.equal(commentLabel('**Blocker:** bad'), 'Blocker');
  assert.equal(commentLabel('blocker - bad'), 'Blocker');
  assert.equal(commentLabel('Blockers are bad'), null);
  assert.equal(explanationSentences('Issue: it breaks. Fix it. ```\nx. y.\n```'), 2);
});
test('disclosure is appended once, whatever the person did to the summary (D1)', () => {
  assert.equal(withDisclosure('Fine.'), `Fine.\n\n${DEFAULT_DISCLOSURE}`);
  assert.equal(withDisclosure(`Fine.\n\n${DEFAULT_DISCLOSURE}`), `Fine.\n\n${DEFAULT_DISCLOSURE}`);
  assert.equal(withDisclosure(''), DEFAULT_DISCLOSURE);
  assert.equal(withDisclosure('x', 'AI-DRAFT'), 'x\n\nAI-DRAFT');
});
test('what is sent: included comments only, no briefing (D5)', () => {
  const { content } = parseReviewDraft(msg([{ path: 'a.ts', line: 1, body: 'Nit: a.' }, { path: 'b.ts', line: 2, body: 'Issue: b.' }]));
  content.comments[0]!.included = false;
  const out = toPendingReview(content);
  assert.deepEqual(out.comments, [{ path: 'b.ts', line: 2, body: '⚠️ Issue: b.' }]);
  assert.ok(!JSON.stringify(out).includes('BRIEFING'));
});
test('posted review: assessment, counted line, risk and byline; comments carry their emoji', () => {
  const { content } = parseReviewDraft(msg([{ path: 'a.ts', line: 1, body: 'Nit: a.' }, { path: 'b.ts', line: 2, body: 'Issue: b.' }, { path: 'c.ts', line: 3, body: 'Suggestion: c.' }, { path: 'd.ts', line: 4, body: 'Suggestion: d.' }]));
  content.summary = 'A solid change.';
  content.comments[0]!.included = false;
  content.risk = { grade: 'medium', likelihood: 'medium', impact: 'low', reasons: ['source changed with no test files changed'], listSource: 'built-in', facts: { filesChanged: 1, linesChanged: 3, testFilesChanged: 0, sourceFilesChanged: 1 } };
  const out = toPendingReview(content);
  assert.ok(out.summary.startsWith('A solid change.'));
  assert.ok(out.summary.includes('1 ⚠️ Issue, 2 💡 Suggestions'), 'the excluded Nit is not counted');
  assert.ok(out.summary.includes('**Merge risk: medium**'));
  assert.ok(out.summary.includes('- source changed with no test files changed'));
  assert.ok(out.summary.endsWith('🤖 _Posted by Jidoka on my behalf._'));
  assert.equal(out.comments[1]!.body, '💡 Suggestion: c.');
  assert.equal(toPendingReview({ ...content, comments: out.comments.map((c, i) => ({ ...c, label: null, included: true })) }).comments[0]!.body, '⚠️ Issue: b.', 'already-prefixed text is not prefixed twice');
});
test('serialize round-trips; garbage is unreadable, not a crash', () => {
  const { content } = parseReviewDraft(msg([{ path: 'a.ts', line: 1, body: 'Nit: a.' }]));
  assert.deepEqual(deserializeReview(serializeReview(content)), content);
  assert.equal(deserializeReview('not json'), undefined);
  assert.equal(deserializeReview('{"x":1}'), undefined);
});

function setup(result: Awaited<ReturnType<Forge['createPendingReview']>> = { ok: true }) {
  const store = SqliteStore.open(':memory:');
  seedWork(store);
  const calls: { summary: string; comments: unknown[] }[] = [];
  const forge: Pick<Forge, 'createPendingReview'> = { createPendingReview: async (_r, summary, comments) => { calls.push({ summary, comments }); return result; } };
  return { store, forge, calls };
}
test('send: creates a pending review, marks the draft pending_on_host, never submits (D2)', async () => {
  const { store, forge, calls } = setup();
  assert.deepEqual(await sendReviewDraft({ store, forge }, 'd1'), { ok: true });
  assert.equal(store.getDraft('d1')!.status, 'pending_on_host');
  assert.equal(calls.length, 1);
  assert.ok(calls[0]!.summary.endsWith(DEFAULT_DISCLOSURE));
  assert.equal(calls[0]!.comments.length, 4);
  assert.deepEqual(await sendReviewDraft({ store, forge }, 'd1'), { ok: false, error: 'A pending review was already created from this draft.' });
  assert.equal(calls.length, 1, 'no second review is created');
});
test('send: the person\'s edits are saved first and are what gets sent', async () => {
  const { store, forge, calls } = setup({ ok: false, error: 'boom' });
  const edited = deserializeReview(store.getDraft('d1')!.body)!;
  edited.comments[0]!.body = 'Blocker: EDITED by the person.';
  edited.comments[1]!.included = false;
  assert.equal((await sendReviewDraft({ store, forge }, 'd1', edited)).ok, false);
  assert.equal(store.getDraft('d1')!.status, 'draft', 'a failed send leaves the draft open');
  assert.equal(deserializeReview(store.getDraft('d1')!.body)!.comments[0]!.body, 'Blocker: EDITED by the person.', 'edits survive the failure');
  assert.equal((calls[0]!.comments as { body: string }[])[0]!.body, '🚫 Blocker: EDITED by the person.', 'the posted comment gets its emoji; the stored text stays plain');
  assert.equal(calls[0]!.comments.length, 3);
});
test('send: an existing pending review stops the send and leaves the draft untouched', async () => {
  const { store, forge } = setup({ ok: false, error: 'a pending review already exists', existingPending: true });
  const r = await sendReviewDraft({ store, forge }, 'd1');
  assert.ok(!r.ok && r.existingPending === true);
  assert.equal(store.getDraft('d1')!.status, 'draft');
});
test('send: refuses with nothing to say, a missing PR link, or an unknown draft', async () => {
  const { store, forge } = setup();
  const empty = deserializeReview(store.getDraft('d1')!.body)!;
  empty.summary = ''; empty.comments.forEach((c) => (c.included = false));
  assert.match((await sendReviewDraft({ store, forge }, 'd1', empty) as { error: string }).error, /nothing to send/);
  const noPr = deserializeReview(store.getDraft('d2')!.body)!;
  delete noPr.prRef;
  assert.match((await sendReviewDraft({ store, forge }, 'd2', noPr) as { error: string }).error, /No pull request/);
  assert.match((await sendReviewDraft({ store, forge }, 'nope') as { error: string }).error, /no longer exists/);
});
test('views: only open or pending review drafts; unreadable ones are flagged, not hidden', () => {
  const d = sampleWork().drafts;
  assert.equal(reviewDraftViews(d).length, 2);
  const bad = reviewDraftViews([{ ...d[0]!, body: 'garbage' }]);
  assert.equal(bad[0]!.unreadable, true);
  assert.equal(reviewDraftViews([{ ...d[0]!, status: 'discarded' }]).length, 0);
});
test('store: only a draft still open can be edited', () => {
  const s = SqliteStore.open(':memory:');
  seedWork(s);
  s.updateDraftBody('d1', 'new');
  assert.equal(s.getDraft('d1')!.body, 'new');
  s.setDraftStatus('d1', 'pending_on_host');
  s.updateDraftBody('d1', 'later');
  assert.equal(s.getDraft('d1')!.body, 'new');
});

const overviewJson = { whatChanged: 'Adds export.', parts: [{ title: 'Endpoint', summary: 'Streams rows.', files: ['a.ts'], lookFirst: true }, { title: '', summary: 'no title' }], unsure: ['memory use', ''], checkByHand: ['try 100k rows'] };
const withOverview = (o: unknown) => 'notes\n```jidoka-review\n' + JSON.stringify({ summary: 's', overview: o, comments: [] }) + '\n```';

test('overview: parsed into main parts, bad parts dropped, empty strings removed', () => {
  const { content, problems } = parseReviewDraft(withOverview(overviewJson));
  assert.deepEqual(content.overview, { whatChanged: 'Adds export.', parts: [{ title: 'Endpoint', summary: 'Streams rows.', files: ['a.ts'], lookFirst: true }], unsure: ['memory use'], checkByHand: ['try 100k rows'] });
  assert.deepEqual(problems, []);
});
test('overview: missing or malformed is reported and the free-text notes remain as the fallback', () => {
  for (const o of [undefined, { whatChanged: '', parts: [] }, { whatChanged: 'x', parts: [] }, 'nope']) {
    const { content, problems } = parseReviewDraft(withOverview(o));
    assert.equal(content.overview, undefined);
    assert.equal(content.briefing, 'notes');
    assert.ok(problems.some((p) => /usable overview/.test(p)));
  }
});
test('overview is never part of what is sent to the host (D5)', () => {
  const { content } = parseReviewDraft(withOverview(overviewJson));
  assert.ok(!JSON.stringify(toPendingReview(content)).includes('Streams rows'));
});
test('risk snapshot carries the counted facts so the grade can be checked', async () => {
  const { gradeRisk, resolveSensitiveList, riskSnapshot } = await import('../src/index.js');
  const list = await resolveSensitiveList({ readFileAtBase: async () => ({ kind: 'absent' as const }) }, { repo: 'a/b', number: 1, url: 'u' });
  const s = riskSnapshot(gradeRisk([{ path: 'src/a.ts', additions: 5, deletions: 1 }], list));
  assert.deepEqual(s.facts, { filesChanged: 1, linesChanged: 6, testFilesChanged: 0, sourceFilesChanged: 1 });
});
test('an overview and risk facts survive being kept in a draft', () => {
  for (const d of sampleWork().drafts) {
    const c = deserializeReview(d.body)!;
    assert.ok(c.overview && c.overview.parts.length >= 2);
    assert.ok(c.risk?.facts);
  }
});
test('a draft saved with the old byline is not given a second one', () => {
  const { content } = parseReviewDraft(msg([{ path: 'a.ts', line: 1, body: 'Praise: good.' }]));
  content.summary = 'Fine.\n\n_Drafted by an AI agent on behalf of the reviewer._';
  const out = toPendingReview(content).summary;
  assert.ok(!out.includes('Drafted by an AI agent'));
  assert.equal(out.split('Posted by Jidoka').length, 2);
});
test('send with replace passes it to the host and retires the older pending draft', async () => {
  const { store, calls } = setup();
  const seen: unknown[] = [];
  const forge: Pick<Forge, 'createPendingReview'> = { createPendingReview: async (_r, s, c, o) => { seen.push(o); calls.push({ summary: s, comments: c }); return { ok: true }; } };
  const first = store.getDraft('d1')!;
  store.insertDraft({ ...first, id: 'd-new', status: 'draft' });
  store.setDraftStatus('d1', 'pending_on_host');
  assert.deepEqual(await sendReviewDraft({ store, forge }, 'd-new', undefined, { replace: true }), { ok: true });
  assert.deepEqual(seen, [{ replace: true }]);
  assert.equal(store.getDraft('d1')!.status, 'discarded');
  assert.equal(store.getDraft('d-new')!.status, 'pending_on_host');
});
