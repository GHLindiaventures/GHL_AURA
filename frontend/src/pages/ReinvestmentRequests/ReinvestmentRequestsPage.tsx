import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw, Repeat, Phone, Mail, MapPin, User as UserIcon, AlertTriangle } from 'lucide-react';
import {
  reinvestmentService,
  type IrmOption,
  type ReinvestmentRequestItem,
} from '../../services/reinvestmentService';

type Tab = 'Pending' | 'Assigned' | 'Dismissed';

const kindLabel = (k: string) => (k === 'Investor' ? 'Existing investor' : k === 'InProcess' ? 'KYC / deal in progress' : 'Existing customer');
const fmt = (iso?: string | null) => (iso ? new Date(iso).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');

const card: React.CSSProperties = {
  background: 'var(--bg-card, var(--bg-secondary))',
  border: '1px solid var(--border-color, rgba(128,128,128,0.25))',
  borderRadius: 10,
  padding: 16,
  marginBottom: 12,
};
const chip: React.CSSProperties = {
  fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 999,
  background: 'rgba(99,102,241,0.12)', color: 'var(--text-primary)',
};

export const ReinvestmentRequestsPage: React.FC = () => {
  const [tab, setTab] = useState<Tab>('Pending');
  const [items, setItems] = useState<ReinvestmentRequestItem[]>([]);
  const [irms, setIrms] = useState<IrmOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [notice, setNotice] = useState<{ text: string; ok: boolean } | null>(null);
  // per-request choices
  const [pick, setPick] = useState<Record<number, number>>({});
  const [transfer, setTransfer] = useState<Record<number, boolean>>({});
  const [note, setNote] = useState<Record<number, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [rows, irmRows] = await Promise.all([reinvestmentService.listRequests(tab), reinvestmentService.listIrms()]);
      setItems(rows);
      setIrms(irmRows);
    } catch (e: any) {
      setNotice({ text: e?.message || 'Could not load the requests.', ok: false });
    } finally {
      setLoading(false);
    }
  }, [tab]);

  useEffect(() => { void load(); }, [load]);

  const irmById = useMemo(() => new Map(irms.map(i => [i.id, i])), [irms]);

  const chosenIrm = (r: ReinvestmentRequestItem): number | '' => {
    if (pick[r.id] !== undefined) return pick[r.id];
    const prev = r.previousIrmId ? irmById.get(r.previousIrmId) : undefined;
    return prev && !prev.unavailableReason ? prev.id : '';
  };

  const run = async (r: ReinvestmentRequestItem, fn: () => Promise<{ success: boolean; message?: string }>) => {
    setBusyId(r.id);
    const res = await fn();
    setBusyId(null);
    setNotice({ text: res.message || (res.success ? 'Done.' : 'Could not complete the action.'), ok: res.success });
    if (res.success) await load();
  };

  const nameOf = (id?: number | null) => (id ? irmById.get(id)?.name : undefined);

  return (
    <div style={{ padding: 24, maxWidth: 1000, margin: '0 auto' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 16 }}>
        <div>
          <h1 style={{ fontSize: 22, margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}><Repeat size={22} /> Reinvestment Requests</h1>
          <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 4 }}>
            Existing investors / KYC / customers who enquired again. Nothing was added to Leads — you decide which IRM follows up first.
          </div>
        </div>
        <button className="btn btn-ghost btn-sm" onClick={() => void load()} disabled={loading}>
          <RefreshCw size={14} /> Refresh
        </button>
      </div>

      <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
        {(['Pending', 'Assigned', 'Dismissed'] as Tab[]).map(t => (
          <button key={t} className={`btn btn-sm ${tab === t ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setTab(t)}>{t}</button>
        ))}
      </div>

      {notice && (
        <div role="status" onClick={() => setNotice(null)} style={{
          marginBottom: 12, padding: '10px 14px', borderRadius: 8, fontSize: 13, cursor: 'pointer',
          background: notice.ok ? 'rgba(16,185,129,0.12)' : 'rgba(239,68,68,0.12)',
          border: `1px solid ${notice.ok ? 'rgba(16,185,129,0.4)' : 'rgba(239,68,68,0.4)'}`,
        }}>{notice.text}</div>
      )}

      {loading && <div style={{ color: 'var(--text-secondary)' }}>Loading…</div>}
      {!loading && items.length === 0 && (
        <div style={{ ...card, textAlign: 'center', color: 'var(--text-secondary)' }}>
          {tab === 'Pending' ? 'No reinvestment requests waiting for you.' : `No ${tab.toLowerCase()} requests.`}
        </div>
      )}

      {items.map(r => {
        const prev = r.previousIrmId ? irmById.get(r.previousIrmId) : undefined;
        const prevGone = Boolean(r.previousIrmId) && !prev; // inactive / not in the active IRM list
        const prevUnavailable = prev?.unavailableReason || (prevGone ? 'IRM is no longer active' : null);
        const selected = chosenIrm(r);
        const selectedIsPrev = selected !== '' && selected === r.previousIrmId;
        const busy = busyId === r.id;
        return (
          <div key={r.id} style={card}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
              <div>
                <div style={{ fontSize: 16, fontWeight: 700 }}>{r.name}</div>
                <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 13, color: 'var(--text-secondary)', marginTop: 4 }}>
                  {r.phone && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><Phone size={13} />{r.phone}</span>}
                  {r.email && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><Mail size={13} />{r.email}</span>}
                  {r.city && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><MapPin size={13} />{r.city}</span>}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'flex-start' }}>
                <span style={chip}>{r.source}</span>
                <span style={chip}>{kindLabel(r.matchKind)}</span>
                <span style={chip}>matched by {r.matchedBy.join(' + ')}</span>
                {r.enquiryCount > 1 && <span style={{ ...chip, background: 'rgba(245,158,11,0.18)' }}>{r.enquiryCount} enquiries</span>}
              </div>
            </div>

            <div style={{ fontSize: 13, marginTop: 10, lineHeight: 1.5 }}>
              {r.investmentAmount && <div><strong>Amount:</strong> {r.investmentAmount}</div>}
              {r.message && <div style={{ whiteSpace: 'pre-wrap' }}><strong>Message:</strong> {r.message}</div>}
              <div style={{ color: 'var(--text-secondary)' }}>Last enquiry {fmt(r.lastEnquiryAt)}</div>
              <div style={{ marginTop: 4, display: 'flex', alignItems: 'center', gap: 6 }}>
                <UserIcon size={14} />
                <span><strong>Previous IRM:</strong> {r.previousIrmName || 'none on record'}</span>
                {prevUnavailable && (
                  <span style={{ color: '#d97706', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <AlertTriangle size={13} /> {prevUnavailable}
                  </span>
                )}
              </div>
            </div>

            {r.status === 'Pending' ? (
              <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--border-color, rgba(128,128,128,0.25))' }}>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <select
                    className="form-input"
                    style={{ minWidth: 260 }}
                    value={selected}
                    onChange={e => setPick({ ...pick, [r.id]: e.target.value ? Number(e.target.value) : 0 })}
                    disabled={busy}
                  >
                    <option value="">Choose an IRM…</option>
                    {irms.map(i => (
                      <option key={i.id} value={i.id} disabled={Boolean(i.unavailableReason)}>
                        {i.name}{i.id === r.previousIrmId ? ' (previous)' : ''} — {i.openLeads} leads, {i.pendingFollowups} follow-ups{i.unavailableReason ? ` — ${i.unavailableReason}` : ''}
                      </option>
                    ))}
                  </select>
                  {selected !== '' && !selectedIsPrev && r.previousIrmId && (
                    <label style={{ fontSize: 13, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <input
                        type="checkbox"
                        checked={transfer[r.id] ?? Boolean(prevUnavailable)}
                        onChange={e => setTransfer({ ...transfer, [r.id]: e.target.checked })}
                      />
                      Move this investor to them permanently
                    </label>
                  )}
                </div>
                <input
                  className="form-input"
                  style={{ marginTop: 8, width: '100%' }}
                  placeholder="Note for the IRM (optional)"
                  maxLength={500}
                  value={note[r.id] ?? ''}
                  onChange={e => setNote({ ...note, [r.id]: e.target.value })}
                  disabled={busy}
                />
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
                  <button
                    className="btn btn-primary btn-sm"
                    disabled={busy || selected === ''}
                    onClick={() => run(r, () => reinvestmentService.assign(
                      r.id, Number(selected),
                      Boolean(!selectedIsPrev && r.previousIrmId && (transfer[r.id] ?? Boolean(prevUnavailable))),
                      note[r.id]?.trim() || undefined))}
                  >
                    {busy ? 'Working…' : 'Assign first follow-up'}
                  </button>
                  <button
                    className="btn btn-ghost btn-sm"
                    disabled={busy}
                    title="The automatic match was wrong. Creates a normal lead you can assign as usual."
                    onClick={() => { if (window.confirm('Create a normal lead for this person instead?')) void run(r, () => reinvestmentService.notAMatch(r.id, note[r.id]?.trim() || undefined)); }}
                  >
                    Not a match → new lead
                  </button>
                  <button
                    className="btn btn-ghost btn-sm"
                    disabled={busy}
                    onClick={() => { if (window.confirm('Dismiss this request without any action?')) void run(r, () => reinvestmentService.dismiss(r.id, note[r.id]?.trim() || undefined)); }}
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            ) : (
              <div style={{ marginTop: 10, fontSize: 13, color: 'var(--text-secondary)' }}>
                {r.status === 'Assigned' ? `Assigned to ${nameOf(r.assignedIrmId) ?? 'an IRM'}` : 'Dismissed'} · {fmt(r.decidedAt)}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};

export default ReinvestmentRequestsPage;
