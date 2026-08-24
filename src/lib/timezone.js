// Timezone helpers for the calendar (PLAN_CALENDAR_REDESIGN.md §5.7).
//
// Deliberately built on native Intl.DateTimeFormat rather than a date
// library (date-fns-tz etc.) — the app already flags several 1MB+ bundle
// chunks, and Intl's `timeZone` option already defers to the browser/OS's
// real IANA tz database, so it gets DST transitions correct for free
// without adding weight. This file is the one place timezone math happens;
// Calendar.jsx should call into it rather than re-deriving offsets itself.

// A curated list, not the full ~400-zone IANA list — common zones grouped
// roughly by region, covering what a real user is likely to pick. Full
// enumeration is available via Intl.supportedValuesOf('timeZone') in
// modern engines if this ever needs to grow into a search-as-you-type list.
export const COMMON_TIMEZONES = [
  'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles',
  'America/Anchorage', 'Pacific/Honolulu', 'America/Toronto', 'America/Vancouver',
  'America/Mexico_City', 'America/Sao_Paulo', 'America/Argentina/Buenos_Aires',
  'Europe/London', 'Europe/Dublin', 'Europe/Paris', 'Europe/Berlin', 'Europe/Madrid',
  'Europe/Rome', 'Europe/Amsterdam', 'Europe/Stockholm', 'Europe/Moscow', 'Europe/Istanbul',
  'Africa/Cairo', 'Africa/Johannesburg', 'Africa/Lagos',
  'Asia/Dubai', 'Asia/Karachi', 'Asia/Kolkata', 'Asia/Dhaka', 'Asia/Bangkok',
  'Asia/Shanghai', 'Asia/Hong_Kong', 'Asia/Tokyo', 'Asia/Seoul', 'Asia/Singapore',
  'Australia/Perth', 'Australia/Sydney', 'Australia/Melbourne', 'Pacific/Auckland',
  'UTC',
]

// The system's own timezone — used as the calendar's "home" tz and as the
// default for every new event unless the user picks a different one.
export function getHomeTimezone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' }
  catch { return 'UTC' }
}

// Short display label — "New York" not "America/New_York" — for compact UI.
export function tzShortLabel(tz) {
  if (!tz) return ''
  const last = tz.split('/').pop() || tz
  return last.replace(/_/g, ' ')
}

// A tz's current UTC offset as "+05:30" / "-08:00", DST-aware for the given
// instant (defaults to now) via Intl's own resolution — never hand-computed.
export function tzOffsetLabel(tz, at = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'shortOffset' })
      .formatToParts(at)
    const off = parts.find(p => p.type === 'timeZoneName')?.value || ''
    // Intl gives "GMT+5:30" / "GMT" — normalize to "+05:30" / "+00:00"
    const m = off.match(/GMT([+-]\d{1,2})(?::?(\d{2}))?/)
    if (!m) return '+00:00'
    const h = String(Math.abs(parseInt(m[1]))).padStart(2, '0')
    const sign = m[1].startsWith('-') ? '-' : '+'
    const min = m[2] || '00'
    return `${sign}${h}:${min}`
  } catch { return '+00:00' }
}

// Converts a wall-clock "HH:MM" stored against `fromTz` on calendar date
// `dateKey` into the equivalent wall-clock "HH:MM" (and possibly a
// different `dateKey`, if the conversion crosses midnight) in `toTz`.
// Returns { dateKey, time } — both display-only, the stored event fields
// are never touched by this function (that's the caller's decision, e.g.
// whether to convert-on-save or convert-on-display; Calendar.jsx uses this
// for display only, per the plan's "display conversion" framing).
export function convertWallTime(dateKey, time, fromTz, toTz) {
  if (!dateKey || !time || fromTz === toTz) return { dateKey, time }
  try {
    const [y, mo, d] = dateKey.split('-').map(Number)
    const [h, m] = time.split(':').map(Number)
    // Find the UTC instant whose wall-clock reading in fromTz equals the
    // stored date+time, then re-read that same instant's wall-clock in
    // toTz. A guess-and-correct pass handles the DST edge case where the
    // naive UTC guess and the real offset disagree by up to a few hours.
    let guessUtc = new Date(Date.UTC(y, mo - 1, d, h, m))
    for (let i = 0; i < 2; i++) {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: fromTz, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      }).formatToParts(guessUtc)
      const get = t => parts.find(p => p.type === t)?.value
      const seenUtc = Date.UTC(+get('year'), +get('month') - 1, +get('day'), +get('hour'), +get('minute'))
      const wantedUtc = Date.UTC(y, mo - 1, d, h, m)
      const diff = wantedUtc - seenUtc
      if (diff === 0) break
      guessUtc = new Date(guessUtc.getTime() + diff)
    }
    const outParts = new Intl.DateTimeFormat('en-US', {
      timeZone: toTz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(guessUtc)
    const get = t => outParts.find(p => p.type === t)?.value
    return {
      dateKey: `${get('year')}-${get('month')}-${get('day')}`,
      time: `${get('hour')}:${get('minute')}`,
    }
  } catch { return { dateKey, time } }
}
