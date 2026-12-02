import React, { useMemo, useState } from 'react';
import { CollapsibleCard } from './CollapsibleCard';
import { parseNotesLog } from '../../utils/notesLog';

interface Props {
  /** What the customer wrote themselves (website form / inquiry). Hidden when empty. */
  inquiry?: string | null;
  /** The agents' append-only notes log. */
  notes?: string | null;
  /** Prefix for the remembered open / closed state of the two sections. */
  storageScope?: string;
}

const VISIBLE_BY_DEFAULT = 3;

function chipClass(status: string): string {
  const s = status.toLowerCase();
  if (s.includes('interested') && !s.includes('not')) return 'ldn-chip-good';
  if (s.includes('converted') || s.includes('kyc')) return 'ldn-chip-good';
  if (s.includes('not interested') || s.includes('wrong') || s.includes('junk')) return 'ldn-chip-bad';
  if (s.includes('no response') || s.includes('skipped')) return 'ldn-chip-muted';
  return 'ldn-chip-warn';
}

/** "Customer's message" (only when there is one) and a readable "Activity & Notes" timeline. */
export const LeadNotesTimeline: React.FC<Props> = ({ inquiry, notes, storageScope = 'drawer' }) => {
  const [showAll, setShowAll] = useState(false);
  const inquiryText = (inquiry || '').trim();

  const entries = useMemo(() => {
    const parsed = parseNotesLog(notes);
    // Notes are appended over time, so the newest entry is the last one. Show it first.
    return [...parsed].reverse();
  }, [notes]);

  const visible = showAll ? entries : entries.slice(0, VISIBLE_BY_DEFAULT);
  const hiddenCount = entries.length - visible.length;

  return (
    <>
      {inquiryText ? (
        <CollapsibleCard title="Customer's message" storageKey={`${storageScope}:inquiry`} summary={inquiryText.slice(0, 48) + (inquiryText.length > 48 ? '…' : '')}>
          <p className="ldn-inquiry">{inquiryText}</p>
        </CollapsibleCard>
      ) : null}

      <CollapsibleCard
        title="Activity & notes"
        storageKey={`${storageScope}:activity`}
        summary={entries.length === 0 ? 'No notes yet' : `${entries.length} ${entries.length === 1 ? 'entry' : 'entries'}`}
      >
        {entries.length === 0 ? (
          <div className="ldn-empty">No notes yet.</div>
        ) : (
          <>
            <ol className="ldn-list">
              {visible.map((e, i) => (
                <li className="ldn-item" key={`${e.dateValue ?? 'n'}-${i}-${e.raw.length}`}>
                  <div className="ldn-head">
                    <span className="ldn-date">{e.dateLabel || 'Note'}</span>
                    {e.status ? <span className={`ldn-chip ${chipClass(e.status)}`}>{e.status}</span> : null}
                  </div>
                  {e.text ? <p className="ldn-text">{e.text}</p> : null}
                </li>
              ))}
            </ol>
            {entries.length > VISIBLE_BY_DEFAULT ? (
              <button type="button" className="ldn-more" onClick={() => setShowAll(v => !v)}>
                {showAll ? 'Show fewer' : `Show ${hiddenCount} older ${hiddenCount === 1 ? 'entry' : 'entries'}`}
              </button>
            ) : null}
          </>
        )}
      </CollapsibleCard>
    </>
  );
};
