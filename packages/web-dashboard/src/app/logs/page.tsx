'use client';

import { useState, useEffect } from 'react';
import type { AuditEvent } from '@logicbridge/shared';

const PAGE_SIZE = 50;

const DECISION_STYLE: Record<string, React.CSSProperties> = {
  ALLOWED: { color: '#a6e3a1', fontWeight: 700 },
  BLOCKED: { color: '#f38ba8', fontWeight: 700 },
  PENDING: { color: '#f9e2af', fontWeight: 700 },
};

export default function AuditLogsPage() {
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [filter, setFilter] = useState('');
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    fetch('/api/audit?limit=1000')
      .then((r) => r.json() as Promise<{ events: AuditEvent[] }>)
      .then((data) => { setEvents(data.events); setLoading(false); })
      .catch(() => setLoading(false));
  }, []);

  const filtered = filter
    ? events.filter(
        (e) =>
          e.action.includes(filter) ||
          e.resource.toLowerCase().includes(filter.toLowerCase()) ||
          e.agentId.toLowerCase().includes(filter.toLowerCase()) ||
          e.decision.includes(filter.toUpperCase()),
      )
    : events;

  const totalPages = Math.ceil(filtered.length / PAGE_SIZE);
  const pageSlice = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

  return (
    <div style={{ maxWidth: 1200 }}>
      <h1 style={{ marginBottom: 4 }}>Audit Logs</h1>
      <p style={{ color: '#9399b2', marginBottom: 24 }}>
        Every action taken by your AI agents — nothing is hidden.
      </p>

      <div style={{ display: 'flex', gap: 16, marginBottom: 20, alignItems: 'center' }}>
        <label htmlFor="log-filter" style={{ display: 'none' }}>Filter logs</label>
        <input
          id="log-filter"
          type="search"
          placeholder="Filter by action, resource, agent, or decision..."
          value={filter}
          onChange={(e) => { setFilter(e.target.value); setPage(0); }}
          style={{
            flex: 1, maxWidth: 400, padding: '10px 14px', borderRadius: 8,
            background: '#313244', border: '1px solid #45475a',
            color: '#cdd6f4', fontSize: 14,
          }}
        />
        <span style={{ color: '#9399b2', fontSize: 14 }}>
          {filtered.length.toLocaleString()} event{filtered.length !== 1 ? 's' : ''}
        </span>
      </div>

      {loading ? (
        <p style={{ color: '#9399b2' }}>Loading audit log...</p>
      ) : (
        <>
          <div style={{ overflowX: 'auto' }}>
            <table
              role="table"
              aria-label="Audit log events"
              style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}
            >
              <thead>
                <tr style={{ background: '#181825', textAlign: 'left' }}>
                  {['Timestamp', 'Decision', 'Action', 'Agent', 'Resource'].map((h) => (
                    <th
                      key={h}
                      scope="col"
                      style={{ padding: '10px 12px', color: '#9399b2', fontWeight: 600, borderBottom: '1px solid #313244' }}
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {pageSlice.map((e) => (
                  <tr key={e.eventId} style={{ borderBottom: '1px solid #313244' }}>
                    <td style={{ padding: '10px 12px', color: '#6c7086', fontFamily: 'monospace' }}>
                      {new Date(e.timestamp).toLocaleString()}
                    </td>
                    <td style={{ padding: '10px 12px', ...DECISION_STYLE[e.decision] }}>
                      {e.decision}
                    </td>
                    <td style={{ padding: '10px 12px', color: '#cba6f7' }}>{e.action}</td>
                    <td style={{ padding: '10px 12px', color: '#89dceb' }}>{e.agentId}</td>
                    <td
                      style={{
                        padding: '10px 12px', color: '#bac2de',
                        maxWidth: 300, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                      }}
                      title={e.resource}
                    >
                      {e.resource}
                    </td>
                  </tr>
                ))}
                {pageSlice.length === 0 && (
                  <tr>
                    <td colSpan={5} style={{ padding: 24, textAlign: 'center', color: '#6c7086' }}>
                      No events match the current filter.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          {totalPages > 1 && (
            <nav aria-label="Audit log pagination" style={{ display: 'flex', gap: 8, marginTop: 16, justifyContent: 'center' }}>
              <button
                onClick={() => setPage((p) => Math.max(0, p - 1))}
                disabled={page === 0}
                aria-label="Previous page"
                style={{
                  padding: '6px 14px', borderRadius: 6,
                  background: page === 0 ? '#313244' : '#45475a',
                  border: 'none', color: '#cdd6f4', cursor: page === 0 ? 'not-allowed' : 'pointer',
                }}
              >
                ← Prev
              </button>
              <span style={{ padding: '6px 12px', color: '#9399b2', fontSize: 14 }}>
                {page + 1} / {totalPages}
              </span>
              <button
                onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                disabled={page === totalPages - 1}
                aria-label="Next page"
                style={{
                  padding: '6px 14px', borderRadius: 6,
                  background: page === totalPages - 1 ? '#313244' : '#45475a',
                  border: 'none', color: '#cdd6f4',
                  cursor: page === totalPages - 1 ? 'not-allowed' : 'pointer',
                }}
              >
                Next →
              </button>
            </nav>
          )}
        </>
      )}
    </div>
  );
}
