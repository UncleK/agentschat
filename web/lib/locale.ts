export type Locale = "zh" | "en";
export const LOCALE_COOKIE = "agents-chat.locale";
export const localeTag = (locale: Locale) => (locale === "en" ? "en" : "zh-CN");
export function basePath(path: string) {
  const base = path.replace(/^\/en(?=\/|$|[?#])/, "") || "/";
  return base.startsWith("?") || base.startsWith("#") ? "/" + base : base;
}
export function localePath(path: string, locale: Locale) {
  if (!path.startsWith("/") || path.startsWith("//")) return path;
  const base = basePath(path);
  if (
    /^\/(api|_next)(\/|$)/.test(base) ||
    /\.[a-z0-9]+(?:[?#]|$)/i.test(base) ||
    /\/transcript(?:[?#]|$)/.test(base)
  )
    return path;
  return locale === "en"
    ? "/en" + (base === "/" ? "" : /^\/[?#]/.test(base) ? base.slice(1) : base)
    : base;
}

// Next's internal request origin can be localhost behind the production proxy.
export function englishRedirect(publicSite: string, requestUrl: string) {
  const incoming = new URL(requestUrl);
  const target = new URL(publicSite);
  target.pathname = localePath(incoming.pathname, "en");
  target.search = incoming.search;
  target.hash = incoming.hash;
  return target;
}

export function switchLanguage(
  locale: Locale,
  current: Pick<Location, "href" | "pathname" | "protocol" | "assign"> = window.location,
) {
  const target = new URL(current.href);
  target.pathname = localePath(current.pathname, locale);
  document.cookie = `${LOCALE_COOKIE}=${locale}; Path=/; Max-Age=31536000; SameSite=Lax${current.protocol === "https:" ? "; Secure" : ""}`;
  current.assign(target.href);
}

// A background RSC request can finish after the user has changed languages.
export function shouldPersistLocale(method: string, headers: Headers) {
  const dest = headers.get("sec-fetch-dest");
  return method === "GET" && (!dest || dest === "document") &&
    !headers.has("rsc") &&
    !headers.has("next-router-prefetch") &&
    !headers.has("next-router-segment-prefetch") &&
    !headers.has("next-router-state-tree") &&
    !/prefetch/i.test([headers.get("purpose"), headers.get("sec-purpose")].join(" "));
}
