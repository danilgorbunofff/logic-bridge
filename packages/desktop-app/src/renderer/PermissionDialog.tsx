import { useEffect, useState } from 'react';
import type { PermissionAction } from '@logicbridge/shared';

interface PendingRequest {
  requestId: string;
  agentId: string;
  action: PermissionAction;
  resource: string;
}

const ACTION_LABELS: Record<PermissionAction, string> = {
  'file.read':       'Read file',
  'file.write':      'Write to file',
  'file.delete':     'Delete file',
  'network.egress':  'Make outbound network request',
  'process.spawn':   'Spawn a process',
  'clipboard.read':  'Read clipboard',
  'clipboard.write': 'Write to clipboard',
};

export function PermissionDialog(): React.JSX.Element | null {
  const [request, setRequest] = useState<PendingRequest | null>(null);

  useEffect(() => {
    const handler = (req: PendingRequest) => setRequest(req);
    window.electron.ipcRenderer.on('permission:request', handler as (...args: unknown[]) => void);
    return () => {
      window.electron.ipcRenderer.removeListener(
        'permission:request',
        handler as (...args: unknown[]) => void,
      );
    };
  }, []);

  if (!request) return null;

  const handleAllow = (): void => {
    window.electron.ipcRenderer.send('permission:response', {
      requestId: request.requestId,
      allowed: true,
    });
    setRequest(null);
  };

  const handleDeny = (): void => {
    window.electron.ipcRenderer.send('permission:response', {
      requestId: request.requestId,
      allowed: false,
    });
    setRequest(null);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="perm-title"
      style={{
        position: 'fixed', inset: 0,
        background: 'rgba(0,0,0,0.6)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        zIndex: 9999,
      }}
    >
      <div
        style={{
          background: '#1e1e2e', color: '#cdd6f4',
          borderRadius: 12, padding: 24, maxWidth: 420, width: '90%',
          border: '1px solid #45475a',
        }}
      >
        <h2 id="perm-title" style={{ marginBottom: 8, fontSize: 16, fontWeight: 600 }}>
          Agent Permission Request
        </h2>
        <p style={{ fontSize: 13, color: '#bac2de', marginBottom: 16 }}>
          <strong>{request.agentId}</strong> wants to:
        </p>
        <div
          style={{
            background: '#181825', borderRadius: 8, padding: 12, marginBottom: 16,
            fontFamily: 'monospace', fontSize: 13,
          }}
        >
          <div style={{ marginBottom: 4 }}>
            <span style={{ color: '#cba6f7' }}>Action:</span>{' '}
            {ACTION_LABELS[request.action]}
          </div>
          <div>
            <span style={{ color: '#cba6f7' }}>Resource:</span>{' '}
            <span style={{ wordBreak: 'break-all' }}>{request.resource}</span>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
          <button
            onClick={handleDeny}
            type="button"
            style={{
              padding: '8px 20px', borderRadius: 8, border: '1px solid #f38ba8',
              background: 'transparent', color: '#f38ba8', cursor: 'pointer', fontSize: 14,
            }}
            aria-label="Deny this permission request"
          >
            Deny
          </button>
          <button
            onClick={handleAllow}
            type="button"
            style={{
              padding: '8px 20px', borderRadius: 8, border: 'none',
              background: '#a6e3a1', color: '#1e1e2e', cursor: 'pointer',
              fontWeight: 600, fontSize: 14,
            }}
            aria-label="Allow this permission request"
          >
            Allow
          </button>
        </div>
      </div>
    </div>
  );
}
