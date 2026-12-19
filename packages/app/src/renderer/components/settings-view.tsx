import { useEffect, useMemo, useState } from 'react';
import { CircleAlert, CircleCheck, FolderOpen, Plus, Trash2 } from 'lucide-react';
import { type JiraSettings, type Product, type Settings } from '@jidoka/core/settings';
import { jiraSite } from '@jidoka/core/ticket-keys';
import { DEFAULT_DISCLOSURE } from '@jidoka/core/prompts';
import type { PermissionMode, RunKind } from '@jidoka/core';
import { api } from '@/lib/api';
import { KIND_LABEL } from '@/lib/attention';
import { cn } from '@/lib/utils';
import type { CheckoutCandidate, CleanupResult, JiraFields, JiraTokenState } from '../../shared/api';
import { Button } from './ui/button';
import { SignIn } from './sign-in';
import { RepoFinder } from './repo-finder';
import { Card, CardBody, CardHeader, CardTitle } from './ui/card';

const input = 'h-9 w-full rounded-lg border border-border bg-muted/50 px-3 text-sm focus-visible:outline-2 focus-visible:outline-primary';
/** `id` only ties a product to its repositories while either is being edited, so renaming one keeps the tie. */
type Row = { id: number; repo: string; path: string; check?: { exists: boolean; isGitRepo: boolean; repo?: string } };
type ProductRow = { name: string; project: string; components: string; repoIds: number[] };
/** The kinds of run the app can start today. */
const MODEL_KINDS: RunKind[] = ['implement', 'refine', 'decompose', 'spike', 'review', 'address_comments', 'fix_checks', 'resolve_conflicts'];
type Form = { rows: Row[]; products: ProductRow[]; models: Partial<Record<RunKind, string>>; workRoot: string; claudePath: string; ghPath: string; githubHost: string; maxPermission: PermissionMode; disclosure: string; notifications: boolean; jiraUrl: string; jiraEmail: string; jiraProject: string; jiraEstimate: string; /** Only what was just typed. The saved token never comes back to the page. */ jiraToken: string };

const toForm = (s: Settings): Form => ({
  rows: Object.entries(s.repos).map(([repo, path], id) => ({ id, repo, path })),
  products: (s.products ?? []).map((p) => ({ name: p.name, project: p.project, components: (p.components ?? []).join(', '), repoIds: p.repos.map((r) => Object.keys(s.repos).indexOf(r)) })),
  models: { ...s.models },
  workRoot: s.workRoot ?? '', claudePath: s.claudePath ?? '', ghPath: s.ghPath ?? '', githubHost: s.githubHost ?? '', maxPermission: s.maxPermission, disclosure: s.disclosure ?? '', notifications: s.notifications !== false,
  jiraUrl: s.jira?.baseUrl ?? '', jiraEmail: s.jira?.email ?? '', jiraProject: (s.jira?.projectKeys ?? []).join(', '), jiraEstimate: s.jira?.estimateField ?? '', jiraToken: '',
});

const reposOf = (p: ProductRow, f: Form) => f.rows.filter((r) => p.repoIds.includes(r.id)).map((r) => r.repo.trim()).filter(Boolean);

const comparable = (f: Form) => JSON.stringify({ ...f, models: MODEL_KINDS.map((k) => f.models[k]?.trim() ?? ''), rows: f.rows.map(({ repo, path }) => ({ repo: repo.trim(), path: path.trim() })), products: f.products.map(({ repoIds: _, ...p }, i) => ({ ...p, repos: reposOf(f.products[i]!, f) })) });

const keysOf = (t: string) => [...new Set(t.split(',').map((k) => k.trim().toUpperCase()).filter(Boolean))];

function toJira(f: Form): JiraSettings | undefined {
  const url = f.jiraUrl.trim(), email = f.jiraEmail.trim(), projectKeys = keysOf(f.jiraProject), estimateField = f.jiraEstimate.trim();
  if (!url && !email && !projectKeys.length && !estimateField && !f.jiraToken.trim()) return undefined;
  return { baseUrl: jiraSite(url) ?? url, email, ...(projectKeys.length ? { projectKeys } : {}), ...(estimateField ? { estimateField } : {}) };
}

