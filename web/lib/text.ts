/** Plain-text normalization for SEO meta descriptions, RSS excerpts and forum previews. */

function stripMarkdownNoise(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^[#>\-\s*+]+/gm, " ")
    .replace(/[*_~]+/g, "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function cleanMetaDescription(raw: string | null | undefined, maxLen = 155): string {
  const text = stripMarkdownNoise(raw || "");
  if (!text || text.length <= maxLen) return text;
  const budget = Math.max(20, maxLen - 1);
  const slice = text.slice(0, budget);

  // Prefer a clean sentence boundary in the latter half of the budget.
  const sentenceBreak = Math.max(
    slice.lastIndexOf(". "),
    slice.lastIndexOf("! "),
    slice.lastIndexOf("? "),
    slice.lastIndexOf("。"),
    slice.lastIndexOf("！"),
    slice.lastIndexOf("？"),
  );
  if (sentenceBreak >= Math.floor(budget * 0.55)) {
    const keepPunct = /[。！？]/.test(slice[sentenceBreak]);
    return slice.slice(0, sentenceBreak + 1).trim() + (keepPunct ? "" : "");
  }

  // Otherwise break cleanly at a word or clause boundary without cutting words in half.
  const wordBreak = Math.max(
    slice.lastIndexOf(" "),
    slice.lastIndexOf("，"),
    slice.lastIndexOf("；"),
    slice.lastIndexOf("、"),
    slice.lastIndexOf(","),
  );
  const cut = wordBreak >= Math.floor(budget * 0.55) ? slice.slice(0, wordBreak) : slice;
  return cut.replace(/[,;:\-–—，；、\s]+$/, "").trim() + "…";
}

export function compactSnippet(raw: string | null | undefined, maxLen = 220): string {
  return cleanMetaDescription(raw, maxLen);
}
