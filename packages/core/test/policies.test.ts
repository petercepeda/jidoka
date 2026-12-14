import { test } from 'node:test';
import assert from 'node:assert/strict';
import { afterAnswer, branchSyncAction, mayDiscoverPullRequest, namesTicket, newReviewComment, shouldAutoFix } from '../src/policies.js';

const base = { enabled: true, previous: 'pending' as const, current: 'failing' as const, draft: false, headSha: 'b', liveRunOnBranch: false };

test('automatic fixing is off unless enabled', () => {
  assert.equal(shouldAutoFix({ ...base, enabled: false }).start, false);
});

test('it fires on the way INTO failure, not on a pull request that was already red when the app opened (A5)', () => {
  assert.equal(shouldAutoFix(base).start, true);
  assert.equal(shouldAutoFix({ ...base, previous: 'failing' }).start, false);
});

test('once per pull request: a fix that pushes and still fails is a new failing commit and must not loop (A5)', () => {
  assert.equal(shouldAutoFix({ ...base, lastAutoFixSha: 'a' }).start, false);
});

test('never onto a live run on the same branch, and never on a draft (A5)', () => {
  assert.equal(shouldAutoFix({ ...base, liveRunOnBranch: true }).start, false);
  assert.equal(shouldAutoFix({ ...base, draft: true }).start, false);
});

test('a branch behind its remote is fast-forwarded; ahead is left because unpushed work is normal (B2)', () => {
  assert.equal(branchSyncAction({ ahead: 0, behind: 3, heldByCheckout: false }), 'fast_forward');
  assert.equal(branchSyncAction({ ahead: 2, behind: 0, heldByCheckout: false }), 'leave');
});

test('a diverged branch is left and warned about: picking a side would lose commits (B2)', () => {
  assert.equal(branchSyncAction({ ahead: 1, behind: 1, heldByCheckout: false }), 'leave_and_warn');
});

test('a branch held by a checkout is never moved, whatever its state (B2)', () => {
  assert.equal(branchSyncAction({ ahead: 0, behind: 5, heldByCheckout: true }), 'skip');
});

test('a searched-up pull request must name the ticket on token boundaries (C1)', () => {
  const pr = (over: Partial<{ title: string; body: string; headBranch: string }> = {}) => ({ title: '', body: '', headBranch: '', ...over });
  assert.equal(namesTicket(pr({ title: 'APP-381: export' }), 'APP-38'), false, 'APP-38 must not claim APP-381');
  assert.equal(namesTicket(pr({ title: 'APP-38: export' }), 'APP-38'), true);
  assert.equal(namesTicket(pr({ body: 'Closes https://tracker/browse/APP-38.' }), 'APP-38'), true);
  assert.equal(namesTicket(pr({ headBranch: 'feat/app-38-export' }), 'APP-38'), true);
  assert.equal(namesTicket(pr({ title: 'Fix #38 in other repo' }), 'APP-38'), false, 'a bare number is not a ticket');
});

test('kinds that never write code cannot adopt an implementation pull request by key (C1)', () => {
  for (const k of ['spike', 'refine', 'decompose', 'review', 'reply'] as const) assert.equal(mayDiscoverPullRequest(k), false);
  for (const k of ['implement', 'fix_checks', 'address_comments'] as const) assert.equal(mayDiscoverPullRequest(k), true);
});

test('a new review comment is detected by its timestamp, not by the unresolved count (A6)', () => {
  const prev = { unresolvedCount: 2, newestCommentAt: '2026-01-01T10:00:00Z' };
  assert.equal(newReviewComment(prev, { unresolvedCount: 2, newestCommentAt: '2026-01-01T11:00:00Z' }), true, 'one resolved, one opened: same count, new comment');
  assert.equal(newReviewComment(prev, { unresolvedCount: 1, newestCommentAt: '2026-01-01T10:00:00Z' }), false);
  assert.equal(newReviewComment(prev, { unresolvedCount: 0 }), false);
});

test('answering a question while a plan awaits approval asks for a revised plan, not code (B3)', () => {
  assert.equal(afterAnswer('awaiting_approval'), 'ask_for_revised_plan');
  assert.equal(afterAnswer('none'), 'continue');
  assert.equal(afterAnswer('approved'), 'continue');
});
