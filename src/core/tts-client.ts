import { makeAudioFilename, type Result } from '../shared/contracts';

export type FetchLike = typeof fetch;

function escapeXml(text: string): string {
  return text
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
): Promise<Result<SynthesizedAudio>> {
  const region = config.region.trim();
  const key = config.key.trim();
  const voice = config.voice.trim() || 'en-US-AvaMultilingualNeural';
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

  const langMatch = voice.match(/^([a-z]{2}-[A-Z]{2})/);
  const xmlLang = langMatch?.[1] ?? 'en-US';
  const ssml = `<speak version="1.0" xml:lang="${xmlLang}"><voice name="${escapeXml(voice)}">${escapeXml(text)}</voice></speak>`;
  const url = `https://${encodeURIComponent(region)}.tts.speech.microsoft.com/cognitiveservices/v1`;

  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Ocp-Apim-Subscription-Key': key,
        'Content-Type': 'application/ssml+xml',
        'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
        'User-Agent': 'WithAnki',
      },
      body: ssml,
    });
  } catch (err) {
    return {
      ok: false,
      error: {
        code: 'TTS_FAILED_FALLBACK',
        message: 'Azure TTS 网络请求失败，已自动回退模板原生语音。',
        retryable: true,
        detail: err instanceof Error ? err.message : String(err),
      },
    };
  }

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

  const buf = await res.arrayBuffer();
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
}
