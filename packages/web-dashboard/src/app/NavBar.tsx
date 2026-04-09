'use client';

import { usePathname } from 'next/navigation';

const links = [
  { href: '/brain', label: 'Digital Brain' },
  { href: '/logs', label: 'Audit Logs' },
  { href: '/analytics', label: 'Analytics' },
] as const;

export function NavBar() {
  const pathname = usePathname();

  return (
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
      {links.map(({ href, label }) => (
        <a
          key={href}
          href={href}
          aria-current={pathname === href ? 'page' : undefined}
          style={{ color: '#89dceb', textDecoration: 'none' }}
        >
          {label}
        </a>
      ))}
    </nav>
  );
}
