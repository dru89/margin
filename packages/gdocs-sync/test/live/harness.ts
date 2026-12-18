/**
 * Live-tier harness per the doc-tools design: session-scoped auth
 * (skip the suite when unauthenticated), per-test scratch docs with
 * best-effort cleanup, quota-aware client. Never share docs between
 * tests; quota is the shared resource.
 */
import { afterAll } from 'vitest';
import { getAccessToken } from '../../src/auth.ts';
import { HttpDocsClient } from '../../src/gdoc.ts';
import { withQuotaRetry } from '../../src/util.ts';

export const token = await getAccessToken();
export const client = token ? new HttpDocsClient(async () => token) : null;

const scratchDocs: string[] = [];

export function trackDoc(docId: string): void {
  scratchDocs.push(docId);
}

export async function drive<T>(path: string, init?: RequestInit): Promise<T> {
  if (!token) throw new Error('no token');
  return withQuotaRetry(async () => {
    const res = await fetch(`https://www.googleapis.com/drive/v3/files/${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        ...init?.headers,
      },
    });
    if (!res.ok) {
      const err = new Error(`${init?.method ?? 'GET'} drive/${path} → ${res.status}`);
      (err as unknown as { status: number }).status = res.status;
      throw err;
    }
    return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
  });
}

/**
 * Why a durable fixture can't be read by the signed-in account, or null
 * when it can (or when there is no token — the suites skip on that
 * already). Only "no access" skips: Drive answers 404 for a file the
 * account can't see at all and 403 for one it can see but not read.
 * Any other failure is thrown so it fails the run instead of hiding.
 *
 * Fixtures belong to the account that decorated them by hand, so a
 * token for a different account (full `drive` scope or not) gets 404
 * here and 403 from the Docs API. DECISIONS §83.
 */
export async function fixtureSkipReason(docId: string): Promise<string | null> {
  if (!token) return null;
  try {
    await drive(`${docId}?fields=id&supportsAllDrives=true`);
    return null;
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (status !== 404 && status !== 403) throw err;
    const reason =
      `durable fixture ${docId} is not readable by the signed-in account (Drive ${status}). ` +
      'Fixtures are owned by the account that made them in the Docs UI: share the doc with ' +
      'this account as Commenter, or run `npm run gdocs -- auth` signed in as the owner. ' +
      'Never recreate the fixture. Skipping its tests.';
    console.warn(reason);
    return reason;
  }
}

afterAll(async () => {
  for (const id of scratchDocs) {
    try {
      await drive(id, { method: 'DELETE' });
    } catch {
      console.warn(`cleanup: could not delete scratch doc ${id}`);
    }
  }
});
