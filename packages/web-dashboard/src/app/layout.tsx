import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: 'LogicBridge Dashboard',
  description: 'Manage your AI agent memory, audit logs, and analytics',
};

export default function RootLayout({ children }: { readonly children: ReactNode }) {
  return (
    <html lang="en">
      <body style={{ margin: 0, fontFamily: 'system-ui, sans-serif', background: '#1e1e2e', color: '#cdd6f4' }}>
        <nav
          role="navigation"
          aria-label="Main navigation"
          style={{
            display: 'flex', alignItems: 'center', gap: 32,
            padding: '12px 24px',
            background: '#181825',
            borderBottom: '1px solid #313244',
          }}
        >
          <span style={{ fontWeight: 700, fontSize: 18, color: '#cba6f7' }}>
            LogicBridge
          </span>
          <a href="/brain"  style={{ color: '#89dceb', textDecoration: 'none' }}>Digital Brain</a>
          <a href="/logs"   style={{ color: '#89dceb', textDecoration: 'none' }}>Audit Logs</a>
          <a href="/analytics" style={{ color: '#89dceb', textDecoration: 'none' }}>Analytics</a>
        </nav>
        <main role="main" style={{ padding: 24 }}>
          {children}
        </main>
      </body>
    </html>
  );
}
