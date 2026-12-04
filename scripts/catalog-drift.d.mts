// Types for scripts/catalog-drift.mjs, so the node test suite typechecks against it.
export const ISSUE_TITLE: string;
export const MARKER: string;
export function extractEntryIds(text: string): string[];
export function extractLiteralIds(text: string, vendors: Iterable<string>): string[];
export function collectIds(o: { prismDir: string; cpDir: string }): Map<string, string[]>;
export function namesFromPage(page: unknown): string[];
export function fetchWorkersAiNames(o: {
  accountId?: string;
  token?: string;
  fetchImpl?: typeof fetch;
  fixture?: unknown[];
}): Promise<Set<string>>;
export function checkPage(id: string, fetchImpl?: typeof fetch): Promise<"present" | "missing" | "unknown">;
export function evaluate(o: {
  ids: Map<string, string[]>;
  cfNames: Set<string>;
  pageVerdicts: Map<string, string>;
}): {
  drifted: { id: string; sources: string[]; why: string }[];
  unchecked: { id: string; sources: string[]; why: string }[];
};
export function renderBody(o: {
  drifted: { id: string; sources: string[]; why: string }[];
  unchecked: { id: string; sources: string[]; why: string }[];
  total: number;
  checkedAt: string;
}): string;
