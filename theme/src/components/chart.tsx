import { Line, LineChart, ResponsiveContainer, YAxis } from 'recharts';

/** Compact latency sparkline: milliseconds on a padded axis, no grid clutter. */
export function Chart({ data }: { data: number[] }) {
  const points = data.map((value, index) => ({ index, value }));
  const max = Math.max(20, ...data);
  return (
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={points} margin={{ top: 2, right: 0, bottom: 0, left: 0 }}>
        <YAxis hide domain={[0, Math.ceil((max * 1.25) / 10) * 10]} />
        <Line type="monotone" dataKey="value" stroke="var(--chart-1)" strokeWidth={1.6} dot={false} isAnimationActive={false} />
      </LineChart>
    </ResponsiveContainer>
  );
}
