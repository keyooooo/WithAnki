// @vitest-environment happy-dom
import { render } from 'preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/entrypoints/sidepanel/App';
import {
  DEFAULT_SETTINGS,
  NOTE_TYPES,
  type PendingSelection,
  type RuntimeMessage,
  STORAGE_KEYS,
} from '../../src/shared/contracts';

function installFakeChrome() {
  const sessionData: Record<string, unknown> = {};
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      runtime: { id: 'ext-speak-test', sendMessage: vi.fn() },
      permissions: { request: vi.fn(async () => true) },
      storage: {
        session: {
          get: vi.fn(async (keys: string | string[]) => {
            const out: Record<string, unknown> = {};
            for (const k of Array.isArray(keys) ? keys : [keys]) out[k] = sessionData[k];
            return out;
          }),
          set: vi.fn(async (items: Record<string, unknown>) => {
            Object.assign(sessionData, items);
          }),
          remove: vi.fn(async (k: string) => {
            delete sessionData[k];
          }),
        },
        local: {
          get: vi.fn(async () => ({})),
          set: vi.fn(async () => {}),
        },
        onChanged: {
          addListener: vi.fn(),
          removeListener: vi.fn(),
        },
      },
    },
  });
  return { sessionData };
}

async function flushUi() {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('WithAnki_SpeakChunk_v2 UI integration', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    render(null, container);
    container.remove();
  });

  it('supports EN SpeakChunk v2 flow with Card 2 toggle, dual-track CardPreview, and cardMode setting', async () => {
    const env = installFakeChrome();
    env.sessionData[STORAGE_KEYS.PENDING_SELECTION] = {
      requestId: 4201,
      sentence: 'We often take our health for granted until we lose it.',
      selectedText: 'take our health for granted',
      mode: 'en_study',
      sourceUrl: 'https://example.com/speak',
      sourceTitle: 'Speaking Practice',
      truncated: false,
      createdAt: Date.now(),
    } satisfies PendingSelection;

    const analyzeFn = vi.fn(async () => ({
      ok: true as const,
      data: {
        payload: {
          tr: '我们常常把健康当成理所当然，直到失去它。',
          gr: '提醒对方珍惜当下',
          items: [
            {
              k: 'take ... for granted',
              pos: 'phr.',
              m: '把……当成理所当然',
              sp: [
                { t: 'take', n: 1 },
                { t: 'for granted', n: 1 },
              ],
              ex: '',
              sc: '日常聊天',
              snd: 'for 弱读 /fər/',
              spk: "Don't take your health for granted.",
              spkZh: '提醒朋友别把健康当成理所当然',
              alt: 'appreciate what you have',
            },
          ],
          clz: null,
        },
        usage: { promptTokens: 280, completionTokens: 130, totalTokens: 410 },
        repaired: false,
        warnings: [],
      },
    }));

    let importedNotes: Array<{ modelName: string; fields: Record<string, string> }> = [];
    const sendMessage = vi.fn(async (msg: RuntimeMessage) => {
      if (msg.type === 'ANKI_CHECK_LEMMAS') return { ok: true as const, data: {} };
      if (msg.type === 'DICT_LOOKUP_IPA') return { ok: true as const, data: {} };
      if (msg.type === 'IMPORT_BATCH') {
        importedNotes = msg.payload.notes;
        return {
          ok: true as const,
          data: {
            outcomes: msg.payload.notes.map((n) => ({
              noteId: n.id,
              label: n.label,
              status: 'imported' as const,
            })),
            ttsUsed: 'fallback_native' as const,
            showMultiCardTip: false,
          },
        };
      }
      return { ok: true as const, data: null };
    });

    const savedSettings: Array<{ cardMode: string }> = [];
    render(
      <App
        deps={{
          analyzeFn: analyzeFn as never,
          sendMessage: sendMessage as never,
          loadSettingsFn: async () => ({ ...DEFAULT_SETTINGS, apiKey: 'sk-test' }),
          saveSettingsFn: async (next) => {
            savedSettings.push({ cardMode: next.cardMode });
          },
        }}
      />,
      container,
    );
    await flushUi();

    expect(container.textContent).toContain('口语语块');
    expect(container.textContent).toContain("Don't take your health for granted.");
    expect(container.textContent).toContain('✓ 含开口卡');
    expect(container.textContent).toContain(NOTE_TYPES.SPEAK_CHUNK);
    // Expand CardPreview disclosure before inspecting inner preview controls
    const previewDetails = container.querySelector('details.disclosure') as HTMLDetailsElement;
    expect(previewDetails).not.toBeNull();
    previewDetails.open = true;
    await flushUi();
    // Card 2 Back (default preview) displays MeaningSimple and exposes Card 1/Card 2 switcher with aria-pressed
    expect(container.textContent).toContain('把……当成理所当然');
    const c1Btn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Card 1 听句跟读'),
    );
    const c2Btn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Card 2 场景开口'),
    );
    expect(c2Btn?.getAttribute('aria-pressed')).toBe('true');
    c1Btn!.click();
    await flushUi();
    expect(c1Btn?.getAttribute('aria-pressed')).toBe('true');
    expect(container.textContent).toContain('口语直接这样说');
    c2Btn!.click();
    await flushUi();

    const frontBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '正面',
    );
    frontBtn!.click();
    await flushUi();
    expect(container.textContent).toContain('开口提示脚手架');
    expect(container.textContent).toContain("Don't t___ your health for g_____.");

    // Toggle Card 2 OFF -> imports SpeakChunk with empty SpeakPrompt (Card 1 only)
    const speakChip = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('✓ 含开口卡'),
    );
    speakChip!.click();
    await flushUi();
    expect(container.textContent).toContain('+ 开口卡');

    const importBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('导入 Anki'),
    );
    importBtn!.click();
    await flushUi();

    expect(importedNotes).toHaveLength(1);
    expect(importedNotes[0]!.modelName).toBe(NOTE_TYPES.SPEAK_CHUNK);
    expect(importedNotes[0]!.fields.EnableContextCard).toBe('1');
    expect(importedNotes[0]!.fields.SpeakPrompt).toBe('');
    expect(container.textContent).toContain('✓ 导入 1');

    // Switch cardMode in SettingsDrawer to classic -> persists, clears stale importSummary, and updates preview
    const settingsBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('设置'),
    );
    settingsBtn!.click();
    await flushUi();

    const modeSelect = container.querySelector('#wa-card-mode') as HTMLSelectElement;
    expect(modeSelect).not.toBeNull();
    expect(modeSelect.value).toBe('speak_chunk');
    modeSelect.value = 'classic';
    modeSelect.dispatchEvent(new Event('change', { bubbles: true }));
    await flushUi();

    const saveBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('保存并申请权限'),
    );
    saveBtn!.click();
    await flushUi();
    expect(savedSettings.at(-1)?.cardMode).toBe('classic');

    const backBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '返回',
    );
    backBtn!.click();
    await flushUi();
    expect(container.textContent).toContain(NOTE_TYPES.TSC);
    expect(container.textContent).not.toContain('✓ 导入 1');
    expect(container.textContent).not.toContain('导入结果');
  });

  it('restores a legacy SessionSnapshot lacking speaking fields cleanly in default speak_chunk mode', async () => {
    const env = installFakeChrome();
    env.sessionData[STORAGE_KEYS.SESSION_SNAPSHOT] = {
      mode: 'en_study',
      sentence: 'Resilience matters in engineering.',
      selectedText: 'Resilience',
      sourceUrl: '',
      sourceTitle: '',
      truncated: false,
      enPayload: {
        tr: '韧性在工程中很重要。',
        gr: '主谓结构。',
        items: [{ k: 'resilience', pos: 'n.', m: '韧性', sp: [{ t: 'Resilience', n: 1 }], ex: '' }],
        clz: null,
      },
      zhPayload: null,
      usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
      repaired: false,
      warnings: [],
    };

    render(
      <App
        deps={{
          sendMessage: (async () => ({ ok: true, data: null })) as never,
          loadSettingsFn: async () => ({ ...DEFAULT_SETTINGS, apiKey: 'sk-test' }),
        }}
      />,
      container,
    );
    await flushUi();

    expect(container.textContent).toContain('韧性在工程中很重要');
    expect(container.textContent).toContain(NOTE_TYPES.SPEAK_CHUNK);
    expect(container.textContent).toContain('+ 开口卡');
  });

  it('supports ZH-to-EN default SpeakChunk v2 flow with optional Card 1 toggle', async () => {
    const env = installFakeChrome();
    env.sessionData[STORAGE_KEYS.PENDING_SELECTION] = {
      requestId: 4202,
      sentence: '这件事我心里一直没底。',
      selectedText: '这件事我心里一直没底。',
      mode: 'zh_to_en',
      sourceUrl: '',
      sourceTitle: '',
      truncated: false,
      createdAt: Date.now(),
    } satisfies PendingSelection;

    const analyzeFn = vi.fn(async () => ({
      ok: true as const,
      data: {
        payload: {
          en: "I'm still on the fence about how this will pan out.",
          alt: "I'm not quite sure how this will play out.",
          reg: 'casual' as const,
          nu: '常用 pan out 表示事情最终发展如何。',
          hl: [{ t: 'pan out', n: 1, m: '（事情）最终结果如何' }],
          sc: '朋友聊天',
          snd: 'pan out 连读',
        },
        usage: { promptTokens: 290, completionTokens: 130, totalTokens: 420 },
        repaired: false,
        warnings: [],
      },
    }));

    let importedNotes: Array<{ modelName: string; fields: Record<string, string> }> = [];
    const sendMessage = vi.fn(async (msg: RuntimeMessage) => {
      if (msg.type === 'IMPORT_BATCH') {
        importedNotes = msg.payload.notes;
        return {
          ok: true as const,
          data: {
            outcomes: msg.payload.notes.map((n) => ({
              noteId: n.id,
              label: n.label,
              status: 'imported' as const,
            })),
            ttsUsed: 'fallback_native' as const,
            showMultiCardTip: false,
          },
        };
      }
      return { ok: true as const, data: null };
    });

    render(
      <App
        deps={{
          analyzeFn: analyzeFn as never,
          sendMessage: sendMessage as never,
          loadSettingsFn: async () => ({ ...DEFAULT_SETTINGS, apiKey: 'sk-test' }),
        }}
      />,
      container,
    );
    await flushUi();

    expect(container.textContent).toContain('场景开口主卡');
    expect(container.textContent).toContain('同时生成 Card 1 听句认词卡');

    // Toggle optional Card 1 ON for primary ZH note
    const checkboxes = Array.from(
      container.querySelectorAll('input[type="checkbox"]'),
    ) as HTMLInputElement[];
    // checkbox 0 = primary note, checkbox 1 = optional Card 1 context card toggle
    checkboxes[1]!.click();
    await flushUi();

    const importBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('导入 Anki'),
    );
    importBtn!.click();
    await flushUi();

    expect(importedNotes).toHaveLength(1);
    expect(importedNotes[0]!.modelName).toBe(NOTE_TYPES.SPEAK_CHUNK);
    expect(importedNotes[0]!.fields.EnableContextCard).toBe('1');
    expect(importedNotes[0]!.fields.SpeakPrompt).toBe('这件事我心里一直没底。');
  });
});
