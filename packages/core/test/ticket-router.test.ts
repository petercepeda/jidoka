import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeTicketProvider, TicketRouter, jiraSite, parseJiraKey, parseJiraUrl, projectOfKey, sourceOfKey, type Ticket } from '../src/index.js';

const ticket = (key: string): Ticket => ({ key, title: `Ticket ${key}`, description: '', type: 'task', components: [], labels: [], links: [], fetched: [] });

test('a key says which tracker it belongs to, and an unclear one belongs to neither', () => {
  assert.equal(sourceOfKey('DEMO-12'), 'jira');
  assert.equal(sourceOfKey('acme/widgets#12'), 'github');
  assert.equal(sourceOfKey('acme/DEMO-12#3'), 'github', 'a repository named like a key is still a repository');
  for (const bad of ['demo-12', 'DEMO-', 'DEMO-0', '#12', 'acme/widgets', '', 'DEMO-12 ']) assert.equal(sourceOfKey(bad), undefined, bad);
  assert.equal(projectOfKey('DEMO_2-12'), 'DEMO_2');
  assert.equal(projectOfKey('acme/widgets#12'), undefined);
});

test('a ticket can be named by key, by its page, or by the board it is open on', () => {
  assert.equal(parseJiraKey(' demo-12 '), 'DEMO-12');
  const want = { site: 'https://example.atlassian.net', key: 'DEMO-12' };
  assert.deepEqual(parseJiraUrl('https://example.atlassian.net/browse/DEMO-12'), want);
  assert.deepEqual(parseJiraUrl('https://example.atlassian.net/browse/DEMO-12?focusedCommentId=1'), want);
  assert.deepEqual(parseJiraUrl('https://example.atlassian.net/jira/software/projects/DEMO/boards/1?selectedIssue=DEMO-12'), want);
  for (const bad of ['https://github.com/acme/widgets/issues/7', 'https://github.com/browse/DEMO-12', 'http://example.atlassian.net/browse/DEMO-12', 'https://example.atlassian.net/jira', 'DEMO-12']) assert.equal(parseJiraUrl(bad), undefined, bad);
});

test('a site address is reduced to the site, and must be https unless it is this computer', () => {
  assert.equal(jiraSite('https://example.atlassian.net/jira/your-work'), 'https://example.atlassian.net');
  assert.equal(jiraSite('http://localhost:4010/'), 'http://localhost:4010');
  for (const bad of [undefined, '', 'example.atlassian.net', 'http://example.atlassian.net', 'ftp://example.net', 'https://me:pw@example.atlassian.net']) assert.equal(jiraSite(bad), undefined, String(bad));
});

test('each ticket is read from, listed from and written to its own tracker only', async () => {
  const github = new FakeTicketProvider([ticket('acme/widgets#12')]);
  const jira = new FakeTicketProvider([ticket('DEMO-12')]);
  const r = new TicketRouter({ github, jira });
  assert.equal((await r.getTicket('DEMO-12'))!.key, 'DEMO-12');
  assert.equal((await r.getTicket('acme/widgets#12'))!.key, 'acme/widgets#12');
  assert.equal(await r.getTicket('DEMO-99'), undefined, 'asked, and it is not there');
  assert.deepEqual((await r.searchBacklog({ project: 'DEMO' })).map((t) => t.key), ['DEMO-12']);
  assert.deepEqual((await r.searchBacklog({ project: 'acme/widgets' })).map((t) => t.key), ['acme/widgets#12']);
  await assert.rejects(r.searchBacklog({ raw: 'order by created' }), /Choose a project/);
  assert.ok((await r.addComment('DEMO-12', 'x')).ok);
  assert.ok((await r.createSubtask('DEMO-12', 'Child', 'x')).ok);
  assert.deepEqual(await r.listSubtaskTitles('DEMO-12'), ['Child']);
  assert.deepEqual([jira.comments.length, github.comments.length, github.subtasks.size], [1, 0, 0]);
});

test('a tracker that is not set up is an error that says why, never a missing ticket; GitHub keeps working', async () => {
  const github = new FakeTicketProvider([ticket('acme/widgets#12')]);
  await assert.rejects(new TicketRouter({ github }).getTicket('DEMO-12'), /not set up/);
  const r = new TicketRouter({ github, jiraMissing: 'The saved token could not be read.' });
  await assert.rejects(r.getTicket('DEMO-12'), /could not be read/);
  await assert.rejects(r.searchBacklog({ project: 'DEMO' }), /could not be read/);
  assert.deepEqual(await r.addComment('DEMO-12', 'x'), { ok: false, error: 'The saved token could not be read.' });
  assert.ok(await r.getTicket('acme/widgets#12'));
  await assert.rejects(r.getTicket('nonsense'), /not a Jira key/);
});
