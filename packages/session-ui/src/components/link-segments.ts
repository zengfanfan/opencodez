/** Splits plain text into runs, marking each http(s) URL with its link target. */
export function linkSegments(text: string) {
  const result: { text: string; href?: string }[] = []
  let last = 0

  for (const match of text.matchAll(/https?:\/\/[^\s<>"'`]+/g)) {
    // Sentence punctuation and closing brackets after a URL are almost never part of it.
    const href = match[0].replace(/[),.;:!?\]]+$/, "")

    if (!URL.canParse(href)) continue

    if (match.index > last) result.push({ text: text.slice(last, match.index) })
    result.push({ text: href, href })
    last = match.index + href.length
  }

  if (last < text.length) result.push({ text: text.slice(last) })

  return result
}

/** Compare a URL label to the same normalized destination the browser will open. */
export function linkLabelMatchesDestination(label: string, address: string, resolved?: string) {
  if (label === address || label === resolved) return true
  return resolved !== undefined && /^https?:\/\//i.test(label) && URL.parse(label)?.href === resolved
}
