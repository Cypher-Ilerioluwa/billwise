// Pure helpers (no Deno / network access) so they can be unit-tested with plain Node.
export const MAX_ATTEMPTS = 5;

export function todayIn(timeZone, now = new Date()) {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone }).format(now); }
  catch { return new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC' }).format(now); }
}

export function formatMinor(minor, currency, locale = 'en') {
  for (const loc of [locale, 'en']) {            // a malformed profile locale (e.g. "en_NG") falls back to English
    try {
      const nf = new Intl.NumberFormat(loc, { style: 'currency', currency });
      const digits = nf.resolvedOptions().maximumFractionDigits;
      return nf.format(Number(minor) / 10 ** digits);
    } catch { /* try next */ }
  }
  return `${currency} ${(Number(minor) / 100).toFixed(2)}`;
}

function dueLabel(isoDate) {
  return new Date(`${isoDate}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}

// occ: { local_due_date, expected_minor, currency_code, bills: { title, timezone } }
export function buildMessage(kind, occ, now = new Date(), locale = 'en') {
  const title = occ.bills?.title || 'A bill';
  const due = String(occ.local_due_date).slice(0, 10);
  const today = todayIn(occ.bills?.timezone || 'UTC', now);
  const days = Math.round((Date.parse(`${due}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86400000);
  const money = formatMinor(occ.expected_minor, occ.currency_code, locale);
  if (kind === 'overdue' || days < 0) {
    return { title: `${title} is overdue`, body: `${money} was due ${dueLabel(due)}. Tap to record a payment.`, urgency: 'high', days };
  }
  const phrase = days === 0 ? 'due today' : days === 1 ? 'due tomorrow' : `due in ${days} days`;
  return { title: `${title} is ${phrase}`, body: `${money} · ${dueLabel(due)}`, urgency: days <= 1 ? 'high' : 'normal', days };
}

// Exponential backoff: 5 min, 10, 20, 40 ... capped at 6 h. Gives up after MAX_ATTEMPTS.
export function retryPlan(previousAttempts, now = new Date()) {
  const attempts = previousAttempts + 1;
  if (attempts >= MAX_ATTEMPTS) return { status: 'failed', attempts, next: null };
  const delayMs = Math.min(5 * 60_000 * 2 ** (attempts - 1), 6 * 3_600_000);
  return { status: 'retry_scheduled', attempts, next: new Date(now.getTime() + delayMs).toISOString() };
}
