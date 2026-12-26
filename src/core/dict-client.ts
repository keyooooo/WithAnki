import { LIMITS } from '../shared/contracts';
import { type FetchLike, fetchWithTimeout } from './http-timeout';

export type { FetchLike };

const SINGLE_WORD_RE = /^[A-Za-z][A-Za-z-]{1,35}$/;

interface DictEntry {
  phonetic?: string;
  phonetics?: { text?: string }[];
}

export async function lookupSingleWordIpa(
  word: string,
  fetchImpl: FetchLike = fetch,
  timeoutMs: number = LIMITS.DICT_TIMEOUT_MS,
): Promise<string | null> {
  const clean = word.trim().toLowerCase();
  if (!SINGLE_WORD_RE.test(clean)) return null;

  const fetched = await fetchWithTimeout(
    fetchImpl,
    `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(clean)}`,
    undefined,
    timeoutMs,
  );
  if (!fetched.ok) return null;

  const { response: res, cleanup } = fetched;
  try {
    if (!res.ok) return null;
    const data = (await res.json()) as unknown;
    if (!Array.isArray(data)) return null;
    for (const entry of data as DictEntry[]) {
      if (entry.phonetic?.trim()) return entry.phonetic.trim();
      if (Array.isArray(entry.phonetics)) {
        const hit = entry.phonetics.find((p) => p.text?.trim());
        if (hit?.text) return hit.text.trim();
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    cleanup();
  }
}

export async function lookupIpaBatch(
  words: readonly string[],
  fetchImpl: FetchLike = fetch,
  timeoutMs: number = LIMITS.DICT_TIMEOUT_MS,
): Promise<Record<string, string>> {
  const singleWords = [
    ...new Set(words.map((w) => w.trim().toLowerCase()).filter((w) => SINGLE_WORD_RE.test(w))),
  ];
  const entries = await Promise.all(
    singleWords.map(async (w) => [w, await lookupSingleWordIpa(w, fetchImpl, timeoutMs)] as const),
  );
  const map: Record<string, string> = {};
  for (const [key, ipa] of entries) {
    if (ipa) map[key] = ipa;
  }
  return map;
}
