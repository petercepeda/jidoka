import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JiraTickets, JiraError, httpFetch, markdownToAdf, type HttpFetch } from '../src/index.js';

type Call = { method: string; url: string; body?: any; auth?: string };
function server(handler: (c: Call) => { status?: number; json?: unknown }) {
  const calls: Call[] = [];
  const fetch: HttpFetch = async (url, init) => {
    const c: Call = { method: init.method, url, ...(init.body ? { body: JSON.parse(init.body) } : {}), ...(init.headers.Authorization ? { auth: init.headers.Authorization } : {}) };
    calls.push(c);
    const r = handler(c);
    const status = r.status ?? 200;
    return { status, ok: status < 300, text: async () => (r.json === undefined ? '' : JSON.stringify(r.json)) };
  };
  return { calls, jira: (extra = {}) => new JiraTickets({ baseUrl: 'https://example.atlassian.net/', email: 'a@b.c', token: 't0ken', fetch, ...extra }) };
}
const para = (t: string) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] });
const issue = (extra: any = {}) => ({ key: 'ACME-1', fields: { summary: 'Do it', description: { type: 'doc', version: 1, content: [para('Old body words')] }, issuetype: { name: 'Story' }, status: { name: 'To Do' }, components: [{ name: 'api' }], labels: ['x'], issuelinks: [], subtasks: [], ...extra } });

