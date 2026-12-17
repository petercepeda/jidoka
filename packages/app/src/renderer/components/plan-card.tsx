import { useState } from 'react';
import { Hammer } from 'lucide-react';
import type { BuildPlan } from '@jidoka/core/plan';
import { Button } from './ui/button';

/** What the agent will do, in its own words. */
export function PlanText({ plan }: { plan: BuildPlan }) {
  return (
    <div className="flex flex-col gap-3 text-sm">
      <ol className="flex list-decimal flex-col gap-1 pl-5">{plan.steps.map((s, i) => <li key={i} className="whitespace-pre-wrap break-words">{s}</li>)}</ol>
      {plan.decisions.length > 0 && (
        <div>
          <p className="font-medium">What it decided</p>
          <ul className="mt-1 flex list-disc flex-col gap-1 pl-5 text-muted-foreground">{plan.decisions.map((d, i) => <li key={i} className="break-words">{d}</li>)}</ul>
        </div>
      )}
      {plan.note && <p className="whitespace-pre-wrap break-words"><span className="font-medium">You added:</span> {plan.note}</p>}
    </div>
  );
}

/** A plan waiting for the person. One click accepts all of it; saying something is optional. */
export function PlanApproval({ plan, busy, onApprove, onDismiss }: { plan: BuildPlan; busy: boolean; onApprove: (note?: string) => void; onDismiss: () => void }) {
  const [note, setNote] = useState('');
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm"><span className="font-medium">This needs your approval first.</span> {plan.why}</p>
      <PlanText plan={plan} />
      <textarea aria-label="Anything to change" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Anything to do differently? (optional)"
        className="w-full rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-primary" />
      <div className="flex gap-2">
        <Button variant="primary" size="sm" disabled={busy} onClick={() => onApprove(note.trim() || undefined)}><Hammer className="size-4" /> Approve and build</Button>
        <Button variant="ghost" size="sm" disabled={busy} onClick={onDismiss}>Dismiss</Button>
      </div>
      <p className="text-xs text-muted-foreground">Nothing has been pushed. Building works on a new branch and opens a draft pull request.</p>
    </div>
  );
}
