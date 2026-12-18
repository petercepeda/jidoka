import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GitHubIssues } from '../src/tickets-github.js';
import type { Exec } from '../src/exec.js';

const issue = { number: 7, title: 'Add CSV export', body: 'Users need CSV.', state: 'OPEN', labels: [{ name: 'bug' }], assignees: [{ login: 'pete' }], url: 'https://github.com/acme/widgets/issues/7' };
function fake(handler: (args: string[], input?: string) => { code?: number; stdout?: string; stderr?: string }) {
  const calls: { args: string[]; input?: string }[] = [];
  const exec: Exec = async (args, opts) => { calls.push({ args, ...(opts?.input !== undefined ? { input: opts.input } : {}) }); const r = handler(args, opts?.input); return { code: r.code ?? 0, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }; };
  return { gh: new GitHubIssues(exec), calls };
}

test('an issue becomes a ticket: type from labels, only what was fetched is claimed', async () => {
  const { gh } = fake(() => ({ stdout: JSON.stringify(issue) }));
  const t = (await gh.getTicket('acme/widgets#7'))!;
  assert.equal(t.key, 'acme/widgets#7');
  assert.equal(t.type, 'bug');
  assert.equal(t.assignee, 'pete');
  assert.deepEqual(t.fetched, ['labels', 'assignee']);
  assert.equal(t.url, issue.url);
});
test('missing is undefined, a failed lookup throws, a malformed key is undefined', async () => {
  assert.equal(await fake(() => ({ code: 1, stderr: 'GraphQL: Could not resolve to an issue or pull request with the number of 99.' })).gh.getTicket('acme/widgets#99'), undefined);
  await assert.rejects(fake(() => ({ code: 1, stderr: 'network unreachable' })).gh.getTicket('acme/widgets#7'), /network/);
  assert.equal(await fake(() => ({})).gh.getTicket('nope'), undefined);
});
test('backlog search needs a repository and passes the query through', async () => {
  const { gh, calls } = fake(() => ({ stdout: JSON.stringify([issue]) }));
  await assert.rejects(gh.searchBacklog({}), /owner\/repo/);
  const found = await gh.searchBacklog({ project: 'acme/widgets', raw: 'label:bug', limit: 5 });
  assert.equal(found.length, 1);
  assert.ok(calls[0]!.args.includes('--search') && calls[0]!.args.includes('label:bug'));
});
test('a comment goes through stdin, never the command line', async () => {
  const { gh, calls } = fake(() => ({}));
  assert.deepEqual(await gh.addComment('acme/widgets#7', 'hello `$(rm -rf)`'), { ok: true });
  assert.equal(calls[0]!.input, 'hello `$(rm -rf)`');
  assert.ok(!calls[0]!.args.some((a) => a.includes('rm -rf')));
});
test('replacing a description keeps the original under its own heading, and refuses if it cannot read it', async () => {
  const { gh, calls } = fake((args) => (args[1] === 'view' ? { stdout: JSON.stringify({ body: 'Old words.' }) } : {}));
  assert.deepEqual(await gh.replaceDescription('acme/widgets#7', '# Proposed text\n\nNew words.', { expect: 'Old words.\r\n' }), { ok: true });
  const body = calls.find((c) => c.args[1] === 'edit')!.input!;
  assert.match(body, /^New words\./);
  assert.match(body, /## Original description\n\nOld words\.$/);
  const bad = fake((args) => (args[1] === 'view' ? { code: 1, stderr: 'boom' } : {}));
  assert.deepEqual(await bad.gh.replaceDescription('acme/widgets#7', 'x', { expect: '' }), { ok: false, error: 'boom' });
  assert.ok(!bad.calls.some((c) => c.args[1] === 'edit'));
});
test('subtasks are issues that say "Part of #N", found again by that line, and a failed lookup throws', async () => {
  const list = [{ title: 'Child A', body: 'x\n\nPart of #7' }, { title: 'Other', body: 'Part of #70' }, { title: 'Unrelated', body: 'nothing' }];
  assert.deepEqual(await fake(() => ({ stdout: JSON.stringify(list) })).gh.listSubtaskTitles('acme/widgets#7'), ['Child A']);
  await assert.rejects(fake(() => ({ code: 1, stderr: 'rate limited' })).gh.listSubtaskTitles('acme/widgets#7'), /rate limited/);
  const { gh, calls } = fake(() => ({ stdout: 'https://github.com/acme/widgets/issues/8\n' }));
  assert.deepEqual(await gh.createSubtask('acme/widgets#7', 'Child B', 'Details'), { ok: true, id: 'acme/widgets#8' });
  assert.match(calls[0]!.input!, /Details\n\nPart of #7$/);
});
test('an issue created a moment ago is found before search has heard of it, so a retry does not make it twice', async () => {
  const { gh } = fake((args) => ({ stdout: JSON.stringify(args.includes('--search') ? [{ title: 'Old', body: 'Part of #7' }] : [{ title: 'New', body: 'Part of #7' }, { title: 'Old', body: 'Part of #7' }]) }));
  assert.deepEqual(await gh.listSubtaskTitles('acme/widgets#7'), ['Old', 'New']);
  await assert.rejects(fake((args) => (args.includes('--search') ? { stdout: '[]' } : { code: 1, stderr: 'rate limited' })).gh.listSubtaskTitles('acme/widgets#7'), /rate limited/);
});
test('a comment already on the issue is recognised, and a failed lookup throws', async () => {
  const { gh } = fake(() => ({ stdout: JSON.stringify({ comments: [{ body: 'Use the queue.\r\n' }] }) }));
  assert.equal(await gh.hasComment('acme/widgets#7', 'Use the queue.'), true);
  assert.equal(await gh.hasComment('acme/widgets#7', 'Something else.'), false);
  await assert.rejects(fake(() => ({ code: 1, stderr: 'rate limited' })).gh.hasComment('acme/widgets#7', 'x'), /rate limited/);
});

test('listing open issues maps the fields a picker needs, and a failure throws instead of looking empty', async () => {
  const raw = [{ number: 3, title: 'T', url: 'u', labels: [{ name: 'bug' }], author: { login: 'pete' }, updatedAt: '2026-12-01T00:00:00Z' }, { number: 2, title: 'U', url: 'v', labels: [], author: null }];
  const { gh } = fake(() => ({ stdout: JSON.stringify(raw) }));
  assert.deepEqual(await gh.listOpenIssues('acme/widgets'), [
    { number: 3, title: 'T', url: 'u', labels: ['bug'], author: 'pete', updatedAt: '2026-12-01T00:00:00Z' },
    { number: 2, title: 'U', url: 'v', labels: [] },
  ]);
  await assert.rejects(fake(() => ({ code: 1, stderr: 'rate limited' })).gh.listOpenIssues('acme/widgets'), /rate limited/);
  await assert.rejects(gh.listOpenIssues('not a repo'), /not a repository/);
});
test('an issue edited since it was read is left alone, and one that already has the text is not written twice', async () => {
  const holding = (body: string) => fake((args) => (args[1] === 'view' ? { stdout: JSON.stringify({ body }) } : {}));
  const edited = holding('Someone else edited this.');
  const r = await edited.gh.replaceDescription('acme/widgets#7', 'New.', { expect: 'Old words.' });
  assert.ok(!r.ok && r.changed);
  const done = holding('New.\r\n\r\n## Original description\r\n\r\nOld words.');
  assert.deepEqual(await done.gh.replaceDescription('acme/widgets#7', 'New.', { expect: 'Old words.' }), { ok: true });
  for (const x of [edited, done]) assert.ok(!x.calls.some((c) => c.args[1] === 'edit'));
});
test('updating twice keeps the one original, but words someone added to our text are kept as well (H2)', async () => {
  const after = async (body: string) => {
    const f = fake((args) => (args[1] === 'view' ? { stdout: JSON.stringify({ body }) } : {}));
    assert.deepEqual(await f.gh.replaceDescription('acme/widgets#7', 'Second.', { expect: body, replaces: 'First.' }), { ok: true });
    return f.calls.find((c) => c.args[1] === 'edit')!.input;
  };
  assert.equal(await after('First.\n\n## Original description\n\nOld words.'), 'Second.\n\n## Original description\n\nOld words.');
  assert.equal(await after('First.'), 'Second.');
  assert.match((await after('First. And this.\n\n## Original description\n\nOld words.'))!, /First\. And this\.[\s\S]*Old words\./);
});
