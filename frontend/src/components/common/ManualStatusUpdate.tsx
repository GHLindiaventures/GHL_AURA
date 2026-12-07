import React, { useMemo, useState } from 'react';
import { ClipboardCheck, X } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { saveLead as apiSaveLead, saveFollowup as apiSaveFollowup, logCall as apiLogCall } from '../../services/ghlApiService';
import { storageService } from '../../services/storageService';
import type { Lead } from '../../types';

type ManualStatus = 'Interested' | 'Follow-up Required' | 'Callback' | 'Not Interested' | 'Junk' | 'Other';

const SALES_STATUSES: ManualStatus[] = ['Interested', 'Follow-up Required', 'Callback', 'Not Interested', 'Junk'];
const IRM_STATUSES: ManualStatus[] = ['Follow-up Required', 'Callback', 'Not Interested', 'Junk', 'Other'];
const NOTE_REQUIRED: ManualStatus[] = ['Follow-up Required', 'Callback', 'Not Interested', 'Junk', 'Other'];
const NEEDS_DATE: ManualStatus[] = ['Follow-up Required', 'Callback'];

const pad = (n: number) => String(n).padStart(2, '0');
const stamp = (d: Date) => `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
const tomorrow = () => {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

interface Props {
  lead: Lead;
  /** Called after the status was saved so the page can reload its lists. */
  onUpdated?: (updated: Lead) => void;
  /** Module the update is made from; the "Other" page groups its records by it (my_leads, follow_up, kyc ...). */
  callModule?: string;
}

/**
 * Lets a sales agent / IRM change a lead's status without making a call.
 * Same outcomes as the call wrap-up; the reason is recorded in the notes as a "manual update".
 */
export const ManualStatusUpdate: React.FC<Props> = ({ lead, onUpdated, callModule = 'my_leads' }) => {
  const { user } = useAuth();
  const roleCode = (user?.role?.code || (user as any)?.roleCode || '').toLowerCase();
  const isIrm = roleCode === 'irm';
  const isSales = roleCode === 'sales_executive';
  const options = isIrm ? IRM_STATUSES : SALES_STATUSES;

  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<ManualStatus>(options[0]);
  const [note, setNote] = useState('');
  const [date, setDate] = useState(tomorrow());
  const [time, setTime] = useState('11:00');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState('');

  const noteRequired = NOTE_REQUIRED.includes(status);
  const needsDate = NEEDS_DATE.includes(status);
  const numericId = useMemo(() => parseInt(String(lead?.id ?? '').replace(/\D/g, ''), 10), [lead?.id]);

  if (!isIrm && !isSales) return null;
  if (!lead || !numericId) return null;

  const reset = () => { setNote(''); setError(''); setStatus(options[0]); setDate(tomorrow()); setTime('11:00'); };

  const save = async () => {
    if (saving) return;
    const trimmed = note.trim();
    if (noteRequired && !trimmed) { setError(`A note is required for "${status}".`); return; }
    let scheduledAt: string | undefined;
    if (needsDate) {
      const when = new Date(`${date}T${time || '11:00'}:00`);
      if (isNaN(when.getTime())) { setError('Choose a valid follow-up date and time.'); return; }
      scheduledAt = when.toISOString();
    }

    setSaving(true);
    setError('');
    try {
      const line = `[${stamp(new Date())}] ${status}: ${trimmed || 'Status updated'} [Source: manual update - no call]`;
      const updated: Lead = {
        ...lead,
        status: status as Lead['status'],
        nextFollowupDate: scheduledAt ?? lead.nextFollowupDate,
        notes: `${lead.notes ? lead.notes + '\n\n' : ''}${line}`,
        customFields: { ...(lead.customFields || {}) },
      };
      if (status === 'Interested' && isSales && user) {
        updated.customFields = {
          ...updated.customFields,
          qualifiedByAgentName: user.name,
          qualifiedAt: new Date().toISOString(),
          transferredToIrm: 'true',
        };
      }
      if (isIrm && user && NEEDS_DATE.includes(status)) {
        updated.assignedIrmId = String(user.id);
        updated.assignedIrmName = user.name;
      }

      const saved = await apiSaveLead(updated);

      if (status === 'Follow-up Required' && scheduledAt && user) {
        await apiSaveFollowup({
          id: `flw-${Date.now()}`,
          companyId: String(lead.companyId || ''),
          contactId: String(lead.id),
          contactName: lead.name,
          contactPhone: lead.phone,
          contactEmail: lead.email || undefined,
          contactType: 'lead',
          scheduledAt,
          priority: 'High',
          status: 'Pending',
          notes: `Follow-up required: ${trimmed}`,
          assignedAgentId: String(isIrm ? user.id : (lead.assignedAgentId || user.id)),
          assignedAgentName: isIrm ? user.name : (lead.assignedAgentName || user.name),
          assignedRole: isIrm ? 'irm' : undefined,
        } as any);
      }

      // The "Other" page is built from call records whose outcome is "Other", so a manual update needs one too.
      if (status === 'Other' && isIrm && user) {
        try {
          await apiLogCall({
            id: `manual-${Date.now()}`,
            companyId: String(lead.companyId || ''),
            contactName: lead.name,
            contactPhone: lead.phone,
            direction: 'outbound',
            duration: 0,
            agentId: String(user.id),
            agentName: user.name,
            disposition: 'Other',
            timestamp: new Date().toISOString(),
            notes: `[Status update - no call] ${trimmed}`,
            reason: trimmed,
            callModule,
            module: callModule,
            leadId: String(lead.id),
          } as any);
        } catch (e) {
          console.warn('[ManualStatusUpdate] could not add the lead to Other:', e);
        }
      }

      try { storageService.saveLead(saved || updated); } catch { /* local cache is optional */ }
      setDone(`Status updated to "${status}".`);
      setOpen(false);
      reset();
      onUpdated?.(saved || updated);
    } catch (e: any) {
      setError(e?.message || 'Could not update the status. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div
        style={{
          flex: '0 0 auto',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
          padding: '14px 16px',
          background: 'var(--bg-surface)',
          border: '1px solid var(--border-base)',
          borderLeft: '4px solid var(--primary-600, #dc2626)',
          borderRadius: 'var(--radius-lg, 12px)',
          boxShadow: '0 1px 3px rgba(0,0,0,0.08)',
        }}
      >
        <div>
          <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-secondary)' }}>
            Lead status
          </div>
          <div style={{ fontSize: 15, fontWeight: 800, marginTop: 2 }}>{lead.status || 'New'}</div>
          {done && <div role="status" style={{ fontSize: 12, color: '#059669', marginTop: 2 }}>{done}</div>}
        </div>
        <button type="button" className="btn btn-primary btn-sm" onClick={() => { setDone(''); setOpen(true); }}>
          <ClipboardCheck size={14} /> Update status (no call)
        </button>
      </div>

      {open && (
        <div
          role="dialog"
          aria-modal="true"
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1200, padding: 16 }}
          onClick={() => !saving && setOpen(false)}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{ background: 'var(--bg-surface)', borderRadius: 12, width: '100%', maxWidth: 460, padding: 20, boxShadow: '0 20px 50px rgba(0,0,0,0.3)' }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
              <h3 style={{ margin: 0, fontSize: 16 }}>Update status without a call</h3>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(false)} disabled={saving} aria-label="Close"><X size={16} /></button>
            </div>
            <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 14 }}>{lead.name} · {lead.phone}</div>

            <label className="form-label">New status *</label>
            <select className="form-input" value={status} onChange={e => { setStatus(e.target.value as ManualStatus); setError(''); }} disabled={saving}>
              {options.map(o => <option key={o} value={o}>{o}</option>)}
            </select>

            {needsDate && (
              <div style={{ display: 'flex', gap: 10, marginTop: 12 }}>
                <div style={{ flex: 1 }}>
                  <label className="form-label">{status === 'Callback' ? 'Callback date *' : 'Follow-up date *'}</label>
                  <input className="form-input" type="date" value={date} min={new Date().toISOString().slice(0, 10)} onChange={e => setDate(e.target.value)} disabled={saving} />
                </div>
                <div style={{ flex: 1 }}>
                  <label className="form-label">Time *</label>
                  <input className="form-input" type="time" value={time} onChange={e => setTime(e.target.value)} disabled={saving} />
                </div>
              </div>
            )}

            <label className="form-label" style={{ marginTop: 12 }}>Note {noteRequired ? '*' : '(optional)'}</label>
            <textarea
              className="form-input"
              rows={3}
              maxLength={1000}
              placeholder={status === 'Not Interested' || status === 'Junk' ? 'Why is this lead not interested / junk?' : 'What happened? e.g. customer replied on WhatsApp'}
              value={note}
              onChange={e => { setNote(e.target.value); setError(''); }}
              disabled={saving}
            />

            {error && <div role="alert" style={{ marginTop: 10, fontSize: 13, color: '#dc2626' }}>{error}</div>}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(false)} disabled={saving}>Cancel</button>
              <button type="button" className="btn btn-primary btn-sm" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Update status'}</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

export default ManualStatusUpdate;
