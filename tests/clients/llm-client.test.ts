import { describe, expect, it, vi } from 'vitest';
import { analyzeSentence, askFollowup } from '../../src/core/llm-client';
import { DEFAULT_SETTINGS, type WithAnkiSettings } from '../../src/shared/contracts';

function makeSettings(overrides: Partial<WithAnkiSettings> = {}): WithAnkiSettings {
  return { ...DEFAULT_SETTINGS, apiKey: 'sk-test-123456', ...overrides };
}

describe('LLM multi-provider client, repair cap, Ollama 403, and follow-up limits', () => {
  it('sends Anthropic browser-access header and parses usage + JSON cleanly', async () => {
    let capturedHeaders: Record<string, string> = {};
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      capturedHeaders = init?.headers as Record<string, string>;
      return new Response(
        JSON.stringify({
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                tr: '我们常常把健康视为理所当然。',
                gr: '主谓宾+介词短语作补语。',
                items: [
                  {
                    k: 'take ... for granted',
                    pos: 'phr.',
                    m: '把……视为理所当然',
                    sp: [
                      { t: 'take', n: 1 },
                      { t: 'for granted', n: 1 },
                    ],
                    ex: '',
                  },
                ],
                clz: null,
              }),
            },
          ],
          usage: { input_tokens: 410, output_tokens: 180 },
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const res = await analyzeSentence({
      mode: 'en_study',
      text: 'We often take health for granted.',
      settings: makeSettings({
        presetId: 'anthropic',
        protocol: 'anthropic',
        baseUrl: 'https://api.anthropic.com/v1',
        model: 'claude-haiku-5-5',
      }),
      fetchImpl: fetchMock,
    });

    expect(capturedHeaders['anthropic-dangerous-direct-browser-access']).toBe('true');
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.repaired).toBe(false);
      expect(res.data.usage).toEqual({
        promptTokens: 410,
        completionTokens: 180,
        totalTokens: 590,
      });
    }
  });

  it('disables Gemini thinkingBudget and parses zh_to_en payload via x-goog-api-key header', async () => {
    let capturedUrl = '';
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: Record<string, unknown> = {};

    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = String(url);
      capturedHeaders = init?.headers as Record<string, string>;
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      en: 'It goes without saying that practice matters.',
                      alt: 'Needless to say, practice counts.',
                      reg: 'neutral',
                      nu: '母语者常用 It goes without saying 表达“不言而喻”。',
                      hl: [{ t: 'goes without saying', n: 1, m: '不言而喻' }],
                    }),
                  },
                ],
              },
            },
          ],
          usageMetadata: { promptTokenCount: 380, candidatesTokenCount: 150 },
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const res = await analyzeSentence({
      mode: 'zh_to_en',
      text: '练习很重要，这是不言而喻的。',
      settings: makeSettings({
        presetId: 'gemini',
        protocol: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        model: 'gemini-3.5-flash-lite',
        structuredMode: 'gemini_schema',
      }),
      fetchImpl: fetchMock,
    });

    expect(capturedUrl).not.toContain('sk-test-123456');
    expect(capturedHeaders['x-goog-api-key']).toBe('sk-test-123456');
    const genCfg = capturedBody.generationConfig as { thinkingConfig?: { thinkingBudget: number } };
    expect(genCfg.thinkingConfig?.thinkingBudget).toBe(0);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.payload.en).toContain('goes without saying');
    }
  });

  it('runs at most 1 targeted repair when spans fail and never loops infinitely', async () => {
    const onRepairStart = vi.fn();
    let callCount = 0;
    const fetchMock = vi.fn(async () => {
      callCount += 1;
      // Both attempts return non-existent span "phantom"
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  tr: '译文',
                  gr: '语法',
                  items: [
                    { k: 'phantom', pos: 'n.', m: '幻影', sp: [{ t: 'phantom', n: 1 }], ex: '' },
                  ],
                  clz: null,
                }),
              },
            },
          ],
          usage: { prompt_tokens: 300, completion_tokens: 100 },
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const res = await analyzeSentence({
      mode: 'en_study',
      text: 'This is a real sentence.',
      settings: makeSettings(),
      onRepairStart,
      fetchImpl: fetchMock,
    });

    expect(callCount).toBe(2); // 1 initial + max 1 repair
    expect(onRepairStart).toHaveBeenCalledTimes(1);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('SPAN_MATCH_FAILED');
  });

  it('classifies localhost 403 as LLM_ORIGIN_FORBIDDEN for Ollama', async () => {
    const fetchMock = vi.fn(
      async () => new Response('Forbidden', { status: 403 }),
    ) as unknown as typeof fetch;
    const res = await analyzeSentence({
      mode: 'en_study',
      text: 'Hello world.',
      settings: makeSettings({
        presetId: 'ollama',
        baseUrl: 'http://localhost:11434/v1',
        model: 'qwen2.5:7b',
        apiKey: '',
      }),
      fetchImpl: fetchMock,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('LLM_ORIGIN_FORBIDDEN');
      expect(res.error.message).toContain('OLLAMA_ORIGINS');
    }
  });

  it('caps follow-up history to 3 recent turns and enforces max_tokens: 300', async () => {
    let sentBody: { max_tokens?: number; messages?: unknown[] } = {};
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      sentBody = JSON.parse(String(init?.body ?? '{}')) as {
        max_tokens?: number;
        messages?: unknown[];
      };
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '简明解答。' } }],
          usage: { prompt_tokens: 200, completion_tokens: 40 },
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const longHistory = Array.from({ length: 10 }, (_, idx) => ({
      role: idx % 2 === 0 ? ('user' as const) : ('assistant' as const),
      content: `msg-${idx}`,
    }));

    const res = await askFollowup({
      sentence: 'Test sentence.',
      mode: 'en_study',
      summary: 'summary',
      history: longHistory,
      question: 'Why?',
      settings: makeSettings(),
      fetchImpl: fetchMock,
    });

    expect(res.ok).toBe(true);
    expect(sentBody.max_tokens).toBe(300);
    // 1 system + 2 context + 6 trimmed history + 1 new question = 10
    expect(sentBody.messages).toHaveLength(10);
  });
});
