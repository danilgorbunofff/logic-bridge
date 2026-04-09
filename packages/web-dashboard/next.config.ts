import type { NextConfig } from 'next';

const config: NextConfig = {
  reactStrictMode: true,
  // The REST API lives on :3003 (mcp-server HTTP mode) — proxy avoids CORS in dev
  async rewrites() {
    return [
      {
        source: '/api/:path*',
        destination: `${process.env['MCP_SERVER_URL'] ?? 'http://localhost:3003'}/api/:path*`,
      },
    ];
  },
};

export default config;
