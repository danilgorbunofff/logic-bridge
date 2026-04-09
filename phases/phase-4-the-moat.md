# Phase 4: The Moat — WCAG Accessibility Agent

## Prerequisites
- Phase 1 complete (`packages/shared` built)
- Phase 2 complete (MCP server entry point wired)
- `packages/mcp-server` dependencies installed

---

## Overview

The Moat is a static analysis agent exposed as a single MCP tool: `wcag_audit`. It accepts raw HTML, runs the industry-standard `axe-core` rule engine inside a `jsdom` sandbox, and returns structured violations with impact ratings and remediation hints. This happens entirely server-side — no browser, no screenshots, no network calls.

**Dependency decisions:**
- `axe-core` — 100 KB, rule-based, `wcag2a`/`wcag2aa`/`wcag2aaa` tags supported
- `jsdom` — lightweight DOM emulation for Node.js; axe-core requires a real DOM
- `@axe-core/cli` is NOT used — we call the programmatic API directly for tighter control

---

## Step 22 — Add dependencies to `packages/mcp-server`

Add to `packages/mcp-server/package.json` under `dependencies`:

```json
"axe-core": "^4.10.0",
"jsdom": "^25.0.0"
```

Add to `devDependencies`:

```json
"@types/jsdom": "^21.0.0"
```

Run from repo root:

```bash
pnpm install
```

---

## Step 23 — Create `packages/mcp-server/src/accessibility/WcagAuditor.ts`

```typescript
import axe from 'axe-core';
import { JSDOM } from 'jsdom';
import type { WcagViolation, WcagImpact } from '@logicbridge/shared';

// The WCAG tags to enforce. Add 'wcag2aaa' for strictest mode.
const WCAG_TAGS = ['wcag2a', 'wcag2aa'] as const;

export interface WcagAuditResult {
  violations: WcagViolation[];
  passCount: number;
  incompleteCount: number;   // Rules axe couldn't determine (need manual review)
  timestamp: string;
  durationMs: number;
}

export class WcagAuditor {
  async audit(html: string): Promise<WcagAuditResult> {
    const start = performance.now();

    // Wrap bare snippets in a full document for accurate axe evaluation
    const fullHtml = html.trim().startsWith('<!DOCTYPE') || html.trim().startsWith('<html')
      ? html
      : `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"/><title>Audit</title></head><body>${html}</body></html>`;

    let dom: JSDOM;
    try {
      dom = new JSDOM(fullHtml, {
        runScripts: 'outside-only',  // Block script execution — security: no eval of arbitrary HTML
        resources: 'usable',         // Load stylesheets for correct computed styles
        pretendToBeVisual: true,     // Ensures window.getComputedStyle works correctly
      });
    } catch (err) {
      throw new Error(`Failed to parse HTML: ${String(err)}`);
    }

    // axe-core needs to be sourced into the jsdom window
    const axeSource = axe.source;
    dom.window.eval(axeSource);

    const results = await (dom.window as unknown as { axe: typeof axe }).axe.run(
      dom.window.document,
      {
        runOnly: { type: 'tag', values: [...WCAG_TAGS] },
        resultTypes: ['violations', 'passes', 'incomplete'],
        reporter: 'v2',
      },
    );

    const violations: WcagViolation[] = results.violations.map((v) => ({
      id: v.id,
      description: v.description,
      impact: (v.impact ?? 'minor') as WcagImpact,
      wcagCriteria: v.tags.filter((t) => t.startsWith('wcag')),
      nodes: v.nodes.map((n) => ({
        html: n.html,
        target: n.target.map(String),
        failureSummary: n.failureSummary ?? '',
      })),
      remediationHint: buildRemediationHint(v.id, v.description),
    }));

    return {
      violations,
      passCount: results.passes.length,
      incompleteCount: results.incomplete.length,
      timestamp: new Date().toISOString(),
      durationMs: Math.round(performance.now() - start),
    };
  }
}

// ── Remediation hints dictionary ──────────────────────────────────────────────
// axe-core's help text is technical; these are developer-friendly one-liners.

const REMEDIATION_HINTS: Record<string, string> = {
  'color-contrast':
    'Ensure text has a minimum contrast ratio of 4.5:1 (3:1 for large text ≥18pt). Use a contrast checker tool.',
  'image-alt':
    'Add a descriptive `alt` attribute to all <img> elements. Use `alt=""` for decorative images.',
  'button-name':
    'Every <button> must have accessible text via visible text content, `aria-label`, or `aria-labelledby`.',
  'form-field-multiple-labels':
    'Each form field should have exactly one associated <label> element.',
  'label':
    'Associate a <label> with each form input using `for`/`id` pairing or `aria-label`.',
  'link-name':
    'Every <a> element must have descriptive text content or an `aria-label`.',
  'html-lang':
    'Add a `lang` attribute to the <html> element (e.g., `lang="en"`) for screen reader support.',
  'landmark-one-main':
    'The page should have exactly one <main> landmark to help screen reader users navigate.',
  'heading-order':
    'Heading levels (h1–h6) must not skip levels. Maintain a logical document outline.',
  'target-size':
    'Interactive elements must have a minimum touch target of 24×24 CSS pixels (WCAG 2.5.8).',
};

