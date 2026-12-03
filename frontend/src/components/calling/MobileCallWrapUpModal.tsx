import React, { useEffect, useState } from 'react';
import { Modal } from '../common/Modal';
import { callsApi } from '../../services/crmApi';
import { CallRecord } from '../../types';

/**
 * Wrap-up for a call the rep made on their own phone (synced from Callyzer). The call is already saved;
 * this records the outcome on it through the same disposition endpoint as app calls, so the lead's
 * status and follow-up change exactly as they do after a Twilio call.
 */
const OUTCOMES = ['Interested', 'Follow-up Required', 'Call Back', 'No Response', 'Not Interested', 'Wrong Number', 'Other'] as const;
const NEEDS_DATE = new Set(['Follow-up Required', 'Call Back', 'No Response']);

interface Props {
  call: CallRecord | null;
  onClose: () => void;
  onSaved: () => void;
}

export const isPendingMobileWrapUp = (c: CallRecord) => c.provider === 'callyzer' && !c.disposition;

export const MobileCallWrapUpModal: React.FC<Props> = ({ call, onClose, onSaved }) => {
  const [outcome, setOutcome] = useState<string>('Interested');
  const [notes, setNotes] = useState('');
  const [followupAt, setFollowupAt] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!call) return;
    setOutcome('Interested');
    setNotes(call.notes && !call.notes.startsWith('[WhatsApp call]') ? call.notes : '');
    setFollowupAt('');
    setError('');
  }, [call]);

  if (!call) return null;

  const needsDate = NEEDS_DATE.has(outcome);
  const num = (v?: string) => {
    const n = parseInt(String(v ?? '').replace(/\D/g, ''), 10);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  };

  const save = async () => {
    if (needsDate && !followupAt) { setError('Pick the follow-up date and time.'); return; }
    if (outcome === 'Other' && !notes.trim()) { setError('Add a reason in the notes for Other.'); return; }
    setSaving(true);
    setError('');
    try {
      await callsApi.processDisposition({
        callId: num(call.id),
        contactName: call.contactName,
        contactPhone: call.contactPhone,
        direction: call.direction,
        duration: call.duration,
        disposition: outcome,
        notes: notes.trim() || undefined,
        reason: outcome === 'Other' ? notes.trim() : undefined,
        followupAt: needsDate ? new Date(followupAt).toISOString() : undefined,
        leadId: num(call.leadId),
        customerId: num(call.customerId),
      });
      window.dispatchEvent(new Event('nexus_storage_updated'));
      onSaved();
      onClose();
    } catch (e: any) {
      setError(e?.message || 'Could not save the wrap-up.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      isOpen={!!call}
      onClose={onClose}
      title="Wrap up phone call"
      subtitle={`${call.contactName} · ${call.contactPhone} · called from your phone`}
      size="sm"
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={saving}>Cancel</button>
          <button type="button" className="btn btn-primary" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save wrap-up'}</button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {!call.leadId && !call.customerId && (
          <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            This number is not a saved lead or customer, so only the call is updated.
          </div>
        )}
        <div className="form-group">
          <label className="form-label">Call outcome</label>
          <select className="form-select" value={outcome} onChange={e => setOutcome(e.target.value)}>
            {OUTCOMES.map(o => <option key={o} value={o}>{o}</option>)}
          </select>
        </div>
        {needsDate && (
          <div className="form-group">
            <label className="form-label">Next follow-up</label>
            <input className="form-input" type="datetime-local" value={followupAt} onChange={e => setFollowupAt(e.target.value)} />
          </div>
        )}
        <div className="form-group">
          <label className="form-label">Notes {outcome === 'Other' ? '(reason, required)' : '(optional)'}</label>
          <textarea className="form-textarea" rows={3} value={notes} onChange={e => setNotes(e.target.value)} placeholder="What was discussed, next step…" />
        </div>
        {error && <div style={{ color: '#b91c1c', fontSize: 12 }}>{error}</div>}
      </div>
    </Modal>
  );
};
