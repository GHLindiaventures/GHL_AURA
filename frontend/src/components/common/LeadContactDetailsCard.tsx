import React from 'react';
import { CollapsibleCard } from './CollapsibleCard';

export interface LeadContactDetailsCardProps {
  phone: string;
  email?: string;
  location?: string;
  callsCount: number;
}

export const LeadContactDetailsCard: React.FC<LeadContactDetailsCardProps> = ({
  phone,
  email,
  location,
  callsCount,
}) => (
  <CollapsibleCard
    title="Contact details"
    storageKey="contact-card"
    summary={[phone, email].filter(Boolean).join(' · ') || undefined}
  >
    <div className="ldc-grid">
      <div>
        <span className="lead-detail-label">Phone</span>
        <div className="lead-detail-value">{phone || '—'}</div>
      </div>
      <div>
        <span className="lead-detail-label">Email</span>
        <div className="lead-detail-value">{email || '—'}</div>
      </div>
      <div>
        <span className="lead-detail-label">Location</span>
        <div className="lead-detail-value">{location || '—'}</div>
      </div>
      <div>
        <span className="lead-detail-label">Total calls</span>
        <div className="lead-detail-value">{callsCount}</div>
      </div>
    </div>
  </CollapsibleCard>
);
