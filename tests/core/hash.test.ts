import { describe, expect, it } from 'vitest';
import {
  makeAudioFilename,
  makeClozeKey,
  makeGroupTag,
  makeTargetKey,
  makeZhToEnKey,
} from '../../src/shared/contracts';
import { sha256Hex } from '../../src/shared/hash';

describe('sha256Hex and deterministic keys', () => {
  it('matches NIST FIPS 180-4 test vectors', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    expect(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    );
  });

  it('produces identical TargetKey for normalized whitespace/case and differs across sentences', () => {
    const k1 = makeTargetKey('Take ... for granted', 'We often take freedom for granted.');
    const k2 = makeTargetKey('  take ... for   granted ', 'we often take   freedom for granted.');
    const k3 = makeTargetKey('take ... for granted', 'Never take your health for granted.');
    expect(k1).toBe(k2);
    expect(k1).not.toBe(k3);
    expect(k1).toMatch(/^take \.\.\. for granted \| #[0-9a-f]{6}$/);
  });

  it('produces stable ClozeKey, ZhToEnKey, group tag, and audio filename', () => {
    const c1 = makeClozeKey('Not until he left did we know.', [{ t: 'did we know', n: 1 }]);
    expect(c1).toMatch(/^cloze \| #[0-9a-f]{8}$/);

    const z1 = makeZhToEnKey('这件事我心里没底。', 'I am not sure how this will pan out.');
    expect(z1).toMatch(/^zh2en \| #[0-9a-f]{8}$/);

    const g1 = makeGroupTag('We often take freedom for granted.');
    expect(g1).toMatch(/^wa::grp::[0-9a-f]{8}$/);

    const a1 = makeAudioFilename('Hello world.', 'en-US-AvaMultilingualNeural');
    const a2 = makeAudioFilename('  hello   world. ', 'en-us-avamultilingualneural');
    expect(a1).toBe(a2);
    expect(a1).toMatch(/^wa_tts_[0-9a-f]{12}\.mp3$/);
  });
});
