/**
 * Live-tier harness per the doc-tools design: session-scoped auth
 * (skip the suite when unauthenticated), per-test scratch docs with
 * best-effort cleanup, quota-aware client that paces its writes.
 * Never share docs between tests; quota is the shared resource. One
 * scoped exception: `sharedDoc`, for matrix suites (DECISIONS §88).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll } from 'vitest';
import { getAccessToken } from '../../src/auth.ts';
import { HttpDocsClient, type GDocRequest } from '../../src/gdoc.ts';
import { withQuotaRetry } from '../../src/util.ts';

/**
 * Writes (batchUpdate and create) are paced under the Docs quota of 60
 * per minute per user, which binds this tier (DECISIONS §88). Hitting
 * it costs 90s, since `withQuotaRetry`'s first retry at 30s still finds
 * the trailing minute full, so staying just under is far cheaper.
 * Timestamps live in a file because vitest isolates each test file
 * and a fresh file would otherwise start with a full allowance.
 */
const WRITES_PER_MINUTE = 54;
const WRITE_LOG = join(tmpdir(), 'gdocs-sync-live-writes.json');

async function paceWrite(): Promise<void> {
  for (;;) {
    const now = Date.now();
    let recent: number[] = [];
    try {
      recent = JSON.parse(readFileSync(WRITE_LOG, 'utf8')) as number[];
    } catch {
      // first write of the run, or an unreadable log: start empty
    }
    recent = recent.filter((t) => t > now - 60_000);
    if (recent.length < WRITES_PER_MINUTE) {
      writeFileSync(WRITE_LOG, JSON.stringify([...recent, now]));
      return;
    }
    await new Promise((r) => setTimeout(r, recent[0]! + 60_000 - now + 50));
  }
}

class PacedDocsClient extends HttpDocsClient {
  override async createDocument(title: string): Promise<{ documentId: string }> {
    await paceWrite();
    return super.createDocument(title);
  }

  override async batchUpdate(docId: string, requests: GDocRequest[], requiredRevisionId?: string): Promise<void> {
    await paceWrite();
    return super.batchUpdate(docId, requests, requiredRevisionId);
  }
}

export const token = await getAccessToken();
export const client = token ? new PacedDocsClient(async () => token) : null;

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
 * One scratch doc for a matrix of independent cases (DECISIONS §88).
 * Only for suites whose cases are the same create → edit → push →
 * re-push shape on separate sections of a doc; anything about
 * whole-doc state keeps its own doc.
 *
 * `run` does the create and the one shared push, once, however many
 * tests ask. `setup()` belongs in a test of its own ahead of the
 * cases: when the run throws, that test is the one failure, and it
 * names every case it left unevaluated. `result(ctx)` skips the
 * calling case instead of repeating the same error N times. Either
 * one starts the run, so a `-t` filter that selects one case works.
 */
export function sharedDoc<T>(labels: readonly string[], run: () => Promise<T>) {
  let pending: Promise<T> | undefined;
  const get = () => (pending ??= run());
  return {
    async setup(): Promise<T> {
      try {
        return await get();
      } catch (err) {
        throw new Error(
          `shared doc setup failed, so these cases were not evaluated: ${labels.join('; ')}`,
          { cause: err },
        );
      }
    },
    async result(ctx: { skip: () => void }): Promise<T> {
      try {
        return await get();
      } catch {
        ctx.skip();
        throw new Error('unreachable: skip() throws');
      }
    },
  };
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
