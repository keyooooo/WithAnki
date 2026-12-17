import { describe, expect, it } from 'vitest';
import { isPdfOrRestrictedUrl, isTrustedExtensionSender } from '../../src/core/routing-guards';
import { shouldConsumePendingSelection } from '../../src/entrypoints/sidepanel/session-bridge';
import type { PendingSelection } from '../../src/shared/contracts';

describe('routing-guards: sender trust & restricted URLs', () => {
  const extId = 'abcdef123456';
  const allowedBaseUrls = [`chrome-extension://${extId}/`, 'chrome-extension://dynamic-guid-9999/'];

  it('allows Side Panel and extension-origin floating iframe, but blocks content scripts', () => {
    // Side Panel (no tab)
    expect(isTrustedExtensionSender({ id: extId }, extId, allowedBaseUrls)).toBe(true);

    // Floating window iframe (has tab, static extension URL)
    expect(
      isTrustedExtensionSender(
        {
          id: extId,
          tab: { id: 12 },
          url: `chrome-extension://${extId}/sidepanel.html?floating=1`,
        },
        extId,
        allowedBaseUrls,
      ),
    ).toBe(true);

    // Floating window iframe under use_dynamic_url
    expect(
      isTrustedExtensionSender(
        {
          id: extId,
          tab: { id: 12 },
          url: 'chrome-extension://dynamic-guid-9999/sidepanel.html?floating=1',
        },
        extId,
        allowedBaseUrls,
      ),
    ).toBe(true);

    // Webpage content script MUST be rejected
    expect(
      isTrustedExtensionSender(
        { id: extId, tab: { id: 12 }, url: 'https://example.com/article' },
        extId,
        allowedBaseUrls,
      ),
    ).toBe(false);

    // Localhost content script MUST be rejected
    expect(
      isTrustedExtensionSender(
        { id: extId, tab: { id: 12 }, url: 'http://localhost:3000/page' },
        extId,
        allowedBaseUrls,
      ),
    ).toBe(false);

    // Foreign extension MUST be rejected even without tab
    expect(isTrustedExtensionSender({ id: 'other-ext' }, extId, allowedBaseUrls)).toBe(false);
  });

  it('detects PDF paths (including arXiv /pdf/) and extension web stores as restricted', () => {
    expect(isPdfOrRestrictedUrl(undefined)).toBe(true);
    expect(isPdfOrRestrictedUrl('chrome://extensions')).toBe(true);
    expect(isPdfOrRestrictedUrl('file:///home/user/doc.pdf')).toBe(true);
    expect(isPdfOrRestrictedUrl('https://example.com/paper.pdf')).toBe(true);
    expect(isPdfOrRestrictedUrl('https://example.com/paper.pdf?raw=1#page=3')).toBe(true);
    expect(isPdfOrRestrictedUrl('https://arxiv.org/pdf/2401.12345')).toBe(true);
    expect(isPdfOrRestrictedUrl('https://openreview.net/pdf?id=xyz')).toBe(true);
    expect(isPdfOrRestrictedUrl('https://chromewebstore.google.com/detail/abc')).toBe(true);
    expect(isPdfOrRestrictedUrl('https://chrome.google.com/webstore/detail/abc')).toBe(true);
    expect(isPdfOrRestrictedUrl('https://addons.mozilla.org/en-US/firefox/')).toBe(true);

    expect(isPdfOrRestrictedUrl('https://arxiv.org/abs/2401.12345')).toBe(false);
    expect(isPdfOrRestrictedUrl('https://example.com/docs/pdf-viewer-guide')).toBe(false);
    expect(isPdfOrRestrictedUrl('http://127.0.0.1:5173/article')).toBe(false);
  });

  it('isolates PENDING_SELECTION consumption by targetSurface and hostTabId', () => {
    const base: PendingSelection = {
      requestId: 100,
      tabId: 10,
      targetSurface: 'floating',
      sentence: 'Sample sentence.',
      selectedText: 'Sample',
      mode: 'en_study',
      sourceUrl: 'https://example.com',
      sourceTitle: 'Example',
      truncated: false,
      createdAt: Date.now(),
    };

    expect(shouldConsumePendingSelection(base, 'sidepanel', null)).toBe(false);
    expect(shouldConsumePendingSelection(base, 'floating', 20)).toBe(false);
    expect(shouldConsumePendingSelection(base, 'floating', 10)).toBe(true);

    const sidepanelPending: PendingSelection = { ...base, targetSurface: 'sidepanel' };
    expect(shouldConsumePendingSelection(sidepanelPending, 'floating', 10)).toBe(false);
    expect(shouldConsumePendingSelection(sidepanelPending, 'sidepanel', null)).toBe(true);

    const legacyPending: PendingSelection = { ...base, targetSurface: undefined, tabId: undefined };
    expect(shouldConsumePendingSelection(legacyPending, 'sidepanel', null)).toBe(true);
    expect(shouldConsumePendingSelection(legacyPending, 'floating', 10)).toBe(true);
  });
});