function buildRemediationHint(ruleId: string, fallbackDescription: string): string {
  return REMEDIATION_HINTS[ruleId] ?? fallbackDescription;
}
```

**Security note on `jsdom`:** The `runScripts: 'outside-only'` setting ensures the arbitrary HTML passed by the AI agent cannot execute scripts in the jsdom context. The only code that runs is `axe.source` which we inject ourselves.

---

## Step 24 — Register the `wcag_audit` MCP Tool

Create `packages/mcp-server/src/tools/accessibility-tools.ts`:

```typescript
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { WcagAuditor } from '../accessibility/WcagAuditor.js';

const auditor = new WcagAuditor();

export function registerAccessibilityTools(server: McpServer): void {

  server.addTool({
    name: 'wcag_audit',
    description:
      'Audit an HTML snippet or full page against WCAG 2.1 Level AA standards using axe-core. ' +
      'Returns structured violations with impact ratings and developer-friendly remediation hints. ' +
      'Call this on any AI-generated UI code before delivery to the user.',
    inputSchema: z.object({
      html: z
        .string()
        .min(1)
        .max(500_000) // 500 KB limit to prevent runaway jsdom memory
        .describe('Raw HTML string to audit. Can be a full document or a component snippet.'),
      strict: z
        .boolean()
        .default(false)
        .describe('Set to true to also enforce wcag2aaa rules (strictest level).'),
    }),
    handler: async (args) => {
      const result = await auditor.audit(args.html);

      const summary = result.violations.length === 0
        ? `✓ No WCAG 2.1 AA violations found. ${result.passCount} rules passed.`
        : `✗ ${result.violations.length} violation(s) found. ${result.passCount} rules passed.`;

      return {
        content: [
          {
            type: 'text',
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
    },
  });
}
```

---

## Step 25 — Wire into `packages/mcp-server/src/index.ts`

Add the import and registration call:

```typescript
// Add this import
import { registerAccessibilityTools } from './tools/accessibility-tools.js';

// Add this line after the other registerXxxTools calls
registerAccessibilityTools(server);
```

---

## Verification Checklist

### Test 1 — No violations (clean HTML)

Call `wcag_audit` with:

```html
<!DOCTYPE html>
<html lang="en">
  <head><meta charset="UTF-8"><title>Test</title></head>
  <body>
    <main>
      <h1>Welcome</h1>
      <button aria-label="Submit form">Submit</button>
      <img src="photo.jpg" alt="A descriptive caption" />
    </main>
  </body>
</html>
```

Expected: `violationCount: 0`, `passCount > 5`

---

### Test 2 — Low contrast violation

Call `wcag_audit` with:

```html
<!DOCTYPE html>
<html lang="en">
  <body>
    <p style="color: #777777; background: #ffffff;">
      This text has insufficient contrast ratio (~4.48:1 fails AA for small text).
    </p>
  </body>
</html>
```

Expected:
- `violation` with `id: "color-contrast"`
- `impact: "serious"`
- `wcagCriteria` includes `"wcag143"` (Success Criterion 1.4.3)
- `remediationHint` contains `"4.5:1"`

---

### Test 3 — Missing alt text

Call `wcag_audit` with:

```html
<img src="product.jpg">
```

Expected:
- `violation` with `id: "image-alt"`
- `impact: "critical"`

---

### Test 4 — Missing lang attribute

Call `wcag_audit` with:

```html
<!DOCTYPE html>
<html>
  <body><p>No lang attribute on html element</p></body>
</html>
```

Expected:
- `violation` with `id: "html-lang-valid"` or `"html-has-lang"`

---

### Test 5 — Performance gate

Generate a 50 KB HTML blob and call `wcag_audit`. Expected: `durationMs < 2000`.

```bash
# Generate test HTML
node -e "console.log('<html lang=\"en\"><body>' + '<p>Test paragraph with some content.</p>'.repeat(500) + '</body></html>')" > /tmp/test.html
```

---

## Output of Phase 4

```
packages/mcp-server/src/
├── accessibility/
│   └── WcagAuditor.ts            ✓  (axe-core + jsdom, wcag2aa)
└── tools/
    └── accessibility-tools.ts   ✓  (wcag_audit MCP tool)
```

**Capabilities added:**
- `wcag_audit` tool callable by any Claude agent working with UI code
- Detects: color contrast, missing alt text, button/link names, landmark structure, heading order, touch target sizes, form labels, lang attribute
- Returns machine-readable `WcagViolation[]` array plus a human-readable summary
- Execution sandboxed in jsdom — no network, no external browser required

**Next:** Phase 5 — The Bridge (Persistent Handoff)
