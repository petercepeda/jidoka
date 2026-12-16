import { useState } from 'react';
import { api } from '@/lib/api';
import { Button } from './ui/button';

/**
 * The agent program's own sign-in, run in a real terminal window (it is interactive). When the person says
 * they are done, the same one-word test used in Settings proves it works.
 */
export function SignIn({ bin, onResult }: { bin: string; onResult: (r: { ok: boolean; detail: string }) => void }) {
  const [step, setStep] = useState<'idle' | 'opened' | 'checking' | 'done'>('idle');

  const open = async () => {
    const r = await api.signIn(bin);
    if (r.ok) setStep('opened'); else onResult(r);
  };
  const check = async () => {
    setStep('checking');
    const r = await api.testTool('claude', bin);
    onResult(r);
    setStep(r.ok ? 'done' : 'opened');
  };

  if (step === 'done') return <p role="status" className="text-sm text-ok">✓ Signed in</p>;
  if (step === 'idle') return <div><Button variant="primary" size="sm" onClick={() => void open()}>Sign in</Button></div>;
  return (
    <div className="flex w-full flex-col gap-2 rounded-lg border border-border bg-muted/30 p-3" role="status">
      <p className="text-sm">A terminal window opened. Finish signing in there: it opens your browser, and any code goes in that window. When it says you are signed in, come back and check.</p>
      <div className="flex gap-2">
        <Button variant="primary" size="sm" disabled={step === 'checking'} onClick={() => void check()}>{step === 'checking' ? 'Checking…' : "I've signed in. Check"}</Button>
        <Button variant="ghost" size="sm" disabled={step === 'checking'} onClick={() => void open()}>Open it again</Button>
      </div>
    </div>
  );
}