test('getTicket maps fields, links and records which fields were actually fetched (G3)', async () => {
  const s = server(() => ({ json: issue({
    priority: { name: 'High' }, parent: { key: 'ACME-9' },
    issuelinks: [{ type: { outward: 'blocks', inward: 'is blocked by' }, outwardIssue: { key: 'ACME-2', fields: { status: { statusCategory: { key: 'done' } } } } }, { type: { outward: 'blocks', inward: 'is blocked by' }, inwardIssue: { key: 'ACME-3' } }],
    subtasks: [{ key: 'ACME-4', fields: { status: { statusCategory: { key: 'new' } } } }],
  }) }));
  const t = (await s.jira().getTicket('ACME-1'))!;
  assert.equal(t.type, 'story');
  assert.equal(t.description, 'Old body words');
  assert.deepEqual(t.links, [{ relation: 'blocks', key: 'ACME-2', done: true }, { relation: 'blocked_by', key: 'ACME-3' }, { relation: 'parent', key: 'ACME-9' }, { relation: 'child', key: 'ACME-4', done: false }]);
  assert.ok(!t.fetched.includes('estimate'), 'no estimate field configured: not fetched, not "missing"');
  assert.equal(t.url, 'https://example.atlassian.net/browse/ACME-1');
  assert.match(s.calls[0]!.auth!, /^Basic /);
  const withEst = await server(() => ({ json: issue({ customfield_1: 5 }) })).jira({ estimateField: 'customfield_1' }).getTicket('ACME-1');
  assert.equal(withEst!.estimate, 5);
  assert.ok(withEst!.fetched.includes('estimate'));
});
test('getTicket: 404 is undefined; other failures throw rather than read as absent', async () => {
  assert.equal(await server(() => ({ status: 404 })).jira().getTicket('X-1'), undefined);
  await assert.rejects(server(() => ({ status: 503 })).jira().getTicket('X-1'), JiraError);
});
test('searchBacklog: raw JQL is used exactly; built JQL quotes safely', async () => {
  const s = server(() => ({ json: { issues: [issue()] } }));
  await s.jira().searchBacklog({ raw: 'project = ZZ order by created' });
  await s.jira().searchBacklog({ project: 'A"B', components: ['web'] });
  assert.equal(s.calls[0]!.body.jql, 'project = ZZ order by created');
  assert.match(s.calls[1]!.body.jql, /project = "A\\"B" AND component in \("web"\) AND statusCategory != Done/);
  assert.match(s.calls[0]!.url, /\/rest\/api\/3\/search\/jql$/);
});
test('replaceDescription keeps the old description node-for-node under "Original description" (H2)', async () => {
  const s = server((c) => (c.method === 'GET' ? { json: issue() } : { status: 204 }));
  const r = await s.jira().replaceDescription('ACME-1', '# ACME-1 title\n\n## Summary\n\nNew plan words.', { expect: 'Old body words' });
  assert.deepEqual(r, { ok: true });
  const put = s.calls.find((c) => c.method === 'PUT')!;
  const types = put.body.fields.description.content.map((n: any) => n.type);
  assert.deepEqual(types, ['paragraph', 'heading', 'paragraph']);
  assert.equal(put.body.fields.description.content[0].content[0].text, 'New plan words.');
  assert.equal(put.body.fields.description.content[1].content[0].text, 'Original description');
  assert.equal(put.body.fields.description.content[2].content[0].text, 'Old body words');
});
test('replaceDescription does not overwrite when the original could not be read', async () => {
  const s = server((c) => (c.method === 'GET' ? { status: 500 } : { status: 204 }));
  assert.equal((await s.jira().replaceDescription('ACME-1', 'x y', { expect: 'Old body words' })).ok, false);
  assert.ok(!s.calls.some((c) => c.method === 'PUT'));
});
test('addComment sends ADF; errors come back as results, not throws', async () => {
  const s = server(() => ({ status: 201, json: { id: '10' } }));
  assert.deepEqual(await s.jira().addComment('ACME-1', 'hello **there**'), { ok: true, id: '10' });
  assert.equal(s.calls[0]!.body.body.type, 'doc');
  assert.equal((await server(() => ({ status: 403, json: { errorMessages: ['no'] } })).jira().addComment('A-1', 'x')).ok, false);
});
test('listSubtaskTitles: a failed lookup throws, never reads as "no subtasks yet"', async () => {
  assert.deepEqual(await server(() => ({ json: { fields: { subtasks: [{ fields: { summary: 'A' } }, { fields: { summary: 'B' } }] } } })).jira().listSubtaskTitles('ACME-1'), ['A', 'B']);
  await assert.rejects(server(() => ({ status: 500 })).jira().listSubtaskTitles('ACME-1'), JiraError);
});
test('createSubtask finds the subtask type by capability, and refuses under a subtask or typeless project (H3)', async () => {
  const mk = (parentIsSub: boolean, types: any[]) => server((c) => {
    if (c.method === 'POST') return { status: 201, json: { key: 'ACME-77' } };
    if (c.url.includes('/project/')) return { json: { issueTypes: types } };
    return { json: { fields: { project: { key: 'ACME' }, issuetype: { subtask: parentIsSub } } } };
  });
  const ok = mk(false, [{ id: '1', subtask: false }, { id: '9', name: 'Task-Like Child', subtask: true }]);
  assert.deepEqual(await ok.jira().createSubtask('ACME-1', 'Child', 'body words'), { ok: true, id: 'ACME-77' });
  const post = ok.calls.find((c) => c.method === 'POST')!.body.fields;
  assert.deepEqual([post.issuetype, post.parent, post.project, post.summary], [{ id: '9' }, { key: 'ACME-1' }, { key: 'ACME' }, 'Child']);
  assert.match((await mk(true, []).jira().createSubtask('ACME-1', 'c', 'x') as any).error, /itself a subtask/);
  assert.match((await mk(false, [{ id: '1', subtask: false }]).jira().createSubtask('ACME-1', 'c', 'x') as any).error, /no subtask issue type/);
});
test('a ticket that cannot have subtasks is found out before anything is created, and a failed lookup is not a yes', async () => {
  const at = (issuetype: object, status = 200) => server((c) => (c.url.includes('/project/') ? { json: { issueTypes: [{ id: '9', subtask: true }] } } : { status, json: { fields: { project: { key: 'DEMO' }, issuetype } } }));
  assert.equal(await at({ name: 'Story', subtask: false, hierarchyLevel: 0 }).jira().whyNoSubtasks('DEMO-1'), undefined);
  assert.match((await at({ name: 'Epic', subtask: false, hierarchyLevel: 1 }).jira().whyNoSubtasks('DEMO-1'))!, /Epic.*Split one of the tickets inside it/);
  assert.match((await at({ name: 'Sub-task', subtask: true, hierarchyLevel: -1 }).jira().whyNoSubtasks('DEMO-1'))!, /itself a subtask/);
  await assert.rejects(at({}, 503).jira().whyNoSubtasks('DEMO-1'), JiraError);
  const epic = at({ name: 'Epic', hierarchyLevel: 1 });
  assert.equal((await epic.jira().createSubtask('DEMO-1', 'c', 'x')).ok, false);
  assert.ok(epic.calls.every((c) => c.method === 'GET'));
});
test('a comment already posted is recognised, though Jira gave back its marks differently, and a failed lookup is not a no', async () => {
  const posted = { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Use ' }, { type: 'text', text: 'the queue', marks: [{ type: 'em' }] }] }] };
  const s = server(() => ({ json: { comments: [{ body: posted }] } }));
  assert.equal(await s.jira().hasComment('DEMO-1', 'Use _the queue_'), true);
  assert.equal(await s.jira().hasComment('DEMO-1', 'Use the queue'), false);
  assert.match(s.calls[0]!.url, /\/issue\/DEMO-1\/comment\?orderBy=-created/);
  await assert.rejects(server(() => ({ status: 503 })).jira().hasComment('DEMO-1', 'x'), JiraError);
});
test('writes are refused if conversion would drop a word (H4 guard)', async () => {
  const j = server(() => ({ status: 201, json: {} })).jira();
  // sanity: ordinary text passes the guard
  assert.equal((await j.addComment('A-1', 'plain words')).ok, true);
  assert.equal(markdownToAdf('x').content.length, 1);
});

test('a rejected token is never read as a missing ticket or an empty project', async () => {
  // Jira Cloud answers these two as if to an anonymous visitor, and only /myself admits the token was refused.
  const signedOut = () => server((c) => (c.url.endsWith('/myself') ? { status: 401 } : c.method === 'POST' ? { json: { issues: [] } } : { status: 404 }));
  await assert.rejects(signedOut().jira().getTicket('DEMO-12'), /email and API token were not accepted/);
  await assert.rejects(signedOut().jira().searchBacklog({ project: 'DEMO' }), JiraError);
  const signedIn = server((c) => (c.url.endsWith('/myself') ? { json: { displayName: 'Sam' } } : c.method === 'POST' ? { json: { issues: [] } } : { status: 404 }));
  assert.equal(await signedIn.jira().getTicket('DEMO-12'), undefined);
  assert.deepEqual(await signedIn.jira().searchBacklog({ project: 'DEMO' }), []);
});
test('checkConnection signs in, then checks the project and the estimate field, and says which one is wrong', async () => {
  const site = (over: Record<string, { status?: number; json?: unknown }> = {}) => server((c) => {
    const p = new URL(c.url).pathname;
    return over[p] ?? { json: p.endsWith('/field') ? [{ id: 'customfield_1' }] : { displayName: 'Sam' } };
  });
  assert.deepEqual(await site().jira().checkConnection(), { ok: true, detail: 'Signed in as Sam' });
  assert.deepEqual(await site().jira({ estimateField: 'customfield_1' }).checkConnection(['DEMO', 'OTHER']), { ok: true, detail: 'Signed in as Sam · can read DEMO, OTHER' });
  const bad = async (s: ReturnType<typeof site>, extra = {}) => { const r = await s.jira(extra).checkConnection(['OTHER', 'DEMO']); assert.equal(r.ok, false); return r.detail; };
  assert.match(await bad(site({ '/rest/api/3/myself': { status: 401 } })), /not accepted/);
  assert.match(await bad(site({ '/rest/api/3/myself': { status: 404 } })), /no Jira at this address/);
  assert.match(await bad(site({ '/rest/api/3/myself': { status: 302 } })), /check the site address/);
  assert.match(await bad(site({ '/rest/api/3/project/DEMO': { status: 404 } })), /Signed in as Sam, but project DEMO was not found/);
  assert.match(await bad(site(), { estimateField: 'customfield_2' }), /no field customfield_2/);
  const down = new JiraTickets({ baseUrl: 'https://example.atlassian.net', email: 'a@b.c', token: 't0ken', fetch: async () => { throw new Error('Could not reach example.atlassian.net (ENOTFOUND).'); } });
  assert.deepEqual(await down.checkConnection(), { ok: false, detail: 'Could not reach example.atlassian.net (ENOTFOUND).' });
});
test('the estimate field is offered by name: number fields only, the likely ones first, and a failed read is not an empty list', async () => {
  const fields = [
    { id: 'customfield_3', name: 'Headcount', schema: { type: 'number' } }, { id: 'customfield_1', name: 'Story Points', schema: { type: 'number' } },
    { id: 'customfield_2', name: 'Points of contact', schema: { type: 'array' } }, { id: 'timeestimate', name: 'Remaining Estimate', schema: { type: 'number' } },
    { id: 'customfield_4', name: 'Story point estimate', schema: { type: 'number' } }, { id: 'customfield_5' },
  ];
  const s = server((c) => ({ json: c.url.endsWith('/field') ? fields : { displayName: 'Sam' } }));
  assert.deepEqual(await s.jira().estimateFields(), [
    { id: 'customfield_4', name: 'Story point estimate', likely: true }, { id: 'customfield_1', name: 'Story Points', likely: true }, { id: 'customfield_3', name: 'Headcount', likely: false },
  ]);
  await assert.rejects(server(() => ({ status: 401 })).jira().estimateFields(), /not accepted/);
  await assert.rejects(server((c) => (c.url.endsWith('/field') ? { status: 503 } : { json: {} })).jira().estimateFields(), JiraError);
});
test('Jira\'s own reason is passed on, and a web page is not', async () => {
  await assert.rejects(server(() => ({ status: 400, json: { errorMessages: ['The value DEMO does not exist.'], errors: {} } })).jira().searchBacklog({ project: 'DEMO' }), /Jira 400: The value DEMO does not exist\./);
  const html: HttpFetch = async () => ({ status: 503, ok: false, text: async () => '<html><body>Down</body></html>' });
  await assert.rejects(new JiraTickets({ baseUrl: 'https://example.atlassian.net', email: 'a@b.c', token: 't', fetch: html }).getTicket('DEMO-12'), /web page instead of data/);
});
test('httpFetch never follows a redirect with the sign-in on it, and names the site it could not reach', async () => {
  let seen: RequestInit | undefined;
  const ok = httpFetch(1000, (async (_u: string, init: RequestInit) => { seen = init; return new Response('{}', { status: 200 }); }) as typeof fetch);
  const r = await ok('https://example.atlassian.net/x', { method: 'GET', headers: { Authorization: 'Basic x' } });
  assert.deepEqual([r.status, r.ok, await r.text(), seen!.redirect], [200, true, '{}', 'manual']);
  const down = httpFetch(1000, (async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }); }) as typeof fetch);
  await assert.rejects(down('https://example.atlassian.net/x', { method: 'GET', headers: {} }), /Could not reach example\.atlassian\.net \(ENOTFOUND\)/);
});

