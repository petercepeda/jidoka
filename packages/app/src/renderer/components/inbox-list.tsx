import type { InboxRow } from '@jidoka/core/inbox';
import { ATTENTION } from '@/lib/attention';
import { ago, cn, usd } from '@/lib/utils';
import { Sparkline } from './sparkline';

export function InboxList({ rows, selectedId, onSelect }: { rows: InboxRow[]; selectedId?: string; onSelect: (id: string) => void }) {
  return (
    <ul className="flex flex-col gap-1 p-2" role="listbox" aria-label="Work items">
      {rows.map((r) => {
        const a = ATTENTION[r.attention];
        const Icon = a.icon;
        return (
          <li key={r.id} role="option" aria-selected={r.id === selectedId}>
            <button
              onClick={() => onSelect(r.id)}
              className={cn('flex w-full items-center gap-3 rounded-lg border border-transparent px-3 py-2.5 text-left transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-primary', r.id === selectedId && 'border-border bg-accent')}
            >
              <span className="relative flex size-6 shrink-0 items-center justify-center" style={{ color: a.color }}>
                {r.attention === 'running' && <span className="live-dot absolute inset-1 rounded-full" />}
                <Icon className="size-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{r.title}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {r.ticketKey && <span className="font-mono">{r.ticketKey} · </span>}
                  {r.reason}
                </span>
              </span>
              <span className="flex shrink-0 flex-col items-end gap-0.5">
                <Sparkline series={r.series} color={a.color} />
                <span className="text-[11px] text-muted-foreground">{usd(r.usage?.costUsd)} · {ago(r.updatedAt)}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
