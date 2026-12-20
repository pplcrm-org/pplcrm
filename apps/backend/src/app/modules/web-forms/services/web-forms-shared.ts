import { normForm } from '../../../../../../../libs/common/src';

export function safeJson<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export function normalizeForm(record: unknown) {
  if (!record || typeof record !== 'object') return record;
  const row = record as Record<string, unknown>;
  const toArray = (value: unknown): string[] => {
    if (Array.isArray(value)) return value as string[];
    if (typeof value === 'string') return safeJson<string[]>(value, []);
    return [];
  };
  const rawFields = Array.isArray(row['fields'])
    ? row['fields']
    : typeof row['fields'] === 'string'
      ? safeJson<unknown[]>(row['fields'] as string, [])
      : [];
  return {
    ...row,
    id: row['id'] != null ? String(row['id']) : row['id'],
    tenant_id: row['tenant_id'] != null ? String(row['tenant_id']) : row['tenant_id'],
    target_tags: toArray(row['target_tags']),
    target_lists: toArray(row['target_lists']),
    fields: normForm(rawFields),
    submission_count: row['submission_count'] != null ? Number(row['submission_count']) : 0,
  };
}
