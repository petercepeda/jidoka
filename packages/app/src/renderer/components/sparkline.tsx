import { Area, AreaChart, ResponsiveContainer } from 'recharts';
import type { RunPoint } from '@jidoka/core/inbox';

/** Cost per run as a tiny trend. A run with no recorded cost is a gap, not a zero. */
export function Sparkline({ series, color }: { series: RunPoint[]; color: string }) {
  const data = series.map((r) => ({ cost: r.costUsd ?? null }));
  if (data.filter((d) => d.cost !== null).length < 2) return <div className="h-6 w-16" aria-hidden />;
  return (
    <div className="h-6 w-16" aria-hidden>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 2, right: 0, bottom: 2, left: 0 }}>
          <Area type="monotone" dataKey="cost" stroke={color} fill={color} fillOpacity={0.15} strokeWidth={1.5} isAnimationActive={false} connectNulls={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