function toSettings(f: Form): { settings?: Settings; problems: string[] } {
  const problems: string[] = [];
  const repos: Record<string, string> = {};
  for (const r of f.rows) {
    const repo = r.repo.trim(), path = r.path.trim();
    if (!repo && !path) continue;
    if (!repo || !path) { problems.push('Each repository needs both a name (owner/name) and a folder.'); continue; }
    if (repos[repo]) problems.push(`${repo} is listed twice.`);
    repos[repo] = path;
  }
  const products: Product[] = [];
  for (const p of f.products) {
    const name = p.name.trim(), project = p.project.trim().toUpperCase(), components = p.components.split(',').map((c) => c.trim()).filter(Boolean), own = reposOf(p, f);
    if (!name && !project && !components.length && !own.length) continue;
    if (!name || !project) { problems.push('Each product needs both a name and a Jira project key.'); continue; }
    products.push({ name, project, ...(components.length ? { components } : {}), repos: own });
  }
  if (problems.length) return { problems };
  const s: Settings = { repos, maxPermission: f.maxPermission };
  if (f.workRoot.trim()) s.workRoot = f.workRoot.trim();
  if (f.claudePath.trim()) s.claudePath = f.claudePath.trim();
  if (f.ghPath.trim()) s.ghPath = f.ghPath.trim();
  if (f.githubHost.trim()) s.githubHost = f.githubHost.trim();
  if (f.disclosure.trim()) s.disclosure = f.disclosure.trim();
  if (!f.notifications) s.notifications = false;
  const jira = toJira(f);
  if (jira) s.jira = jira;
  if (products.length) s.products = products;
  const models = Object.fromEntries(Object.entries(f.models).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v));
  if (Object.keys(models).length) s.models = models;
  return { settings: s, problems };
}

const LEVELS: { value: PermissionMode; title: string; body: string }[] = [
  { value: 'bypassPermissions', title: 'Full, unattended', body: 'Runs can use commands without asking. Needed for runs that build and test code.' },
  { value: 'acceptEdits', title: 'Edits only', body: 'Runs can edit files, but commands that need approval may be refused.' },
  { value: 'default', title: 'Cautious', body: 'Nothing is pre-approved. Unattended runs may stop short.' },
];

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return <label className="flex flex-col gap-1.5"><span className="text-sm font-medium">{label}</span>{children}{hint && <span className="text-xs text-muted-foreground">{hint}</span>}</label>;
}

/** Jira shows people a field's name, never its id, so the id is looked up and picked by name. */
function EstimateField({ value, onChange, ready, load }: { value: string; onChange: (v: string) => void; ready: boolean; load: () => Promise<JiraFields> }) {
  const [found, setFound] = useState<JiraFields>();
  const [busy, setBusy] = useState(false);
  const find = async () => { setBusy(true); try { setFound(await load()); } finally { setBusy(false); } };
  const fields = found?.ok ? found.fields : [];
  const option = (f: { id: string; name: string }) => <option key={f.id} value={f.id}>{f.name} ({f.id.replace('customfield_', '')})</option>;
  return (
    <Field label="Estimate field" hint={fields.length ? 'The number in brackets tells apart fields with the same name.' : 'Optional. Without it, estimates are not checked. Find lists your fields by name.'}>
      <div className="flex gap-2">
        {fields.length ? (
          <select className={input} value={value} onChange={(e) => onChange(e.target.value)}>
            <option value="">None</option>
            {value && !fields.some((f) => f.id === value) && <option value={value}>{value} (not a number field here)</option>}
            {fields.some((f) => f.likely) && <optgroup label="Likely">{fields.filter((f) => f.likely).map(option)}</optgroup>}
            <optgroup label="Other number fields">{fields.filter((f) => !f.likely).map(option)}</optgroup>
          </select>
        ) : <input className={input} value={value} placeholder="customfield_10016" onChange={(e) => onChange(e.target.value)} />}
        <Button type="button" onClick={(e) => { e.preventDefault(); void find(); }} disabled={busy || !ready}>{busy ? 'Finding…' : 'Find'}</Button>
      </div>
      {found && !found.ok && <span role="status" className="text-xs text-bad">{found.error}</span>}
      {found?.ok && !fields.length && <span role="status" className="text-xs text-muted-foreground">This Jira has no number fields, so there is no estimate to check.</span>}
    </Field>
  );
}

