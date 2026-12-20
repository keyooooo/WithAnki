// Ultra-compact English system prompts (<= 200 tokens each) + strict JSON schemas.

export const EN_SPEAK_SYSTEM_PROMPT =
  'Extract 1-4 useful spoken English chunks/words from the sentence for daily conversation. Output ONLY valid JSON matching schema. No HTML, no grammar jargon. Write tr,gr,m,sc,snd,spkZh,ex in concise Simplified Chinese. Each sp item must be an exact substring from input with 1-based n. For reusable spoken expressions, provide a short natural spoken sentence spk (<=15 words, containing the chunk) and its Chinese intent spkZh. Use "" for spk/spkZh/alt/ex when not applicable.';

export const ZH_SPEAK_SYSTEM_PROMPT =
  'Convert Chinese into natural spoken English for real conversation. Output ONLY valid JSON matching schema. Keep en concise and conversational; alt optional second phrasing (use "" if none); reg in casual|neutral|formal; sc short Chinese scene tag; snd brief linking/stress tip; nu 1-2 sentences in Simplified Chinese on spoken nuance; hl 1-3 exact substrings from en with 1-based n and brief Chinese meaning m. No HTML.';

export const EN_STUDY_SYSTEM_PROMPT =
  'Extract English vocab/phrases and 1 grammar point from the sentence. Output ONLY valid JSON matching schema. Write tr,gr,m,ex,h,r in concise Simplified Chinese. No HTML, no offsets. Each sp item must be an exact substring from the input sentence with 1-based occurrence n. Keep items to 1-5 useful non-trivial words/phrases; clz optional (1-2 spans).';

export const ZH_TO_EN_SYSTEM_PROMPT =
  'Convert the Chinese expression into natural, idiomatic native English. Output ONLY valid JSON matching schema. Keep en natural and concise; alt optional second register; reg in casual|neutral|formal; nu in concise Simplified Chinese explaining native nuance; hl 1-3 key exact substrings from en with 1-based occurrence n and brief Chinese meaning m. No HTML.';

// Compact JSON examples for json_object / Anthropic providers (~70% fewer tokens than raw JSON Schema
// and conforms to DeepSeek's json_object requirement for a concrete JSON example).
export const EN_SPEAK_JSON_EXAMPLE =
  '{"tr":"中文意译","gr":"一句简明语境点拨","items":[{"k":"语块","pos":"phr.","m":"句中直觉义","sp":[{"t":"原文精确片段","n":1}],"sc":"聊日常 · 口语","snd":"连读/重音简注","spk":"Short daily spoken sentence using the chunk.","spkZh":"这句口语想表达的中文意思","alt":"可选替换说法","ex":"一句避坑贴士"}]}';

export const ZH_SPEAK_JSON_EXAMPLE =
  '{"en":"Natural spoken English.","alt":"Optional second phrasing.","reg":"casual","sc":"聊近况 · 表达犹豫","snd":"pan‿out 连读","nu":"一句母语语感提示","hl":[{"t":"en中精确语块","n":1,"m":"中文直觉义"}]}';

export const EN_STUDY_JSON_EXAMPLE =
  '{"tr":"中文译文","gr":"一句核心语法","items":[{"k":"词形","pos":"n./v./phr.","m":"语境义","sp":[{"t":"原文精确片段","n":1}],"ex":"极简注"}],"clz":{"sp":[{"t":"原文精确片段","n":1}],"h":"提示","r":"语法规则"}}';

export const ZH_TO_EN_JSON_EXAMPLE =
  '{"en":"Natural English","alt":"可选替代说法","reg":"neutral","nu":"母语表达解析","hl":[{"t":"en中精确短语","n":1,"m":"中文义"}]}';

export const EN_SPEAK_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['tr', 'gr', 'items'],
  properties: {
    tr: { type: 'string' },
    gr: { type: 'string' },
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['k', 'pos', 'm', 'sp', 'sc', 'snd', 'spk', 'spkZh', 'alt', 'ex'],
        properties: {
          k: { type: 'string' },
          pos: { type: 'string' },
          m: { type: 'string' },
          sp: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['t', 'n'],
              properties: { t: { type: 'string' }, n: { type: 'integer' } },
            },
          },
          sc: { type: 'string' },
          snd: { type: 'string' },
          spk: { type: 'string' },
          spkZh: { type: 'string' },
          alt: { type: 'string' },
          ex: { type: 'string' },
        },
      },
    },
  },
} as const;

export const ZH_SPEAK_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['en', 'alt', 'reg', 'sc', 'snd', 'nu', 'hl'],
  properties: {
    en: { type: 'string' },
    alt: { type: 'string' },
    reg: { type: 'string', enum: ['casual', 'neutral', 'formal'] },
    sc: { type: 'string' },
    snd: { type: 'string' },
    nu: { type: 'string' },
    hl: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['t', 'n', 'm'],
        properties: {
          t: { type: 'string' },
          n: { type: 'integer' },
          m: { type: 'string' },
        },
      },
    },
  },
} as const;

export const EN_STUDY_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['tr', 'gr', 'items', 'clz'],
  properties: {
    tr: { type: 'string' },
    gr: { type: 'string' },
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['k', 'pos', 'm', 'sp', 'ex'],
        properties: {
          k: { type: 'string' },
          pos: { type: 'string' },
          m: { type: 'string' },
          sp: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['t', 'n'],
              properties: {
                t: { type: 'string' },
                n: { type: 'integer' },
              },
            },
          },
          ex: { type: 'string' },
        },
      },
    },
    clz: {
      anyOf: [
        { type: 'null' },
        {
          type: 'object',
          additionalProperties: false,
          required: ['sp', 'h', 'r'],
          properties: {
            sp: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['t', 'n'],
                properties: {
                  t: { type: 'string' },
                  n: { type: 'integer' },
                },
              },
            },
            h: { type: 'string' },
            r: { type: 'string' },
          },
        },
      ],
    },
  },
} as const;

export const ZH_TO_EN_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['en', 'alt', 'reg', 'nu', 'hl'],
  properties: {
    en: { type: 'string' },
    alt: { type: 'string' },
    reg: { type: 'string', enum: ['casual', 'neutral', 'formal'] },
    nu: { type: 'string' },
    hl: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['t', 'n', 'm'],
        properties: {
          t: { type: 'string' },
          n: { type: 'integer' },
          m: { type: 'string' },
        },
      },
    },
  },
} as const;

export function estimateTokensRough(text: string): number {
  // Conservative upper-bound estimator: ~3.5 ASCII chars/token, ~1.5 CJK chars/token
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    if (/[\u4e00-\u9fff]/.test(ch)) cjk += 1;
    else other += 1;
  }
  return Math.ceil(cjk / 1.5 + other / 3.5);
}
