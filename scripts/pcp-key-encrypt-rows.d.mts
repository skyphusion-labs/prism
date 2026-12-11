// Types for scripts/pcp-key-encrypt-rows.mjs, so the node test suite typechecks against it.
export interface Entry {
  kid: string;
  key: CryptoKey;
}
export interface SealRowResult {
  next: string | null;
  sealed: number;
  rewrapped: number;
  unreadable: number;
}
export interface RunOptions {
  d1: string;
  rewrap: boolean;
  dryRun: boolean;
  limit: number;
}
export interface Api {
  query(db: string, sql: string, params?: unknown[]): Promise<{ results: Record<string, unknown>[]; meta?: { changes?: number } }>;
}
export function strictB64(s: unknown): Buffer | null;
export function importKey(raw: string | undefined): Promise<Entry | null>;
export function seal(entry: Entry, userId: string, field: string, plaintext: string): Promise<string>;
export function sealRow(
  prefsJson: string,
  userId: string,
  current: Entry,
  previous: Entry | null,
  opts?: { rewrap?: boolean },
): Promise<SealRowResult>;
export function parseArgs(argv: string[]): RunOptions;
export function client(opts: { token: string; accountId: string; fetchImpl?: typeof fetch }): Api;
export function run(
  api: Api,
  opts: RunOptions,
  keys: { current?: string; previous?: string },
): Promise<{ code: number; counts: Record<string, number>; refusal: string | null; kid: string | null; previous_kid: string | null }>;
