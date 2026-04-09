'use client';

import { useState, useEffect, useCallback } from 'react';
import type { MemoryEntry } from '@logicbridge/shared';

// Hard-coded for v1 single-user mode — will move to auth session in v2
const USER_ID = process.env['NEXT_PUBLIC_USER_ID'] ?? 'default-user';

async function apiFetch<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(path, options);
  if (!res.ok) throw new Error(`API error ${res.status}`);
  return res.json() as Promise<T>;
}

export default function DigitalBrainPage() {
  const [entries, setEntries] = useState<MemoryEntry[]>([]);
  const [query, setQuery] = useState('');
  const [newContent, setNewContent] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const search = useCallback(async (q: string) => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<{ results: MemoryEntry[] }>(
        `/api/memory/search?query=${encodeURIComponent(q)}&userId=${encodeURIComponent(USER_ID)}&topK=20`,
      );
      setEntries(data.results);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  // Load all entries on mount by searching with an empty query
  useEffect(() => { void search(''); }, [search]);

  const addEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newContent.trim()) return;
    setLoading(true);
    try {
      await apiFetch('/api/memory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: newContent, userId: USER_ID }),
      });
      setNewContent('');
      await search(query);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  };

  const deleteEntry = async (entryId: string) => {
    try {
      await apiFetch(`/api/memory/${encodeURIComponent(entryId)}?userId=${encodeURIComponent(USER_ID)}`, { method: 'DELETE' });
      setEntries((prev) => prev.filter((e) => e.id !== entryId));
    } catch (err) {
      setError(String(err));
    }
  };

  return (
    <div style={{ maxWidth: 900 }}>
      <h1 style={{ marginBottom: 4 }}>Digital Brain</h1>
      <p style={{ color: '#9399b2', marginBottom: 24 }}>
        Your L3 global knowledge — persists across all sessions and projects.
      </p>

      {/* Search */}
      <form
        role="search"
        onSubmit={(e) => { e.preventDefault(); void search(query); }}
        style={{ display: 'flex', gap: 8, marginBottom: 24 }}
      >
        <label htmlFor="brain-search" style={{ display: 'none' }}>Search memory</label>
        <input
          id="brain-search"
          type="search"
          placeholder="Search your memory..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          style={{
            flex: 1, padding: '10px 14px', borderRadius: 8,
            background: '#313244', border: '1px solid #45475a',
            color: '#cdd6f4', fontSize: 14,
          }}
        />
        <button
          type="submit"
          style={{
            padding: '10px 20px', borderRadius: 8, border: 'none',
            background: '#cba6f7', color: '#1e1e2e', fontWeight: 600, cursor: 'pointer',
          }}
          aria-label="Search memory entries"
        >
          Search
        </button>
      </form>

      {/* Add entry */}
      <form onSubmit={(e) => { void addEntry(e); }} style={{ marginBottom: 32 }}>
        <label
          htmlFor="new-memory"
          style={{ display: 'block', marginBottom: 8, fontWeight: 600, fontSize: 14 }}
        >
          Add to Digital Brain
        </label>
        <div style={{ display: 'flex', gap: 8 }}>
          <textarea
            id="new-memory"
            value={newContent}
            onChange={(e) => setNewContent(e.target.value)}
            placeholder="Enter a fact, preference, or decision to remember permanently..."
            rows={3}
            style={{
              flex: 1, padding: '10px 14px', borderRadius: 8,
              background: '#313244', border: '1px solid #45475a',
              color: '#cdd6f4', fontSize: 14, resize: 'vertical',
            }}
          />
          <button
            type="submit"
            disabled={loading || !newContent.trim()}
            style={{
              padding: '10px 20px', borderRadius: 8, border: 'none',
              background: '#a6e3a1', color: '#1e1e2e', fontWeight: 600,
              cursor: loading ? 'not-allowed' : 'pointer', alignSelf: 'flex-start',
            }}
            aria-label="Save this entry to your Digital Brain"
          >
            Save
          </button>
        </div>
      </form>

      {error && (
        <p role="alert" style={{ color: '#f38ba8', marginBottom: 16 }}>
          Error: {error}
        </p>
      )}

      {/* Entry list */}
      <section aria-label="Memory entries" aria-live="polite">
        {loading && <p style={{ color: '#9399b2' }}>Loading...</p>}
        {!loading && entries.length === 0 && (
          <p style={{ color: '#6c7086' }}>No entries found. Add your first memory above.</p>
        )}
        <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 12 }}>
          {entries.map((entry) => (
            <li
              key={entry.id}
              style={{
                background: '#313244', borderRadius: 10, padding: 16,
                display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12,
              }}
            >
              <div style={{ flex: 1 }}>
                <p style={{ margin: 0, marginBottom: 8, lineHeight: 1.5 }}>{entry.content}</p>
                <div style={{ display: 'flex', gap: 12, fontSize: 12, color: '#9399b2' }}>
                  <span>Score: {entry.score !== undefined ? `${(entry.score * 100).toFixed(0)}%` : '—'}</span>
                  <span>{new Date(entry.createdAt).toLocaleDateString()}</span>
                  {entry.tags.length > 0 && (
                    <span>Tags: {entry.tags.join(', ')}</span>
                  )}
                </div>
              </div>
              <button
                onClick={() => { void deleteEntry(entry.id); }}
                style={{
                  padding: '6px 12px', borderRadius: 6, border: '1px solid #f38ba8',
                  background: 'transparent', color: '#f38ba8', cursor: 'pointer', fontSize: 13,
                  flexShrink: 0,
                }}
                aria-label={`Delete memory entry: ${entry.content.slice(0, 40)}`}
              >
                Delete
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
