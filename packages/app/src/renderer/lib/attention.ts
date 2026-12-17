import { CircleAlert, CircleCheck, Circle, Hand, Loader, type LucideIcon } from 'lucide-react';
import type { Attention } from '@jidoka/core/inbox';
import type { RunStatus } from '@jidoka/core';

export const ATTENTION: Record<Attention, { label: string; tone: 'primary' | 'bad' | 'live' | 'neutral' | 'ok'; icon: LucideIcon; color: string }> = {
  needs_decision: { label: 'Needs you', tone: 'primary', icon: Hand, color: 'var(--primary)' },
  failed: { label: 'Failed', tone: 'bad', icon: CircleAlert, color: 'var(--bad)' },
  running: { label: 'Running', tone: 'live', icon: Loader, color: 'var(--live)' },
  idle: { label: 'Idle', tone: 'neutral', icon: Circle, color: 'var(--muted-foreground)' },
  done: { label: 'Done', tone: 'ok', icon: CircleCheck, color: 'var(--ok)' },
};

export const RUN_COLOR: Record<RunStatus, string> = {
  complete: 'var(--ok)', running: 'var(--live)', blocked: 'var(--primary)', failed: 'var(--bad)', stopped: 'var(--muted-foreground)',
};
export const RUN_TONE: Record<RunStatus, 'ok' | 'live' | 'primary' | 'bad' | 'neutral'> = {
  complete: 'ok', running: 'live', blocked: 'primary', failed: 'bad', stopped: 'neutral',
};
export const KIND_LABEL: Record<string, string> = {
  implement: 'Build', spike: 'Spike', refine: 'Refine', decompose: 'Decompose', review: 'Review', reply: 'Reply', fix_checks: 'Fix checks', address_comments: 'Address comments', resolve_conflicts: 'Resolve conflicts',
};
export const GRADE_TONE = { ready: 'ok', needs_pass: 'primary', not_ready: 'bad' } as const;
