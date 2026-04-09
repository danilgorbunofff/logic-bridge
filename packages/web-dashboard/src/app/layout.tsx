import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { NavBar } from './NavBar';
import './globals.css';

export const metadata: Metadata = {
  title: 'LogicBridge Dashboard',
  description: 'Manage your AI agent memory, audit logs, and analytics',
};

export default function RootLayout({ children }: { readonly children: ReactNode }) {
  return (
    <html lang="en">
      <body style={{ margin: 0, fontFamily: 'system-ui, sans-serif', background: '#1e1e2e', color: '#cdd6f4' }}>
        <NavBar />
        <main role="main" style={{ padding: 24 }}>
          {children}
        </main>
      </body>
    </html>
  );
}