function formatAge(finishedAt: string): string {
  const days = Math.floor((Date.now() - new Date(finishedAt).getTime()) / (24 * 60 * 60 * 1000));
  if (days === 0) return 'today';
  if (days === 1) return '1 day ago';
  return `${days} days ago`;
}

function reasonLabel(reason: CheckoutCandidate['reason']): string {
  return reason === 'pr_closed' ? 'pull request merged or closed' : 'run finished more than 7 days ago';
}

function CleanupSection() {
  const [state, setState] = useState<'idle' | 'scanning' | 'removing'>('idle');
  const [candidates, setCandidates] = useState<CheckoutCandidate[]>();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [result, setResult] = useState<CleanupResult & { note: string }>();
  const [error, setError] = useState<string>();

  const scan = async () => {
    setState('scanning');
    setError(undefined);
    setResult(undefined);
    const r = await api.listCleanupCandidates();
    if (!r.ok) { setError(r.error); setState('idle'); return; }
    setCandidates(r.candidates);
    setSelected(new Set(r.candidates.map((c) => c.runId)));
    setState('idle');
  };

  const remove = async () => {
    if (!selected.size) return;
    setState('removing');
    const r = await api.removeCheckouts([...selected]);
    if (!r.ok) { setError(r.error); setState('removing'); setState('idle'); return; }
    const note = r.removed === 0
      ? 'Nothing was removed.'
      : r.removed === 1 ? '1 checkout removed.' : `${r.removed} checkouts removed.`;
    setResult({ ...r, note });
    // Refresh the list after removal.
    const after = await api.listCleanupCandidates();
    if (after.ok) { setCandidates(after.candidates); setSelected(new Set(after.candidates.map((c) => c.runId))); }
    setState('idle');
  };

  const toggle = (runId: string) => {
    setSelected((s) => { const n = new Set(s); n.has(runId) ? n.delete(runId) : n.add(runId); return n; });
  };

  return (
    <Card>
      <CardHeader><CardTitle>Clean up checkouts</CardTitle></CardHeader>
      <CardBody className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">
          Each run creates a git worktree. Scan for ones that are safe to remove: their pull request is merged or closed, or the run finished more than 7 days ago and the worktree has no uncommitted changes or unpushed commits.
        </p>
        <div>
          <Button onClick={() => void scan()} disabled={state !== 'idle'}>{state === 'scanning' ? 'Scanning…' : 'Scan'}</Button>
        </div>
        {error && <p role="alert" className="text-sm text-bad">{error}</p>}
        {candidates !== undefined && candidates.length === 0 && !result && (
          <p className="text-sm text-muted-foreground">Nothing to clean up.</p>
        )}
        {candidates !== undefined && candidates.length > 0 && (
          <>
            <div className="flex flex-col gap-1.5">
              {candidates.map((c) => (
                <label key={c.runId} className="flex cursor-pointer items-start gap-3 rounded-lg border border-border p-3 text-sm">
                  <input type="checkbox" className="mt-0.5" checked={selected.has(c.runId)} onChange={() => toggle(c.runId)} />
                  <span className="flex flex-col gap-0.5">
                    <span className="font-medium">{c.repo}</span>
                    <span className="text-muted-foreground">{c.branch ?? 'review checkout'} · {formatAge(c.finishedAt)} · {reasonLabel(c.reason)}</span>
                    <span className="break-all text-xs text-muted-foreground/70">{c.checkoutPath}</span>
                  </span>
                </label>
              ))}
            </div>
            <div>
              <Button
                variant="primary"
                onClick={() => void remove()}
                disabled={selected.size === 0 || state !== 'idle'}
              >
                {state === 'removing' ? 'Removing…' : `Remove ${selected.size === candidates.length ? 'all' : selected.size} selected`}
              </Button>
            </div>
          </>
        )}
        {result && (
          <div className="flex flex-col gap-1 text-sm">
            <p className="text-ok">{result.note}</p>
            {result.skipped.map((s) => (
              <p key={s.runId} className="text-warn">Skipped {s.checkoutPath}: {s.reason}</p>
            ))}
          </div>
        )}
      </CardBody>
    </Card>
  );
}

