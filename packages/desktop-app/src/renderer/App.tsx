import { PermissionDialog } from './PermissionDialog.js';
import { LogViewer } from './LogViewer.js';

export function App(): React.JSX.Element {
  return (
    <div
      style={{
        background: '#1e1e2e',
        color: '#cdd6f4',
        minHeight: '100vh',
        fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      }}
    >
      <header
        style={{
          padding: '12px 16px',
          borderBottom: '1px solid #313244',
          display: 'flex',
          alignItems: 'center',
          gap: 8,
        }}
      >
        <h1 style={{ fontSize: 16, fontWeight: 600, margin: 0 }}>LogicBridge</h1>
        <span style={{ fontSize: 12, color: '#6c7086' }}>Zero-Trust Desktop Agent</span>
      </header>
      <main style={{ padding: 16 }}>
        <LogViewer />
      </main>
      <PermissionDialog />
    </div>
  );
}
