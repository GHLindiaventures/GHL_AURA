/**
 * Formats a scheduled date-time dynamically:
 * - If today: "Today • 11:00 AM"
 * - If tomorrow: "Tomorrow • 11:00 AM"
 * - If yesterday: "Yesterday • 11:00 AM"
 * - If future (> tomorrow): "Oct 11, 2026 • 11:00 AM"
 * - If overdue (< yesterday): "Oct 05, 2026 • 11:00 AM (Overdue)"
 */
export function formatSmartScheduleDate(dateVal?: string | Date | null): string {
  if (!dateVal) return '';

  const d = typeof dateVal === 'string' ? new Date(dateVal) : dateVal;
  if (Number.isNaN(d.getTime())) {
    return String(dateVal);
  }

  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const targetDateStart = new Date(d.getFullYear(), d.getMonth(), d.getDate());

  // Difference in calendar days
  const diffDays = Math.round(
    (targetDateStart.getTime() - todayStart.getTime()) / (1000 * 60 * 60 * 24)
  );

  const timeStr = d.toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });

  if (diffDays === 0) {
    return `Today • ${timeStr}`;
  }
  if (diffDays === 1) {
    return `Tomorrow • ${timeStr}`;
  }
  if (diffDays === -1) {
    return `Yesterday • ${timeStr}`;
  }

  const dateStr = d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });

  if (diffDays < -1) {
    return `${dateStr} • ${timeStr} (Overdue)`;
  }

  return `${dateStr} • ${timeStr}`;
}

export function isDateToday(dateVal?: string | Date | null): boolean {
  if (!dateVal) return false;
  if (typeof dateVal === 'string' && dateVal.toLowerCase().includes('today')) return true;
  const d = typeof dateVal === 'string' ? new Date(dateVal) : dateVal;
  if (Number.isNaN(d.getTime())) return false;
  const now = new Date();
  return (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  );
}

export function isDateOverdue(dateVal?: string | Date | null): boolean {
  if (!dateVal) return false;
  if (typeof dateVal === 'string') {
    const s = dateVal.toLowerCase();
    if (s.includes('yesterday') || s.includes('overdue')) return true;
    if (s.includes('today') || s.includes('tomorrow')) return false;
  }
  const d = typeof dateVal === 'string' ? new Date(dateVal) : dateVal;
  if (Number.isNaN(d.getTime())) return false;
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return d.getTime() < todayStart;
}

export function isDateDueTodayOrOverdue(dateVal?: string | Date | null): boolean {
  return isDateToday(dateVal) || isDateOverdue(dateVal);
}

export function formatDateYMD(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function getPresetDates(preset: string): { from: string; to: string } {
  const now = new Date();
  const todayStr = formatDateYMD(now);

  switch (preset) {
    case 'today':
      return { from: todayStr, to: todayStr };
    case 'yesterday': {
      const yest = new Date(now);
      yest.setDate(yest.getDate() - 1);
      const yestStr = formatDateYMD(yest);
      return { from: yestStr, to: yestStr };
    }
    case 'this_week': {
      const d = new Date(now);
      d.setDate(d.getDate() - 6);
      return { from: formatDateYMD(d), to: todayStr };
    }
    case 'this_month': {
      const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
      const endOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0);
      return { from: formatDateYMD(startOfMonth), to: formatDateYMD(endOfMonth) };
    }
    case 'last_30_days': {
      const d = new Date(now);
      d.setDate(d.getDate() - 29);
      return { from: formatDateYMD(d), to: todayStr };
    }
    default:
      return { from: '', to: '' };
  }
}

const ZONE_ABBREVIATIONS: Record<string, string> = {
  'Asia/Kolkata': 'IST',
  'Asia/Calcutta': 'IST',
  'UTC': 'UTC',
  'Etc/UTC': 'UTC',
};

/** The company's time zone as an IANA id. The tenant setting is free text such as "Asia/Kolkata (IST)". */
export function resolveTimeZone(tenantTimezone?: string | null): string {
  const raw = (tenantTimezone || '').trim();
  const candidates: string[] = [];
  const iana = raw.match(/[A-Za-z]+(?:\/[A-Za-z_+\-0-9]+)+/);
  if (iana) candidates.push(iana[0]);
  if (/\bIST\b/i.test(raw)) candidates.push('Asia/Kolkata');
  if (/\bUTC\b|\bGMT\b/i.test(raw)) candidates.push('UTC');
  candidates.push('Asia/Kolkata');
  for (const c of candidates) {
    try { new Intl.DateTimeFormat('en-GB', { timeZone: c }); return c; } catch { /* try the next one */ }
  }
  return 'Asia/Kolkata';
}

/**
 * Turns an ISO timestamp (UTC from the server) into "01 Dec 2026, 1:29 PM IST" in the company's time zone.
 * A value that is not a date (for example "Today" or an already formatted string) is returned unchanged.
 */
export function formatDateTimeTz(value?: string | Date | null, tenantTimezone?: string | null): string {
  if (!value) return '';
  let d: Date;
  if (value instanceof Date) {
    d = value;
  } else {
    const s = String(value).trim();
    // The server stores UTC; an ISO value without a zone is UTC, not local time.
    const naiveIso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s);
    d = new Date(naiveIso ? s + 'Z' : s);
  }
  if (Number.isNaN(d.getTime())) return String(value);
  const timeZone = resolveTimeZone(tenantTimezone);
  const text = new Intl.DateTimeFormat('en-GB', {
    day: '2-digit', month: 'short', year: 'numeric',
    hour: 'numeric', minute: '2-digit', hour12: true, timeZone,
  }).format(d);
  let zone = ZONE_ABBREVIATIONS[timeZone];
  if (!zone) {
    try {
      zone = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'short' }).formatToParts(d).find(p => p.type === 'timeZoneName')?.value || timeZone;
    } catch { zone = timeZone; }
  }
  return `${text.replace(/\b(am|pm)\b/, m => m.toUpperCase())} ${zone}`;
}
