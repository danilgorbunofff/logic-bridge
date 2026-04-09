// ─── Memory Tiers ────────────────────────────────────────────────────────────

export type MemoryTier = 'L1' | 'L2' | 'L3';

// ─── Memory Entry ────────────────────────────────────────────────────────────

export interface MemoryEntry {
  id: string;                   // UUID v4
  content: string;              // Raw text stored and embedded
  tier: MemoryTier;
  sessionId?: string;           // L1 scope
  projectId?: string;           // L2 scope
  userId: string;               // All tiers — privacy silo key
  tags: string[];
  createdAt: string;            // ISO 8601
  updatedAt: string;
  score?: number;               // Populated on recall (cosine similarity 0–1)
}

// ─── Recall Context ──────────────────────────────────────────────────────────

export interface RecallContext {
  sessionId?: string;
  projectId?: string;
  userId: string;
  topK?: number;                // Default: 5
  minScore?: number;            // Default: 0.7 — filters low-relevance results
  tiers?: MemoryTier[];         // Defaults to ['L1', 'L2', 'L3']
}

// ─── Permission Token ─────────────────────────────────────────────────────────

export type PermissionAction =
  | 'file.read'
  | 'file.write'
  | 'file.delete'
  | 'network.egress'
  | 'process.spawn'
  | 'clipboard.read'
  | 'clipboard.write';

export interface PermissionToken {
  tokenId: string;              // UUID v4
  issuedAt: number;             // Unix timestamp (ms)
  expiresAt: number;            // Unix timestamp (ms), max TTL = 60s
  action: PermissionAction;
  resource: string;             // File path, URL, or process name
  agentId: string;              // Identifies the MCP tool that requested it
  userId: string;
  signature: string;            // Base64url Ed25519 signature over the payload
}

// ─── Audit Event ─────────────────────────────────────────────────────────────

export type AuditDecision = 'ALLOWED' | 'BLOCKED' | 'PENDING';

export interface AuditEvent {
  eventId: string;              // UUID v4
  timestamp: string;            // ISO 8601
  agentId: string;
  userId: string;
  action: PermissionAction;
  resource: string;
  decision: AuditDecision;
  tokenId?: string;             // Present when ALLOWED
  durationMs?: number;          // How long the action took
  error?: string;               // Present when BLOCKED due to error
}

// ─── Handoff State ───────────────────────────────────────────────────────────

export interface HandoffState {
  version: string;              // Semver of the serialization format
  sessionId: string;
  userId: string;
  createdAt: string;
  l1Snapshot: MemoryEntry[];    // Full dump of L1 cache at time of handoff
  pendingTasks: PendingTask[];
}

export interface PendingTask {
  taskId: string;
  toolName: string;
  args: Record<string, unknown>;
  status: 'pending' | 'in-progress';
  createdAt: string;
}

// ─── WCAG ────────────────────────────────────────────────────────────────────

export type WcagImpact = 'minor' | 'moderate' | 'serious' | 'critical';

export interface WcagAuditResult {
  violations: WcagViolation[];
  passCount: number;
  incompleteCount: number;      // Rules axe couldn't determine (need manual review)
  timestamp: string;            // ISO 8601
  durationMs: number;
}

export interface WcagViolation {
  id: string;                   // axe-core rule ID e.g. "color-contrast"
  description: string;
  impact: WcagImpact;
  wcagCriteria: string[];       // e.g. ["WCAG2AA.Principle1.Guideline1_4.1_4_3"]
  nodes: WcagNode[];
  remediationHint: string;
}

export interface WcagNode {
  html: string;                 // The failing element's HTML
  target: string[];             // CSS selectors
  failureSummary: string;
}
