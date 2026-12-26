import { describe, expect, it, vi } from 'vitest';
import { analyzeSentence, askFollowup, stripJsonFences } from '../../src/core/llm-client';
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
        model: 'gemini-2.5-flash',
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

  it('strips <think> blocks with braces and surrounding prose when extracting JSON', () => {
    const raw =
      '<think>Check schema {tr, gr} carefully.</think>\nHere is the result:\n```json\n{"tr":"下班后：学习电吉他并循环播放独立和摇滚乐队。","gr":"动名词并列"}\n```\nDone {ok}.';
    const extracted = stripJsonFences(raw);
    expect(JSON.parse(extracted)).toEqual({
      tr: '下班后：学习电吉他并循环播放独立和摇滚乐队。',
      gr: '动名词并列',
    });
  });

  it('uses compact JSON example + >= 2048 max_tokens for DeepSeek json_object and recovers from empty/truncated attempt 1', async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const validPayload = JSON.stringify({
      tr: '下班后：学习电吉他并循环播放独立和摇滚乐队。',
      gr: '现在分词/动名词短语并列描述业余爱好。',
      items: [
        {
          k: 'off the clock',
          pos: 'phr.',
          m: '下班后；工作之余',
          sp: [{ t: 'Off the Clock', n: 1 }],
          ex: '常指非工作时间',
        },
        {
          k: 'loop',
          pos: 'v.',
          m: '单曲循环；循环播放',
          sp: [{ t: 'looping', n: 1 }],
          ex: '此处指反复听某类乐队',
        },
      ],
      clz: null,
    });

    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      capturedBodies.push(parsed);
      if (capturedBodies.length === 1) {
        // Simulate DeepSeek json_object whitespace-only empty response bug
        return new Response(
          JSON.stringify({
            choices: [{ finish_reason: 'stop', message: { content: '   \n  ' } }],
            usage: { prompt_tokens: 180, completion_tokens: 12 },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [{ finish_reason: 'stop', message: { content: validPayload } }],
          usage: { prompt_tokens: 210, completion_tokens: 160 },
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const res = await analyzeSentence({
      mode: 'en_study',
      text: 'Off the Clock: Learning electric guitar and looping indie & rock bands.',
      settings: makeSettings({
        presetId: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-flash',
        structuredMode: 'json_object',
      }),
      fetchImpl: fetchMock,
    });

    expect(res.ok).toBe(true);
    expect(capturedBodies).toHaveLength(2);
    // Attempt 1: high ceiling max_tokens, compact example (no verbose raw JSON Schema anyOf)
    expect(Number(capturedBodies[0]?.max_tokens)).toBeGreaterThanOrEqual(2048);
    expect(capturedBodies[0]?.response_format).toEqual({ type: 'json_object' });
    const firstUserMsg = JSON.stringify(capturedBodies[0]?.messages);
    expect(firstUserMsg).toContain('JSON example');
    expect(firstUserMsg).not.toContain('additionalProperties');

    // Attempt 2: after empty json_object response, omits response_format and does NOT send empty assistant msg
    expect(capturedBodies[1]?.response_format).toBeUndefined();
    const secondMsgs = capturedBodies[1]?.messages as Array<{ role: string; content: string }>;
    expect(secondMsgs.some((m) => m.role === 'assistant')).toBe(false);
  });

  it('surfaces finish_reason=length diagnostic detail when both attempts are truncated', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          choices: [{ finish_reason: 'length', message: { content: '{"tr":"截断的JSON' } }],
          usage: { prompt_tokens: 200, completion_tokens: 2048 },
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const res = await analyzeSentence({
      mode: 'en_study',
      text: 'Off the Clock: Learning electric guitar and looping indie & rock bands.',
      settings: makeSettings({ presetId: 'deepseek', structuredMode: 'json_object' }),
      fetchImpl: fetchMock,
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('LLM_SCHEMA_INVALID');
      expect(res.error.message).toContain('截断');
      expect(res.error.detail).toContain('finish_reason=length');
    }
  });

  it('dispatches speaking-first prompt/schema and preserves sc/snd/spk/spkZh/alt in default speak_chunk mode', async () => {
    let sentBody: Record<string, unknown> = {};
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      sentBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: JSON.stringify({
                  tr: '下班后我会弹电吉他。',
                  gr: '日常聊业余爱好的自然说法',
                  items: [
                    {
                      k: 'off the clock',
                      pos: 'phr.',
                      m: '下班后；工作之余',
                      sp: [{ t: 'off the clock', n: 1 }],
                      ex: '',
                      sc: '日常闲聊',
                      snd: '连读 off-the',
                      spk: "I'm off the clock after six.",
                      spkZh: '告诉朋友你六点以后就下班自由了',
                      alt: 'after work',
                    },
                  ],
                  clz: null,
                }),
              },
            },
          ],
          usage: { prompt_tokens: 210, completion_tokens: 120 },
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const res = await analyzeSentence({
      mode: 'en_study',
      text: 'I play guitar off the clock.',
      settings: makeSettings({ cardMode: 'speak_chunk', structuredMode: 'json_schema' }),
      fetchImpl: fetchMock,
    });

    expect(res.ok).toBe(true);
    const rf = sentBody.response_format as { json_schema?: { name?: string } };
    expect(rf?.json_schema?.name).toBe('en_speak_v2');
    if (res.ok) {
      expect(res.data.payload.items[0]).toMatchObject({
        k: 'off the clock',
        sc: '日常闲聊',
        snd: '连读 off-the',
        spk: "I'm off the clock after six.",
        spkZh: '告诉朋友你六点以后就下班自由了',
        alt: 'after work',
      });
    }
  });

  it('handles Gemini thought parts, omits thinkingBudget for non-2.5-flash models, and uses max_completion_tokens for OpenAI reasoning models', async () => {
    const sentBodies: Array<Record<string, unknown>> = [];
    const geminiFetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      sentBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response(
        JSON.stringify({
          candidates: [
            {
              finishReason: 'STOP',
              content: {
                parts: [
                  { text: 'Let me think about the chunk...', thought: true },
                  {
                    text: JSON.stringify({
                      tr: '他很快适应了。',
                      gr: '日常口语',
                      items: [
                        {
                          k: 'adapt',
                          pos: 'v.',
                          m: '适应',
                          sp: [{ t: 'adapted', n: 1 }],
                          ex: '',
                          sc: '聊工作',
                          snd: '',
                          spk: 'He adapted fast.',
                          spkZh: '他适应很快',
                          alt: '',
                        },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
          usageMetadata: { promptTokenCount: 150, candidatesTokenCount: 80 },
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const geminiRes = await analyzeSentence({
      mode: 'en_study',
      text: 'He adapted quickly.',
      settings: makeSettings({
        presetId: 'gemini',
        protocol: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        model: 'gemini-2.5-pro',
        structuredMode: 'gemini_schema',
      }),
      fetchImpl: geminiFetch,
    });
    expect(geminiRes.ok).toBe(true);
    const genCfg = sentBodies[0]?.generationConfig as Record<string, unknown>;
    expect(genCfg?.thinkingConfig).toBeUndefined();

    // Gemini 3+ Flash also omits deprecated thinkingBudget
    await analyzeSentence({
      mode: 'en_study',
      text: 'He adapted quickly.',
      settings: makeSettings({
        presetId: 'gemini',
        protocol: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        model: 'gemini-3.5-flash-lite',
        structuredMode: 'gemini_schema',
      }),
      fetchImpl: geminiFetch,
    });
    expect(
      (sentBodies[1]?.generationConfig as Record<string, unknown>)?.thinkingConfig,
    ).toBeUndefined();

    // OpenAI reasoning model (o3-mini): uses max_completion_tokens and omits temperature
    let o3Body: Record<string, unknown> = {};
    const o3Fetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      o3Body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: JSON.stringify({
                  tr: '他很快适应了。',
                  gr: '日常口语',
                  items: [
                    { k: 'adapt', pos: 'v.', m: '适应', sp: [{ t: 'adapted', n: 1 }], ex: '' },
                  ],
                }),
              },
            },
          ],
          usage: { prompt_tokens: 120, completion_tokens: 60 },
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const o3Res = await analyzeSentence({
      mode: 'en_study',
      text: 'He adapted quickly.',
      settings: makeSettings({ model: 'openai/o3-mini', cardMode: 'speak_chunk' }),
      fetchImpl: o3Fetch,
    });
    expect(o3Res.ok).toBe(true);
    expect(o3Body.max_completion_tokens).toBeDefined();
    expect(o3Body.max_tokens).toBeUndefined();
    expect(o3Body.temperature).toBeUndefined();

    // Mid-body res.json() caller abort must classify as non-retryable LLM_NETWORK_ERROR (not LLM_SCHEMA_INVALID)
    const abortCtrl = new AbortController();
    const abortBodyFetch = vi.fn(
      async (_url: RequestInfo | URL, init?: RequestInit) =>
        ({
          ok: true,
          status: 200,
          json: () =>
            new Promise((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
              queueMicrotask(() => abortCtrl.abort());
            }),
        }) as unknown as Response,
    ) as unknown as typeof fetch;
    const abortRes = await analyzeSentence({
      mode: 'en_study',
      text: 'He adapted quickly.',
      settings: makeSettings(),
      signal: abortCtrl.signal,
      fetchImpl: abortBodyFetch,
    });
    expect(abortRes.ok).toBe(false);
    if (!abortRes.ok) {
      expect(abortRes.error.code).toBe('LLM_NETWORK_ERROR');
      expect(abortRes.error.retryable).toBe(false);
    }
  });

  it('extracts JSON cleanly after preamble containing an unmatched quote and returns repaired:false when repair fails', async () => {
    const withPreambleQuote =
      'For the 12" monitor sentence:\n{"tr":"十二寸显示器。","gr":"名词短语"}';
    expect(JSON.parse(stripJsonFences(withPreambleQuote))).toEqual({
      tr: '十二寸显示器。',
      gr: '名词短语',
    });

    // Attempt 1 has 1 valid item + 1 bad span warning; Repair Attempt 2 fails network -> falls back with repaired:false
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  content: JSON.stringify({
                    tr: '韧性很重要。',
                    gr: '日常',
                    items: [
                      {
                        k: 'resilience',
                        pos: 'n.',
                        m: '韧性',
                        sp: [{ t: 'Resilience', n: 1 }],
                        ex: '',
                      },
                      {
                        k: 'ghost',
                        pos: 'n.',
                        m: '不存在',
                        sp: [{ t: 'nonexistent', n: 1 }],
                        ex: '',
                      },
                    ],
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 100, completion_tokens: 50 },
          }),
          { status: 200 },
        );
      }
      throw new Error('network down');
    }) as unknown as typeof fetch;

    const res = await analyzeSentence({
      mode: 'en_study',
      text: 'Resilience matters.',
      settings: makeSettings(),
      fetchImpl: fetchMock,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.repaired).toBe(false);
      expect(res.data.warnings).toHaveLength(1);
    }
  });
});