export function SettingsView() {
  const [saved, setSaved] = useState<Form>();
  const [form, setForm] = useState<Form>();
  const [loadNote, setLoadNote] = useState<string[]>([]);
  const [problems, setProblems] = useState<string[]>([]);
  const [note, setNote] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [jiraToken, setJiraToken] = useState<JiraTokenState>('none');
  const [tools, setTools] = useState<Record<string, { busy?: boolean; ok?: boolean; detail?: string }>>({});

  useEffect(() => {
    void api.getSettings().then(async ({ settings, problems, jiraToken }) => {
      const f = toForm(settings);
      f.rows = await Promise.all(f.rows.map(async (r) => ({ ...r, check: await api.checkPath(r.path) })));
      setSaved(f); setForm(f); setLoadNote(problems); setJiraToken(jiraToken);
    });
  }, []);

  // Which repository a folder is of depends on the GitHub host, so a new host looks at every folder again.
  const host = form?.githubHost;
  useEffect(() => {
    if (host === undefined) return;
    let current = true;
    const t = setTimeout(() => void (async () => {
      const paths = [...new Set((form?.rows ?? []).map((r) => r.path.trim()).filter(Boolean))];
      const checks = new Map(await Promise.all(paths.map(async (p) => [p, await api.checkPath(p, host)] as const)));
      if (current) setForm((f) => f && { ...f, rows: f.rows.map((r) => ({ ...r, check: checks.get(r.path.trim()) ?? r.check })) });
    })(), 400);
    return () => { current = false; clearTimeout(t); };
  }, [host]); // eslint-disable-line react-hooks/exhaustive-deps

  const dirty = useMemo(() => !!form && !!saved && comparable(form) !== comparable(saved), [form, saved]);
  if (!form || !saved) return <div className="p-6 text-sm text-muted-foreground">Loading settings…</div>;

  const set = (patch: Partial<Form>) => { setForm((f) => f && { ...f, ...patch }); setNote(undefined); };
  const setRow = (i: number, patch: Partial<Row>) => set({ rows: form.rows.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  const setProduct = (i: number, patch: Partial<ProductRow>) => set({ products: form.products.map((p, j) => (j === i ? { ...p, ...patch } : p)) });
  // A folder whose origin names the repository fills in the name, when none was typed.
  const checkRow = async (i: number, path: string) => {
    const check = path.trim() ? await api.checkPath(path.trim(), form.githubHost) : undefined;
    setForm((f) => f && { ...f, rows: f.rows.map((r, j) => (j === i ? { ...r, path, check, repo: r.repo.trim() || check?.repo || '' } : r)) });
    setNote(undefined);
  };
  const addClones = async (clones: { repo: string; path: string }[]) => {
    const checked = await Promise.all(clones.map(async (c) => ({ ...c, check: await api.checkPath(c.path, form.githubHost) })));
    setForm((f) => {
      if (!f) return f;
      const kept = f.rows.filter((r) => r.repo.trim() || r.path.trim()); // a blank row was only waiting to be filled
      let id = Math.max(-1, ...f.rows.map((r) => r.id));
      return { ...f, rows: [...kept, ...checked.map((c) => ({ id: ++id, ...c }))] };
    });
    setNote(undefined);
  };
  const browse = async (i: number) => { const p = await api.pickFolder('Choose the local clone', form.rows[i]?.path.trim(), [...form.rows].reverse().map((r) => r.path.trim()).find(Boolean)); if (p) await checkRow(i, p); };
  const browseRoot = async () => { const p = await api.pickFolder('Choose where run checkouts are kept', form.workRoot.trim()); if (p) set({ workRoot: p }); };
  const test = async (tool: 'claude' | 'gh', bin: string) => {
    setTools((t) => ({ ...t, [tool]: { busy: true } }));
    const r = await api.testTool(tool, bin, tool === 'gh' ? form.githubHost : undefined);
    setTools((t) => ({ ...t, [tool]: { ok: r.ok, detail: r.detail } }));
  };
  const testJira = async () => {
    const jira = toJira(form);
    if (!jira) return;
    setTools((t) => ({ ...t, jira: { busy: true } }));
    const r = await api.testJira(jira, form.jiraToken.trim() || undefined);
    setTools((t) => ({ ...t, jira: { ok: r.ok, detail: r.detail } }));
  };
  // The saved token belongs to the saved site, so a new address needs a new token.
  const tokenKept = jiraToken === 'saved' && toJira(form)?.baseUrl === saved.jiraUrl;
  const save = async () => {
    const { settings, problems: local } = toSettings(form);
    if (!settings) { setProblems(local); return; }
    setSaving(true);
    try {
      const r = await api.saveSettings(settings, form.jiraToken.trim() || undefined);
      const kept: Form = { ...form, jiraUrl: settings.jira?.baseUrl ?? '', jiraProject: (settings.jira?.projectKeys ?? []).join(', '), jiraToken: '' };
      if (r.ok) { setProblems([]); setForm(kept); setSaved(kept); setJiraToken(r.jiraToken); setNote(r.note ?? 'Saved.'); } else setProblems(r.problems);
    } finally { setSaving(false); }
  };

  /** The folder is a clone of something other than the name beside it: a typing slip that would only show up when a run fails. */
  const misnamed = (r: Row) => !!r.check?.repo && !!r.repo.trim() && r.check.repo.toLowerCase() !== r.repo.trim().toLowerCase();
  const status = (r: Row, i: number) => misnamed(r)
    ? <span className="flex flex-wrap items-center gap-2 text-xs text-warn"><span className="flex items-center gap-1"><CircleAlert className="size-3.5" /> This folder is a clone of {r.check!.repo}</span><button type="button" className="underline hover:text-foreground" onClick={() => setRow(i, { repo: r.check!.repo! })}>Use that name</button></span>
    : !r.check ? null : !r.check.exists
    ? <span className="flex items-center gap-1 text-xs text-bad"><CircleAlert className="size-3.5" /> Folder not found</span>
    : r.check.isGitRepo
      ? <span className="flex items-center gap-1 text-xs text-ok"><CircleCheck className="size-3.5" /> Git repository</span>
      : <span className="flex items-center gap-1 text-xs text-warn"><CircleAlert className="size-3.5" /> This folder is not a git repository</span>;

  const toolRow = (tool: 'claude' | 'gh', label: string, value: string, placeholder: string, hint: string, key: 'claudePath' | 'ghPath') => (
    <Field label={label} hint={hint}>
      <div className="flex gap-2">
        <input className={input} value={value} placeholder={placeholder} onChange={(e) => set({ [key]: e.target.value } as Partial<Form>)} />
        <Button onClick={() => void test(tool, value)} disabled={tools[tool]?.busy}>{tools[tool]?.busy ? 'Testing…' : 'Test'}</Button>
      </div>
      {tools[tool]?.detail && <span className={cn('text-xs', tools[tool]?.busy ? 'text-muted-foreground' : tools[tool]?.ok ? 'text-ok' : 'text-bad')}>{tools[tool]?.busy ? '' : tools[tool]?.ok ? '✓ ' : '✗ '}{tools[tool]?.detail}</span>}
      {tool === 'claude' && tools.claude?.ok === false && /not signed in/.test(tools.claude.detail ?? '') && <SignIn bin={form.claudePath} onResult={(r) => setTools((t) => ({ ...t, claude: { ok: r.ok, detail: r.detail } }))} />}
    </Field>
  );

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4 p-6 pb-24">
      <header>
        <h1 className="text-xl font-semibold">Settings</h1>
        <p className="mt-1 text-sm text-muted-foreground">These apply to you on this computer. Profiles and sign-in will come later.</p>
      </header>
      {loadNote.length > 0 && <p role="status" className="rounded-lg border border-warn/30 bg-warn/10 p-3 text-sm text-warn">{loadNote.join(' ')}</p>}

      <Card>
        <CardHeader><CardTitle>Tools</CardTitle></CardHeader>
        <CardBody className="flex flex-col gap-4">
          <Field label="GitHub host" hint="For GitHub Enterprise, your company's GitHub, like github.example.com. Leave empty for github.com. Log in once with: gh auth login --hostname <host>">
            <input className={input} value={form.githubHost} placeholder="github.com" onChange={(e) => set({ githubHost: e.target.value })} />
          </Field>
          {toolRow('gh', 'GitHub CLI', form.ghPath, 'gh', 'Leave empty to use "gh" from your PATH. Test checks that you are logged in to the GitHub above.', 'ghPath')}
          {toolRow('claude', 'Agent program', form.claudePath, 'claude', 'Leave empty to use "claude" from your PATH. Test checks it runs.', 'claudePath')}
        </CardBody>
      </Card>

      <Card>
        <CardHeader><CardTitle>Repositories</CardTitle></CardHeader>
        <CardBody className="flex flex-col gap-3">
          <p className="text-sm text-muted-foreground">Jidoka reads and reviews code in your own local clones. It never clones anything for you.</p>
          <RepoFinder host={form.githubHost} added={form.rows} auto={saved.rows.length === 0} onAdd={(c) => void addClones(c)} />
          {form.rows.length === 0 && <p className="text-sm text-muted-foreground">No repositories yet.</p>}
          {form.rows.map((r, i) => (
            <div key={r.id} className="flex flex-col gap-1.5">
              <div className="flex gap-2">
                <input className={cn(input, 'max-w-56')} value={r.repo} placeholder="owner/name" aria-label="Repository" onChange={(e) => setRow(i, { repo: e.target.value })} />
                <input className={input} value={r.path} placeholder="Folder of your local clone" aria-label="Folder" onChange={(e) => setRow(i, { path: e.target.value })} onBlur={(e) => void checkRow(i, e.target.value)} />
                <Button onClick={() => void browse(i)} aria-label="Browse for folder"><FolderOpen className="size-4" /> Browse</Button>
                <Button variant="ghost" onClick={() => set({ rows: form.rows.filter((_, j) => j !== i) })} aria-label="Remove repository"><Trash2 className="size-4" /></Button>
              </div>
              {status(r, i)}
            </div>
          ))}
          <div><Button size="sm" onClick={() => set({ rows: [...form.rows, { id: Math.max(-1, ...form.rows.map((r) => r.id)) + 1, repo: '', path: '' }] })}><Plus className="size-4" /> Add repository</Button></div>
        </CardBody>
      </Card>

      <Card>
        <CardHeader><CardTitle>Jira</CardTitle></CardHeader>
        <CardBody className="flex flex-col gap-4">
          <p className="text-sm text-muted-foreground">Optional. Read tickets from Jira Cloud next to your GitHub issues. Jidoka changes a ticket only when you confirm it. Clear every field and save to disconnect.</p>
          <Field label="Site">
            <input className={input} value={form.jiraUrl} placeholder="https://example.atlassian.net" onChange={(e) => set({ jiraUrl: e.target.value })} />
          </Field>
          <Field label="Email">
            <input className={input} type="email" value={form.jiraEmail} placeholder="The email you sign in to Jira with" onChange={(e) => set({ jiraEmail: e.target.value })} />
          </Field>
          <Field label="API token" hint="Encrypted by your operating system and kept only on this computer. Create one in your Atlassian account, under Security.">
            <input className={input} type="password" autoComplete="off" spellCheck={false} value={form.jiraToken} placeholder={tokenKept ? 'Saved. Leave empty to keep it.' : 'Paste a token'} onChange={(e) => set({ jiraToken: e.target.value })} />
            {jiraToken === 'unreadable' && !form.jiraToken && <span className="text-xs text-bad">The saved token could not be read on this computer. Paste it again.</span>}
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Projects" hint="The keys of the projects to list tickets from, with commas between. You can add any other ticket by typing its key.">
              <input className={input} value={form.jiraProject} placeholder="DEMO, SHOP" onChange={(e) => set({ jiraProject: e.target.value })} />
            </Field>
            <EstimateField value={form.jiraEstimate} onChange={(v) => set({ jiraEstimate: v })} ready={!!toJira(form)} load={() => api.jiraFields(toJira(form)!, form.jiraToken.trim() || undefined)} />
          </div>
          <div className="flex items-center gap-3">
            <Button onClick={() => void testJira()} disabled={tools.jira?.busy || !toJira(form)}>{tools.jira?.busy ? 'Testing…' : 'Test connection'}</Button>
            {tools.jira?.detail && <span role="status" className={cn('text-xs', tools.jira.ok ? 'text-ok' : 'text-bad')}>{tools.jira.ok ? '✓ ' : '✗ '}{tools.jira.detail}</span>}
          </div>
        </CardBody>
      </Card>

      <Card>
        <CardHeader><CardTitle>Products</CardTitle></CardHeader>
        <CardBody className="flex flex-col gap-3">
          <p className="text-sm text-muted-foreground">Optional. Says which repositories a project's tickets are built in, so a ticket only offers those. Give it components to cover just part of a project. Each product can also be listed on its own when you add work.</p>
          {form.products.length > 0 && !toJira(form) && <p className="text-sm text-warn">Products need the Jira connection above.</p>}
          {form.products.map((p, i) => (
            <div key={i} role="group" aria-label={p.name.trim() || 'New product'} className="flex flex-col gap-3 rounded-lg border border-border p-3">
              <div className="flex gap-2">
                <input className={input} value={p.name} placeholder="Product name" aria-label="Product name" onChange={(e) => setProduct(i, { name: e.target.value })} />
                <input className={cn(input, 'max-w-40')} value={p.project} placeholder="Project key" aria-label="Jira project key" onChange={(e) => setProduct(i, { project: e.target.value })} />
                <Button variant="ghost" onClick={() => set({ products: form.products.filter((_, j) => j !== i) })} aria-label="Remove product"><Trash2 className="size-4" /></Button>
              </div>
              <Field label="Components" hint="As Jira spells them, with commas between. Empty means the whole project.">
                <input className={input} value={p.components} placeholder="Checkout, Basket" onChange={(e) => setProduct(i, { components: e.target.value })} />
              </Field>
              <fieldset className="flex flex-wrap gap-x-4 gap-y-2">
                <legend className="mb-1.5 text-sm font-medium">Repositories</legend>
                {form.rows.filter((r) => r.repo.trim()).map((r) => (
                  <label key={r.id} className="flex cursor-pointer items-center gap-2 text-sm">
                    <input type="checkbox" checked={p.repoIds.includes(r.id)} onChange={(e) => setProduct(i, { repoIds: e.target.checked ? [...p.repoIds, r.id] : p.repoIds.filter((x) => x !== r.id) })} />
                    {r.repo.trim()}
                  </label>
                ))}
                {!form.rows.some((r) => r.repo.trim()) && <p className="text-sm text-muted-foreground">Add a repository above first.</p>}
              </fieldset>
            </div>
          ))}
          <div><Button size="sm" onClick={() => set({ products: [...form.products, { name: '', project: keysOf(form.jiraProject).length === 1 ? keysOf(form.jiraProject)[0]! : '', components: '', repoIds: [] }] })}><Plus className="size-4" /> Add product</Button></div>
        </CardBody>
      </Card>

      <Card>
        <CardHeader><CardTitle>Runs</CardTitle></CardHeader>
        <CardBody className="flex flex-col gap-4">
          <Field label="Checkout location" hint="Where each run gets its own working copy. Empty uses Jidoka's own folder.">
            <div className="flex gap-2">
              <input className={input} value={form.workRoot} placeholder="Default" onChange={(e) => set({ workRoot: e.target.value })} />
              <Button onClick={() => void browseRoot()}><FolderOpen className="size-4" /> Browse</Button>
            </div>
          </Field>
          <fieldset className="flex flex-col gap-3">
            <legend className="mb-1.5 text-sm font-medium">Models</legend>
            <datalist id="model-names"><option value="opus" /><option value="sonnet" /><option value="haiku" /></datalist>
            <div className="grid gap-3 sm:grid-cols-2">
              {MODEL_KINDS.map((k) => (
                <label key={k} className="flex flex-col gap-1.5">
                  <span className="text-xs text-muted-foreground">{KIND_LABEL[k]}</span>
                  <input className={input} list="model-names" spellCheck={false} value={form.models[k] ?? ''} placeholder="Default" onChange={(e) => set({ models: { ...form.models, [k]: e.target.value } })} />
                </label>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">A short name like sonnet, or a full model id. Empty uses the agent program's own default.</p>
          </fieldset>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">Permission level for unattended runs</legend>
            {LEVELS.map((l) => (
              <label key={l.value} className={cn('flex cursor-pointer gap-3 rounded-lg border p-3', form.maxPermission === l.value ? 'border-primary/50 bg-primary/5' : 'border-border')}>
                <input type="radio" name="perm" className="mt-1" checked={form.maxPermission === l.value} onChange={() => set({ maxPermission: l.value })} />
                <span><span className="block text-sm font-medium">{l.title}</span><span className="block text-xs text-muted-foreground">{l.body}</span></span>
              </label>
            ))}
            <p className="text-xs text-muted-foreground">Reviews never edit files, whatever you choose. If a run needs more than you allow, it steps down and tells you.</p>
          </fieldset>
        </CardBody>
      </Card>

      <Card>
        <CardHeader><CardTitle>Reviews</CardTitle></CardHeader>
        <CardBody>
          <Field label="Disclosure line" hint="Added once to the end of every review summary, so reviewers can tell an agent drafted it. One line.">
            <input className={input} value={form.disclosure} placeholder={DEFAULT_DISCLOSURE} onChange={(e) => set({ disclosure: e.target.value })} />
          </Field>
        </CardBody>
      </Card>

      <Card>
        <CardHeader><CardTitle>Notifications</CardTitle></CardHeader>
        <CardBody>
          <label className="flex cursor-pointer gap-3">
            <input type="checkbox" className="mt-1" checked={form.notifications} onChange={(e) => set({ notifications: e.target.checked })} />
            <span><span className="block text-sm font-medium">Tell me when something needs me</span><span className="block text-xs text-muted-foreground">When a run ends, or when checks fail, a comment arrives, changes are requested, a conflict appears, or your pull request is merged or closed. Only while Jidoka is open and you are in another window.</span></span>
          </label>
        </CardBody>
      </Card>

      <CleanupSection />

      <div className="fixed bottom-0 left-14 right-0 z-10 border-t border-border bg-background/90 backdrop-blur">
        <div className="mx-auto flex max-w-3xl items-center gap-3 p-3 px-6">
          <Button variant="primary" onClick={() => void save()} disabled={!dirty || saving}>{saving ? 'Saving…' : 'Save changes'}</Button>
          <Button variant="ghost" onClick={() => { setForm(saved); setProblems([]); setNote(undefined); }} disabled={!dirty}>Revert</Button>
          {problems.length > 0 ? <p role="alert" className="text-sm text-bad">{problems.join(' ')}</p> : note ? <p role="status" className="text-sm text-ok">{note}</p> : dirty ? <p className="text-sm text-muted-foreground">Unsaved changes</p> : null}
        </div>
      </div>
    </div>
  );
}
