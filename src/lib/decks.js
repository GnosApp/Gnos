// Card counting shared by the library and the deck itself, so both always agree.
const hasContent = html => /<img/i.test(html || '') || (html || '').replace(/<[^>]*>|&nbsp;/g, '').trim() !== ''

/** A card nobody has filled in yet — there is nothing to study on it. */
export function isBlankCard(c) {
  return !c.front?.trim() && !c.back?.trim()
    && !hasContent(c.frontHtml) && !hasContent(c.backHtml)
    && !c.imageUrl && !c.backImageUrl && !c.sketchUrl && !c.audioUrl && !c.backAudioUrl
}

export function getDueCards(cards, now = Date.now()) {
  return (cards || []).filter(c => !isBlankCard(c) && (!c.nextReview || c.nextReview <= now))
}

/** "3 due" now, "4d" until the next card, or '' when there's nothing to study. */
export function dueLabel(cards, now = Date.now()) {
  const due = getDueCards(cards, now).length
  if (due) return { text: `${due} due`, urgent: true }
  const next = Math.min(...(cards || []).filter(c => !isBlankCard(c)).map(c => c.nextReview))
  if (!Number.isFinite(next)) return { text: '', urgent: false }
  return { text: `${Math.max(1, Math.ceil((next - now) / 86400000))}d`, urgent: false }
}

export const cardCount = n => `${n} ${n === 1 ? 'card' : 'cards'}`
