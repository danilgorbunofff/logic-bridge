import { useEffect, useState } from 'react';
import type { AuditEvent } from '@logicbridge/shared';

const DECISION_COLOR: Record<string, string> = {
  ALLOWED: '#a6e3a1',
  BLOCKED: '#f38ba8',
  PENDING: '#f9e2af',
};

export function LogViewer(): React.JSX.Element {
  const [events, setEvents] = useState<AuditEvent[]>([]);

  useEffect(() => {
    // Initial load
    void window.electron.ipcRenderer
      .invoke('audit:getRecent', 100)
      .then((data) => setEvents(data as AuditEvent[]));

    // Live updates: main process emits this on each new log entry
    const handler = (event: AuditEvent) =>
      setEvents((prev) => [event, ...prev].slice(0, 500));

    window.electron.ipcRenderer.on('audit:new', handler as (...args: unknown[]) => void);
    return () => {
      window.electron.ipcRenderer.removeListener(
        'audit:new',
        handler as (...args: unknown[]) => void,
      );
    };
  }, []);

  return (
    <section
      aria-label="Audit log"
      style={{ fontFamily: 'monospace', fontSize: 12, overflowY: 'auto', maxHeight: '80vh' }}
    >
      <h2 style={{ padding: '12px 12px 8px', margin: 0, fontSize: 14, color: '#cdd6f4' }}>
        Audit Log
      </h2>
      {events.length === 0 && (
        <p style={{ color: '#6c7086', padding: 16 }}>No audit events yet.</p>
      )}
      {events.map((e) => (
        <div
          key={e.eventId}
          style={{
            padding: '8px 12px',
            borderBottom: '1px solid #313244',
            display: 'grid',
            gridTemplateColumns: '180px 80px 120px 120px 1fr',
            gap: 8,
            alignItems: 'center',
          }}
        >
          <span style={{ color: '#6c7086' }}>{e.timestamp}</span>
          <span style={{ color: DECISION_COLOR[e.decision] ?? '#cdd6f4', fontWeight: 700 }}>
            {e.decision}
          </span>
          <span style={{ color: '#cba6f7' }}>{e.action}</span>
          <span style={{ color: '#89dceb' }}>{e.agentId}</span>
          <span
            style={{
              color: '#bac2de', overflow: 'hidden',
              textOverflow: 'ellipsis', whiteSpace: 'nowrap',
            }}
            title={e.resource}
          >
            {e.resource}
          </span>
        </div>
      ))}
    </section>
  );
}
