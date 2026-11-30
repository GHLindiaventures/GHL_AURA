import React, { useEffect, useState } from 'react';
import { MessageCircle, Mail, FileText } from 'lucide-react';
import { documentPackService, type PackDocument } from '../../services/documentPackService';
import { toast } from '../../context/ToastContext';

interface HoldShareDocumentsProps {
  plotId: string | number;
  plotNumber: string;
  projectName?: string;
  leadId?: string | number | null;
  recipientName: string;
  recipientPhone: string;
  recipientEmail?: string;
  /** Email the documents (as attachments) automatically when the hold is confirmed. */
  emailOnConfirm: boolean;
  onEmailOnConfirmChange: (value: boolean) => void;
}

const toWhatsAppNumber = (phone: string) => {
  const digits = (phone || '').replace(/\D/g, '');
  return digits.length === 10 ? `91${digits}` : digits;
};

const fileNameFor = (d: PackDocument, blobType: string) => {
  const fromUrl = (d.fileUrl || '').split('?')[0].split('.').pop() || '';
  const ext = fromUrl && fromUrl.length <= 5 ? `.${fromUrl}` : blobType.includes('pdf') ? '.pdf' : '';
  const base = d.name.replace(/[\\/:*?"<>|]/g, '').trim() || 'document';
  return base.toLowerCase().endsWith(ext.toLowerCase()) ? base : `${base}${ext}`;
};

/** Absolute URL of an uploaded file: the stored path is relative to the API host. */
const fileHref = (url: string) => (/^https?:\/\//i.test(url) ? url : `${window.location.origin}${url.startsWith('/') ? '' : '/'}${url}`);

/**
 * Inside the hold form: the uploaded legal documents go to the lead AS FILES, not as a link.
 *  - Email: the server emails the documents as attachments (with the cost sheet in the mail).
 *  - WhatsApp: the files are handed to WhatsApp through the device share sheet; where the browser
 *    cannot share files, they are downloaded and the chat opens so they can be attached.
 */
export const HoldShareDocuments: React.FC<HoldShareDocumentsProps> = ({
  plotId, plotNumber, projectName, leadId, recipientName, recipientPhone, recipientEmail, emailOnConfirm, onEmailOnConfirmChange,
}) => {
  const [docs, setDocs] = useState<PackDocument[] | null>(null);
  const [busy, setBusy] = useState<'email' | 'whatsapp' | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setDocs(null);
    documentPackService.getPackDocuments(plotId).then(d => { if (!cancelled) setDocs(d); }).catch(() => { if (!cancelled) setDocs([]); });
    return () => { cancelled = true; };
  }, [plotId]);

  const needLead = () => {
    if (!recipientName.trim() || !recipientPhone.trim()) { setError('Select the lead first, so their name and phone are filled in.'); return true; }
    return false;
  };

  const sendEmail = async () => {
    setError('');
    if (needLead()) return;
    if (!(recipientEmail || '').trim()) { setError('This lead has no email address.'); return; }
    setBusy('email');
    try {
      const r = await documentPackService.sendDocumentsByEmail({
        plotId: Number(plotId),
        leadId: leadId ? Number(leadId) : undefined,
        recipientName: recipientName.trim(),
        recipientPhone: recipientPhone.trim(),
        recipientEmail: (recipientEmail || '').trim(),
        includeCostSheet: true,
      });
      toast.success(`Emailed ${r.attachedCount} document${r.attachedCount === 1 ? '' : 's'} to ${r.sentTo}.`);
      if (r.skippedNames.length > 0) toast.error(`Not attached: ${r.skippedNames.join(', ')}`);
    } catch (err: any) {
      setError(err?.message || 'Could not email the documents.');
    } finally {
      setBusy(null);
    }
  };

  const sendWhatsApp = async () => {
    setError('');
    if (needLead()) return;
    const list = (docs ?? []).filter(d => d.fileUrl);
    if (list.length === 0) { setError('No documents are uploaded for this project / plot yet.'); return; }
    setBusy('whatsapp');
    try {
      const files: File[] = [];
      for (const d of list) {
        const res = await fetch(fileHref(d.fileUrl as string));
        if (!res.ok) continue;
        const blob = await res.blob();
        files.push(new File([blob], fileNameFor(d, blob.type), { type: blob.type || 'application/octet-stream' }));
      }
      if (files.length === 0) { setError('The uploaded files could not be read.'); return; }

      const text = `Hello ${recipientName.trim() || 'Sir/Madam'}, the legal documents for ${plotNumber}${projectName ? ` at ${projectName}` : ''} are attached for your verification. — Jamin Bazaar`;
      const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
      if (nav.canShare && nav.canShare({ files }) && nav.share) {
        // Choose WhatsApp in the share sheet; the files travel as real attachments.
        await nav.share({ files, text, title: `Documents — ${plotNumber}` });
        toast.success('Documents shared.');
      } else {
        // The browser cannot hand files to WhatsApp: download them, then open the chat to attach them.
        for (const f of files) {
          const a = document.createElement('a');
          a.href = URL.createObjectURL(f);
          a.download = f.name;
          document.body.appendChild(a);
          a.click();
          a.remove();
        }
        window.open(`https://wa.me/${toWhatsAppNumber(recipientPhone)}?text=${encodeURIComponent(text)}`, '_blank');
        toast.success(`${files.length} file${files.length === 1 ? '' : 's'} downloaded — attach them in the WhatsApp chat.`);
      }
    } catch (err: any) {
      if (err?.name !== 'AbortError') setError(err?.message || 'Could not share the documents.');
    } finally {
      setBusy(null);
    }
  };

  const count = docs?.length;
  const btn: React.CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: 6, justifyContent: 'center' };

  return (
    <div style={{ border: '1px solid var(--border-base, #e2e8f0)', borderRadius: 10, padding: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: 13.5, marginBottom: 4 }}>
        <FileText size={15} color="var(--primary-600)" /> Send the uploaded documents to this lead
      </div>
      <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 10 }}>
        {docs === null
          ? 'Checking the uploaded documents…'
          : count === 0
            ? 'No legal documents are uploaded for this project / plot yet. Upload them from the plot details first.'
            : `${count} uploaded document${count === 1 ? '' : 's'} will be sent as files (not as a link).`}
      </div>

      <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: 13, cursor: 'pointer', marginBottom: 10 }}>
        <input type="checkbox" checked={emailOnConfirm} onChange={e => onEmailOnConfirmChange(e.target.checked)} style={{ marginTop: 2 }} />
        <span>
          <strong>Email the documents when I confirm the hold</strong>
          <span style={{ display: 'block', fontSize: 12, color: 'var(--text-secondary)' }}>
            Sent as attachments to {recipientEmail ? recipientEmail : 'the lead\'s email'} together with the cost sheet.
          </span>
        </span>
      </label>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-secondary btn-sm" style={btn} onClick={sendEmail} disabled={!!busy}>
          <Mail size={14} /> {busy === 'email' ? 'Sending…' : 'Email documents now'}
        </button>
        <button type="button" className="btn btn-primary btn-sm" style={btn} onClick={sendWhatsApp} disabled={!!busy}>
          <MessageCircle size={14} /> {busy === 'whatsapp' ? 'Preparing…' : 'WhatsApp documents'}
        </button>
      </div>
      {error && <div role="alert" style={{ marginTop: 8, fontSize: 12.5, color: '#b91c1c' }}>{error}</div>}
    </div>
  );
};
