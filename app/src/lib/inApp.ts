/** Is this page inside another app's own browser (Reddit, Instagram, Facebook…)? Google refuses to sign people in there
 *  ("disallowed_useragent"), so the Google button would be a dead end. Android marks its WebView with "wv"; a WebView on an
 *  iPhone or iPad is Safari's engine without "Safari/" in its name, and so is our own page opened from the Home Screen,
 *  which is not one. An app that opens real Chrome or Safari tabs looks like the real browser, and Google works there. */
export function isInAppBrowser(nav: { userAgent: string; standalone?: boolean; maxTouchPoints?: number } = navigator): boolean {
  const ua = nav.userAgent;
  if (/;\s?wv\)|\bFB(AN|AV|_IAB)\b|Instagram|\bReddit\b|\bTwitter\b|BytedanceWebview|musical_ly|Snapchat|LinkedInApp|Pinterest\/|MicroMessenger|\bLine\//i.test(ua)) return true;
  const apple = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && (nav.maxTouchPoints ?? 0) > 1);
  return apple && /AppleWebKit/.test(ua) && !/Safari\//.test(ua) && !nav.standalone;
}
