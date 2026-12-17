import type { EnStudyLlmPayload, Result, ZhToEnLlmPayload } from '../shared/contracts';

export function stripJsonFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced?.[1]) return fenced[1].trim();
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function parseSpans(raw: unknown): { t: string; n: number }[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const out: { t: string; n: number }[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item.t !== 'string' || !item.t.trim()) return null;
    const n = typeof item.n === 'number' && Number.isInteger(item.n) && item.n >= 1 ? item.n : 1;
    out.push({ t: item.t, n });
  }
  return out;
}

export function validateEnStudyPayload(raw: unknown): Result<EnStudyLlmPayload> {
  if (!isRecord(raw) || typeof raw.tr !== 'string' || typeof raw.gr !== 'string') {
    return {
      ok: false,
      error: { code: 'LLM_SCHEMA_INVALID', message: 'LLM JSON 缺少 tr/gr 字段。', retryable: true },
    };
  }
  if (!Array.isArray(raw.items) || raw.items.length === 0) {
    return {
      ok: false,
      error: {
        code: 'LLM_SCHEMA_INVALID',
        message: 'LLM JSON 的 items 为空或格式错误。',
        retryable: true,
      },
    };
  }

  const items: EnStudyLlmPayload['items'] = [];
  for (const entry of raw.items.slice(0, 6)) {
    if (!isRecord(entry) || typeof entry.k !== 'string' || typeof entry.m !== 'string') {
      return {
        ok: false,
        error: { code: 'LLM_SCHEMA_INVALID', message: '词汇条目格式非法。', retryable: true },
      };
    }
    const sp = parseSpans(entry.sp);
    if (!sp) {
      return {
        ok: false,
        error: {
          code: 'LLM_SCHEMA_INVALID',
          message: `条目 ${entry.k} 缺少有效 sp。`,
          retryable: true,
        },
      };
    }
    items.push({
      k: entry.k.trim(),
      pos: typeof entry.pos === 'string' ? entry.pos.trim() : '',
      m: entry.m.trim(),
      sp,
      ex: typeof entry.ex === 'string' ? entry.ex.trim() : '',
    });
  }

  let clz: EnStudyLlmPayload['clz'] = null;
  if (raw.clz !== null && raw.clz !== undefined && isRecord(raw.clz)) {
    const sp = parseSpans(raw.clz.sp);
    if (sp && typeof raw.clz.r === 'string' && raw.clz.r.trim()) {
      clz = {
        sp: sp.slice(0, 2),
        h: typeof raw.clz.h === 'string' ? raw.clz.h.trim() : '',
        r: raw.clz.r.trim(),
      };
    }
  }

  return { ok: true, data: { tr: raw.tr.trim(), gr: raw.gr.trim(), items, clz } };
}

export function validateZhToEnPayload(raw: unknown): Result<ZhToEnLlmPayload> {
  if (
    !isRecord(raw) ||
    typeof raw.en !== 'string' ||
    !raw.en.trim() ||
    typeof raw.nu !== 'string'
  ) {
    return {
      ok: false,
      error: {
        code: 'LLM_SCHEMA_INVALID',
        message: '中译英 JSON 缺少 en/nu 字段。',
        retryable: true,
      },
    };
  }
  const regRaw = typeof raw.reg === 'string' ? raw.reg.toLowerCase() : 'neutral';
  const reg: ZhToEnLlmPayload['reg'] =
    regRaw === 'casual' || regRaw === 'formal' ? regRaw : 'neutral';

  const hl: ZhToEnLlmPayload['hl'] = [];
  if (Array.isArray(raw.hl)) {
    for (const h of raw.hl.slice(0, 4)) {
      if (isRecord(h) && typeof h.t === 'string' && h.t.trim() && typeof h.m === 'string') {
        const n = typeof h.n === 'number' && Number.isInteger(h.n) && h.n >= 1 ? h.n : 1;
        hl.push({ t: h.t.trim(), n, m: h.m.trim() });
      }
    }
  }

  return {
    ok: true,
    data: {
      en: raw.en.trim(),
      alt: typeof raw.alt === 'string' ? raw.alt.trim() : '',
      reg,
      nu: raw.nu.trim(),
      hl,
    },
  };
}
