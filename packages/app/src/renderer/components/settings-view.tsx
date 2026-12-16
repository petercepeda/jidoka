import { useEffect, useMemo, useState } from 'react';
import { CircleAlert, CircleCheck, FolderOpen, Plus, Trash2 } from 'lucide-react';
import { type Settings } from '@jidoka/core/settings';
import { DEFAULT_DISCLOSURE } from '@jidoka/core/prompts';
import type { PermissionMode } from '@jidoka/core';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Button } from './ui/button';
import { SignIn } from './sign-in';
import { Card, CardBody, CardHeader, CardTitle } from './ui/card';

const input = 'h-9 w-full rounded-lg border border-border bg-muted/50 px-3 text-sm focus-visible:outline-2 focus-visible:outline-primary';
type Row = { repo: string; path: string; check?: { exists: boolean; isGitRepo: boolean } };
type Form = { rows: Row[]; workRoot: string; claudePath: string; ghPath: string; maxPermission: PermissionMode; disclosure: string };

const toForm = (s: Settings): Form => ({
  rows: Object.entries(s.repos).map(([repo, path]) => ({ repo, path })),
  workRoot: s.workRoot ?? '', claudePath: s.claudePath ?? '', ghPath: s.ghPath ?? '', maxPermission: s.maxPermission, disclosure: s.disclosure ?? '',
});
const comparable = (f: Form) => JSON.stringify({ ...f, rows: f.rows.map(({ repo, path }) => ({ repo: repo.trim(), path: path.trim() })) });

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
  if (problems.length) return { problems };
  const s: Settings = { repos, maxPermission: f.maxPermission };
  if (f.workRoot.trim()) s.workRoot = f.workRoot.trim();
  if (f.claudePath.trim()) s.claudePath = f.claudePath.trim();
  if (f.ghPath.trim()) s.ghPath = f.ghPath.trim();
  if (f.disclosure.trim()) s.disclosure = f.disclosure.trim();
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

export function SettingsView() {
  const [saved, setSaved] = useState<Form>();
  const [form, setForm] = useState<Form>();
  const [loadNote, setLoadNote] = useState<string[]>([]);
  const [problems, setProblems] = useState<string[]>([]);
  const [note, setNote] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [tools, setTools] = useState<Record<string, { busy?: boolean; ok?: boolean; detail?: string }>>({});

  useEffect(() => {
    void api.getSettings().then(async ({ settings, problems }) => {
      const f = toForm(settings);
      f.rows = await Promise.all(f.rows.map(async (r) => ({ ...r, check: await api.checkPath(r.path) })));
      setSaved(f); setForm(f); setLoadNote(problems);
    });
  }, []);

  const dirty = useMemo(() => !!form && !!saved && comparable(form) !== comparable(saved), [form, saved]);
  if (!form || !saved) return <div className="p-6 text-sm text-muted-foreground">Loading settings…</div>;

  const set = (patch: Partial<Form>) => { setForm({ ...form, ...patch }); setNote(undefined); };
  const setRow = (i: number, patch: Partial<Row>) => set({ rows: form.rows.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  const checkRow = async (i: number, path: string) => setRow(i, { path, check: path.trim() ? await api.checkPath(path.trim()) : undefined });
  const browse = async (i: number) => { const p = await api.pickFolder('Choose the local clone'); if (p) await checkRow(i, p); };
  const browseRoot = async () => { const p = await api.pickFolder('Choose where run checkouts are kept'); if (p) set({ workRoot: p }); };
  const test = async (tool: 'claude' | 'gh', bin: string) => {
    setTools((t) => ({ ...t, [tool]: { busy: true } }));
    const r = await api.testTool(tool, bin);
    setTools((t) => ({ ...t, [tool]: { ok: r.ok, detail: r.detail } }));
  };
  const save = async () => {
    const { settings, problems: local } = toSettings(form);
    if (!settings) { setProblems(local); return; }
    setSaving(true);
    try {
      const r = await api.saveSettings(settings);
      if (r.ok) { setProblems([]); setSaved(form); setNote(r.note ?? 'Saved.'); } else setProblems(r.problems);
    } finally { setSaving(false); }
  };

  const status = (r: Row) => !r.check ? null : !r.check.exists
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
        <CardHeader><CardTitle>Repositories</CardTitle></CardHeader>
        <CardBody className="flex flex-col gap-3">
          <p className="text-sm text-muted-foreground">Jidoka reads and reviews code in your own local clones. It never clones anything for you.</p>
          {form.rows.length === 0 && <p className="text-sm text-muted-foreground">No repositories yet.</p>}
          {form.rows.map((r, i) => (
            <div key={i} className="flex flex-col gap-1.5">
              <div className="flex gap-2">
                <input className={cn(input, 'max-w-56')} value={r.repo} placeholder="owner/name" aria-label="Repository" onChange={(e) => setRow(i, { repo: e.target.value })} />
                <input className={input} value={r.path} placeholder="Folder of your local clone" aria-label="Folder" onChange={(e) => setRow(i, { path: e.target.value })} onBlur={(e) => void checkRow(i, e.target.value)} />
                <Button onClick={() => void browse(i)} aria-label="Browse for folder"><FolderOpen className="size-4" /> Browse</Button>
                <Button variant="ghost" onClick={() => set({ rows: form.rows.filter((_, j) => j !== i) })} aria-label="Remove repository"><Trash2 className="size-4" /></Button>
              </div>
              {status(r)}
            </div>
          ))}
          <div><Button size="sm" onClick={() => set({ rows: [...form.rows, { repo: '', path: '' }] })}><Plus className="size-4" /> Add repository</Button></div>
        </CardBody>
      </Card>

      <Card>
        <CardHeader><CardTitle>Tools</CardTitle></CardHeader>
        <CardBody className="flex flex-col gap-4">
          {toolRow('claude', 'Agent program', form.claudePath, 'claude', 'Leave empty to use "claude" from your PATH. Test checks it runs.', 'claudePath')}
          {toolRow('gh', 'GitHub CLI', form.ghPath, 'gh', 'Leave empty to use "gh" from your PATH. Test checks that you are logged in.', 'ghPath')}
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
