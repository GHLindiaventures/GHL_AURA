import React, { useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * Hover / focus tooltip for the small icon buttons in the KYC table.
 * It is drawn on the page itself (not inside the table cell), so the table, its header and its scroll area can never cut it off.
 */
export const ActionTip: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; above: boolean } | null>(null);

  const show = () => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    const maxW = 230;
    const left = Math.min(Math.max(8, r.left), Math.max(8, window.innerWidth - maxW - 8));
    const above = r.bottom + 80 > window.innerHeight; // not enough room below
    setPos({ left, top: above ? r.top - 6 : r.bottom + 6, above });
  };
  const hide = () => setPos(null);

  return (
    <div ref={ref} className="kyc-stage-action-tooltip-wrapper" onMouseEnter={show} onMouseLeave={hide} onFocus={show} onBlur={hide}>
      {children}
      {pos &&
        createPortal(
          <span
            role="tooltip"
            style={{
              position: 'fixed',
              left: pos.left,
              top: pos.top,
              transform: pos.above ? 'translateY(-100%)' : undefined,
              zIndex: 100000,
              width: 'max-content',
              maxWidth: 230,
              background: 'var(--bg-card, #1e293b)',
              color: 'var(--text-primary, #ffffff)',
              border: '1px solid var(--border-base, rgba(255,255,255,0.12))',
              fontSize: 11,
              fontWeight: 500,
              lineHeight: 1.35,
              padding: '5px 9px',
              borderRadius: 4,
              boxShadow: '0 4px 12px rgba(0,0,0,0.4)',
              pointerEvents: 'none',
            }}
          >
            {label}
          </span>,
          document.body,
        )}
    </div>
  );
};
