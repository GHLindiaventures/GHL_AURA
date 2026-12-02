/**
 * Notes on a lead / customer are an append-only text log, e.g.
 *
 *   [30/11/2026] Interested - Handed over to IRM: [Twilio Voice: Call Not Answered (0s)]
 *
 *   [01/12/2026] No Response: customer did not pick up [Source: irm]
 *
 * This turns that blob into readable entries (date, outcome, clean text). Anything it cannot understand is kept
 * as plain text so no information is lost.
 */

export interface NoteEntry {
  /** The original text of this entry, unchanged. */
  raw: string;
  /** "30 Nov 2026" when the entry starts with a [dd/mm/yyyy] stamp. */
  dateLabel?: string;
  /** Epoch ms of the stamp, used for sorting. */
  dateValue?: number;
  /** Recognised outcome such as "Interested" or "No Response". */
  status?: string;
  /** Cleaned, human readable text. */
  text: string;
}

const STATUS_WORDS = [
  'Follow-up Required', 'Follow Up Required', 'Not Interested', 'No Response', 'Wrong Number', 'Ready for KYC',
  'Interested', 'Call Back', 'Callback', 'Contacted', 'Converted', 'Skipped', 'Junk',
];

const STATUS_RE = new RegExp(`^(${STATUS_WORDS.map(s => s.replace(/[-\s]/g, m => (m === ' ' ? '\\s+' : '-'))).join('|')})\\b\\s*(?:[-–—:]\\s*)?([\\s\\S]*)$`, 'i');
const DATE_RE = /^\[(\d{1,2})\/(\d{1,2})\/(\d{4})\]\s*([\s\S]*)$/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function sentenceCase(s: string): string {
  const t = s.trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : t;
}

function normaliseStatus(s: string): string {
  const compact = s.replace(/\s+/g, ' ').trim().toLowerCase();
  const hit = STATUS_WORDS.find(w => w.toLowerCase() === compact);
  if (hit === 'Follow Up Required') return 'Follow-up Required';
  if (hit === 'Callback') return 'Call Back';
  return hit || sentenceCase(s);
}

/** Replaces technical [Tag: value] markers with plain text and drops the ones that carry no meaning for a reader. */
export function cleanNoteText(input: string): string {
  let t = input;
  t = t.replace(/\[Source:\s*[^\]]*\]/gi, '');
  // A system result that follows other text is separated with a middle dot; at the start or after a colon it stands alone.
  const asResult = (v: string, offset: number, whole: string) => {
    const before = whole.slice(0, offset).trimEnd();
    return before === '' || /[:·]$/.test(before) ? v : '· ' + v;
  };
  t = t.replace(/\[Twilio Voice:\s*([^\]]*)\]/gi, (_m, v: string, offset: number, whole: string) => asResult(sentenceCase(v.toLowerCase()), offset, whole));
  t = t.replace(/\[Provider Result:\s*([^\]]*)\]/gi, (_m, v: string, offset: number, whole: string) => asResult(sentenceCase(v.replace(/\s*\/\s*/g, ' / ')), offset, whole));
  t = t.replace(/\[(?:Skip\s+)?Reason\]\s*:?\s*/gi, m => (/skip/i.test(m) ? 'Skip reason: ' : 'Reason: '));
  t = t.replace(/\[([^\]]+)\]/g, (_m, v: string) => v);
  return t.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/[ \t]{2,}/g, ' ').trim();
}

export function parseNotesLog(notes?: string | null): NoteEntry[] {
  if (!notes || !notes.trim()) return [];
  const chunks = notes.replace(/\r\n/g, '\n').split(/\n{2,}/).map(c => c.trim()).filter(Boolean);
  const entries: NoteEntry[] = [];

  for (const chunk of chunks) {
    let body = chunk;
    let dateLabel: string | undefined;
    let dateValue: number | undefined;

    const d = DATE_RE.exec(chunk);
    if (d) {
      let day = parseInt(d[1], 10);
      let month = parseInt(d[2], 10);
      // The app writes dd/mm/yyyy. Only swap when the first number cannot be a day-of-month in that reading.
      if (month > 12 && day <= 12) { const tmp = day; day = month; month = tmp; }
      const year = parseInt(d[3], 10);
      if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
        dateLabel = `${day} ${MONTHS[month - 1]} ${year}`;
        dateValue = new Date(year, month - 1, day).getTime();
      }
      body = d[4];
    }

    let status: string | undefined;
    const s = STATUS_RE.exec(body);
    if (s) {
      status = normaliseStatus(s[1]);
      body = s[2];
    }

    const text = cleanNoteText(body);
    if (!text && !status && !dateLabel) continue;
    entries.push({ raw: chunk, dateLabel, dateValue, status, text });
  }
  return entries;
}