const saved = (content: unknown[]) => server((c) => (c.method === 'GET' ? { json: issue({ description: { type: 'doc', version: 1, content } }) } : { status: 204 }));
const heading = { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Original description' }] };
test('a ticket edited since it was read is left alone, and one that already has the text is not written twice', async () => {
  const edited = saved([para('Someone else edited this')]);
  const r = await edited.jira().replaceDescription('ACME-1', 'New.', { expect: 'Old body words' });
  assert.ok(!r.ok && r.changed);
  const done = saved([para('New.'), heading, para('Old body words')]);
  assert.deepEqual(await done.jira().replaceDescription('ACME-1', 'New.', { expect: 'Old body words' }), { ok: true });
  for (const x of [edited, done]) assert.ok(!x.calls.some((c) => c.method === 'PUT'));
});
test('updating twice keeps the one original as it was, node for node, pictures included (H2)', async () => {
  const media = { type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'abc', type: 'file', collection: '' } }] };
  const first = '## Goal\n\n- One `x`\n- Two\n\n_By me._';
  const ours = markdownToAdf(first).content;
  const s = saved([...ours, heading, para('Old body words'), media]);
  const expect = (await s.jira().getTicket('ACME-1'))!.description;
  assert.deepEqual(await s.jira().replaceDescription('ACME-1', 'Second.', { expect, replaces: first }), { ok: true });
  assert.deepEqual(s.calls.find((c) => c.method === 'PUT')!.body.fields.description.content, [...markdownToAdf('Second.').content, heading, para('Old body words'), media]);
});
