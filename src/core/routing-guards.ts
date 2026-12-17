export interface RuntimeSenderLike {
  id?: string;
  url?: string;
  tab?: unknown;
}

/**
 * Allows privileged background RPCs only from:
 * 1) Non-tab extension pages (Side Panel, popup, options) of this extension;
 * 2) Extension-origin iframes (e.g. floating window `sidepanel.html?floating=1`) embedded in a tab.
 * Blocks webpage content scripts whose `sender.tab` is defined and `sender.url` is the host webpage.
 */
export function isTrustedExtensionSender(
  sender: RuntimeSenderLike,
  extId: string,
  allowedBaseUrls: readonly string[],
): boolean {
  if (!extId || sender.id !== extId) return false;
  if (sender.tab === undefined) return true;
  if (typeof sender.url !== 'string' || !sender.url) return false;
  return allowedBaseUrls.some((base) => base.length > 0 && sender.url?.startsWith(base));
}

/**
 * Detects URLs where content scripts cannot run or shouldn't inject a floating overlay
 * (Chrome PDF viewer, arXiv/OpenReview `/pdf/...`, browser internal pages, extension stores).
 */
export function isPdfOrRestrictedUrl(url: string | undefined): boolean {
  if (!url) return true;
  if (!/^https?:\/\//i.test(url)) return true;
  if (/\.pdf(?:[?#]|$)/i.test(url)) return true;
  if (/\/pdf(?:\/|[?#]|$)/i.test(url)) return true;
  if (/^https?:\/\/chromewebstore\.google\.com(?:\/|$)/i.test(url)) return true;
  if (/^https?:\/\/chrome\.google\.com\/webstore(?:\/|$)/i.test(url)) return true;
  if (/^https?:\/\/addons\.mozilla\.org(?:\/|$)/i.test(url)) return true;
  return false;
}
