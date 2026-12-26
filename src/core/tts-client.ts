import { LIMITS, makeAudioFilename, type Result, resolveAzureTtsVoice } from '../shared/contracts';
import { type FetchLike, fetchWithTimeout } from './http-timeout';

export type { FetchLike };

function escapeXml(text: string): string {
  // Strip XML 1.0 illegal control characters (common in PDF copy-paste) before escaping.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional XML 1.0 control char sanitization
  const cleaned = text.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
  return cleaned
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export interface AzureTtsConfig {
  region: string;
  key: string;
  voice: string;
}

export interface SynthesizedAudio {
  filename: string;
  base64: string;
}

export async function synthesizeAzureTts(
  sentencePlain: string,
  config: AzureTtsConfig,
  fetchImpl: FetchLike = fetch,
  timeoutMs: number = LIMITS.TTS_TIMEOUT_MS,
): Promise<Result<SynthesizedAudio>> {
  const region = config.region.trim();
  const key = config.key.trim();
  const voice = resolveAzureTtsVoice(config.voice);
  const text = sentencePlain.trim();

  if (!region || !key || !text) {
    return {
      ok: false,
      error: {
        code: 'TTS_FAILED_FALLBACK',
        message: '未配置 Azure Speech TTS，已回退到 Anki 模板原生语音。',
        retryable: false,
      },
    };
  }

  const langMatch = voice.match(/^([a-z]{2,3}-[a-z]{2})/i);
  const xmlLang = langMatch?.[1] ?? 'en-US';
  const ssml = `<speak version="1.0" xml:lang="${xmlLang}"><voice name="${escapeXml(voice)}">${escapeXml(text)}</voice></speak>`;
  const url = `https://${encodeURIComponent(region)}.tts.speech.microsoft.com/cognitiveservices/v1`;

  const fetched = await fetchWithTimeout(
    fetchImpl,
    url,
    {
      method: 'POST',
      headers: {
        'Ocp-Apim-Subscription-Key': key,
        'Content-Type': 'application/ssml+xml',
        'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
        'User-Agent': 'WithAnki',
      },
      body: ssml,
    },
    timeoutMs,
  );
  if (!fetched.ok) {
    return {
      ok: false,
      error: {
        code: 'TTS_FAILED_FALLBACK',
        message: fetched.timedOut
          ? 'Azure TTS 请求超时，已自动回退模板原生语音。'
          : 'Azure TTS 网络请求失败，已自动回退模板原生语音。',
        retryable: true,
        detail: fetched.error instanceof Error ? fetched.error.message : String(fetched.error),
      },
    };
  }

  const { response: res, cleanup } = fetched;
  try {
    if (!res.ok) {
      return {
        ok: false,
        error: {
          code: 'TTS_FAILED_FALLBACK',
          message: `Azure TTS 返回 HTTP ${res.status}，已自动回退模板原生语音。`,
          retryable: res.status >= 500 || res.status === 429,
        },
      };
    }

    let buf: ArrayBuffer;
    try {
      buf = await res.arrayBuffer();
    } catch (err) {
      return {
        ok: false,
        error: {
          code: 'TTS_FAILED_FALLBACK',
          message: '读取 Azure TTS 音频流失败，已自动回退模板原生语音。',
          retryable: true,
          detail: err instanceof Error ? err.message : String(err),
        },
      };
    }

    if (buf.byteLength === 0) {
      return {
        ok: false,
        error: {
          code: 'TTS_FAILED_FALLBACK',
          message: 'Azure TTS 返回空音频，已自动回退模板原生语音。',
          retryable: true,
        },
      };
    }

    return {
      ok: true,
      data: {
        filename: makeAudioFilename(text, voice),
        base64: arrayBufferToBase64(buf),
      },
    };
  } finally {
    cleanup();
  }
}
