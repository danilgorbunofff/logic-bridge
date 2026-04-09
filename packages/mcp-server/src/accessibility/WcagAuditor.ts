import axe from 'axe-core';
import { JSDOM } from 'jsdom';
import type { WcagViolation, WcagImpact, WcagAuditResult } from '@logicbridge/shared';

const WCAG_BASE_TAGS = ['wcag2a', 'wcag2aa'] as const;

export class WcagAuditor {
  async audit(html: string, strict = false): Promise<WcagAuditResult> {
    const start = performance.now();

    // Wrap bare snippets in a full document for accurate axe evaluation
    const trimmed = html.trim();
    const fullHtml =
      trimmed.startsWith('<!DOCTYPE') || trimmed.startsWith('<html')
        ? html
        : `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"/><title>Audit</title></head><body>${html}</body></html>`;

    let dom: JSDOM;
    try {
      dom = new JSDOM(fullHtml, {
        runScripts: 'outside-only', // Block script execution — security: no eval of arbitrary HTML
        resources: 'usable',        // Load stylesheets for correct computed styles
        pretendToBeVisual: true,    // Ensures window.getComputedStyle works correctly
      });
    } catch (err) {
      throw new Error(`Failed to parse HTML: ${String(err)}`);
    }

    // Stub HTMLCanvasElement.getContext so axe-core's icon ligature detection
    // doesn't throw in jsdom (jsdom lacks canvas support without native bindings).
    dom.window.eval(`
      HTMLCanvasElement.prototype.getContext = function () { return null; };
    `);

    // axe-core needs to be sourced into the jsdom window
    const axeSource = axe.source;
    dom.window.eval(axeSource);

    const tags: string[] = [...WCAG_BASE_TAGS];
    if (strict) {
      tags.push('wcag2aaa');
    }

    const results = await (dom.window as unknown as { axe: typeof axe }).axe.run(
      dom.window.document,
      {
        runOnly: { type: 'tag', values: tags },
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

    dom.window.close();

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
  'html-has-lang':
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
