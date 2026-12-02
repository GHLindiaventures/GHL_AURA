import React, { useEffect, useId, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import './LeadDrawerSections.css';

const STORAGE_PREFIX = 'ldc:';
export const SECTIONS_EVENT = 'ldc:set-all';

function readStored(key?: string): boolean | null {
  if (!key) return null;
  try {
    const v = window.localStorage.getItem(STORAGE_PREFIX + key);
    return v === '1' ? true : v === '0' ? false : null;
  } catch {
    return null;
  }
}

function writeStored(key: string | undefined, open: boolean) {
  if (!key) return;
  try { window.localStorage.setItem(STORAGE_PREFIX + key, open ? '1' : '0'); } catch { /* storage unavailable */ }
}

interface Props {
  title: React.ReactNode;
  /** Short text shown next to the title while the section is minimised. */
  summary?: React.ReactNode;
  /** Buttons / toggles shown at the right of the header. Clicking them does not collapse the section. */
  actions?: React.ReactNode;
  defaultOpen?: boolean;
  /** Remembers the open / closed state per user in this browser. */
  storageKey?: string;
  className?: string;
  children: React.ReactNode;
}

/** A drawer section with a title bar that can be minimised. */
export const CollapsibleCard: React.FC<Props> = ({ title, summary, actions, defaultOpen = true, storageKey, className = '', children }) => {
  const [open, setOpen] = useState<boolean>(() => readStored(storageKey) ?? defaultOpen);
  const bodyId = useId();

  useEffect(() => {
    const onAll = (e: Event) => {
      const next = Boolean((e as CustomEvent<{ open: boolean }>).detail?.open);
      setOpen(next);
      writeStored(storageKey, next);
    };
    window.addEventListener(SECTIONS_EVENT, onAll);
    return () => window.removeEventListener(SECTIONS_EVENT, onAll);
  }, [storageKey]);

  const toggle = () => {
    setOpen(prev => {
      writeStored(storageKey, !prev);
      return !prev;
    });
  };

  return (
    <section className={`card ldc-card ${open ? 'is-open' : 'is-collapsed'} ${className}`}>
      <div className="ldc-header">
        <button type="button" className="ldc-toggle" onClick={toggle} aria-expanded={open} aria-controls={bodyId}>
          <ChevronDown size={16} className="ldc-chevron" aria-hidden="true" />
          <span className="ldc-title">{title}</span>
          {!open && summary ? <span className="ldc-summary">{summary}</span> : null}
        </button>
        {actions ? <div className="ldc-actions">{actions}</div> : null}
      </div>
      <div className="ldc-body" id={bodyId}>
        <div className="ldc-body-inner" {...(!open ? { inert: true } : {})}>
          <div className="ldc-content">{children}</div>
        </div>
      </div>
    </section>
  );
};

/** "Collapse all / Expand all" links for a drawer that contains several CollapsibleCards. */
export const DrawerSectionControls: React.FC = () => {
  const send = (open: boolean) => window.dispatchEvent(new CustomEvent(SECTIONS_EVENT, { detail: { open } }));
  return (
    <div className="ldc-controls">
      <button type="button" onClick={() => send(false)}>Collapse all</button>
      <span aria-hidden="true">·</span>
      <button type="button" onClick={() => send(true)}>Expand all</button>
    </div>
  );
};
