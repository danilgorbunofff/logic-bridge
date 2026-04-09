'use client';

import { useEffect, useState } from 'react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts';

interface AnalyticsData {
  totalEvents: number;
  allowedCount: number;
  blockedCount: number;
  cacheHitRate: number;
  estimatedTokensSaved: number;
  estimatedCostSavedUsd: number;
  eventsByDay: Array<{ date: string; allowed: number; blocked: number }>;
}

function KPI({ label, value, sub }: { readonly label: string; readonly value: string; readonly sub?: string }) {
  return (
    <div
      style={{
        background: '#313244', borderRadius: 12, padding: '20px 24px',
        display: 'flex', flexDirection: 'column', gap: 4,
      }}
    >
      <span style={{ fontSize: 13, color: '#9399b2' }}>{label}</span>
      <span style={{ fontSize: 32, fontWeight: 700, color: '#cba6f7' }}>{value}</span>
      {sub && <span style={{ fontSize: 12, color: '#6c7086' }}>{sub}</span>}
    </div>
  );
}

export default function AnalyticsPage() {
  const [data, setData] = useState<AnalyticsData | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch('/api/analytics')
      .then((r) => r.json() as Promise<AnalyticsData>)
      .then((d) => { setData(d); setLoading(false); })
      .catch(() => setLoading(false));
  }, []);

  if (loading) return <p style={{ color: '#9399b2' }}>Loading analytics...</p>;
  if (!data) return <p role="alert" style={{ color: '#f38ba8' }}>Failed to load analytics.</p>;

  return (
    <div style={{ maxWidth: 1100 }}>
      <h1 style={{ marginBottom: 4 }}>Analytics</h1>
      <p style={{ color: '#9399b2', marginBottom: 32 }}>
        Token savings, cache efficiency, and agent activity at a glance.
      </p>

      {/* KPI Grid */}
      <div
        style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 16, marginBottom: 40 }}
        role="region"
        aria-label="Key performance indicators"
      >
        <KPI
          label="Tokens Saved"
          value={data.estimatedTokensSaved.toLocaleString()}
          sub="vs. sending full context every time"
        />
        <KPI
          label="Cost Saved"
          value={`$${data.estimatedCostSavedUsd.toFixed(2)}`}
          sub="estimated Claude API input cost"
        />
        <KPI
          label="Cache Hit Rate"
          value={`${(data.cacheHitRate * 100).toFixed(1)}%`}
          sub="actions served from L1/L2 cache"
        />
        <KPI
          label="Total Events"
          value={data.totalEvents.toLocaleString()}
          sub={`${data.allowedCount} allowed / ${data.blockedCount} blocked`}
        />
      </div>

      {/* Activity Chart */}
      <section aria-label="Agent activity by day">
        <h2 style={{ fontSize: 16, fontWeight: 600, marginBottom: 16 }}>Activity by Day</h2>
        <div style={{ background: '#313244', borderRadius: 12, padding: 24 }}>
          <ResponsiveContainer width="100%" height={280}>
            <BarChart data={data.eventsByDay} margin={{ top: 5, right: 20, bottom: 5, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#45475a" />
              <XAxis dataKey="date" tick={{ fill: '#9399b2', fontSize: 12 }} />
              <YAxis tick={{ fill: '#9399b2', fontSize: 12 }} />
              <Tooltip
                contentStyle={{ background: '#181825', border: '1px solid #45475a', borderRadius: 8, color: '#cdd6f4' }}
              />
              <Bar dataKey="allowed" name="Allowed" fill="#a6e3a1" radius={[4, 4, 0, 0]} />
              <Bar dataKey="blocked" name="Blocked" fill="#f38ba8" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </section>
    </div>
  );
}
