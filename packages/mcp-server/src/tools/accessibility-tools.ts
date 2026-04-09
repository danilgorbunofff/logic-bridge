import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { WcagAuditor } from '../accessibility/WcagAuditor.js';

const auditor = new WcagAuditor();

export function registerAccessibilityTools(server: McpServer): void {

  server.tool(
    'wcag_audit',
    'Audit an HTML snippet or full page against WCAG 2.1 Level AA standards using axe-core. ' +
    'Returns structured violations with impact ratings and developer-friendly remediation hints. ' +
    'Call this on any AI-generated UI code before delivery to the user.',
    {
      html: z
        .string()
        .min(1)
        .max(500_000)
        .describe('Raw HTML string to audit. Can be a full document or a component snippet.'),
      strict: z
        .boolean()
        .default(false)
        .describe('Set to true to also enforce wcag2aaa rules (strictest level).'),
    },
    async (args) => {
      try {
        const result = await auditor.audit(args.html, args.strict);

        const summary = result.violations.length === 0
          ? `✓ No WCAG 2.1 AA violations found. ${result.passCount} rules passed.`
          : `✗ ${result.violations.length} violation(s) found. ${result.passCount} rules passed.`;

        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify(
                {
                  summary,
                  violationCount: result.violations.length,
                  passCount: result.passCount,
                  incompleteCount: result.incompleteCount,
                  durationMs: result.durationMs,
                  timestamp: result.timestamp,
                  violations: result.violations,
                },
                null,
                2,
              ),
            },
          ],
        };
      } catch (err: unknown) {
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({ error: String(err) }) }],
          isError: true,
        };
      }
    },
  );
}
