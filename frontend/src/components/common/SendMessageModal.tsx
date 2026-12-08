import React, { useEffect, useState } from 'react';
import { MessageCircle, MessageSquareText, Send } from 'lucide-react';
import { Modal } from './Modal';
import { useAuth } from '../../context/AuthContext';
import { toast } from '../../context/ToastContext';
import { messagingService, type MessageChannel, type MessagingStatus, type SentMessage } from '../../services/messagingService';

export interface MessageContact {
  name: string;
  phone: string;
  leadId?: number;
  customerId?: number;
}

interface Props {
  isOpen: boolean;
  onClose: () => void;
  contact: MessageContact | null;
}

const MAX_LEN = 1000;

const fmt = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });

/** Send an SMS or WhatsApp message (through Twilio) to a lead / customer, and see what was sent before. */
export const SendMessageModal: React.FC<Props> = ({ isOpen, onClose, contact }) => {
  const { user, tenant } = useAuth();
  const [channel, setChannel] = useState<MessageChannel>('sms');
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState<MessagingStatus | null>(null);
  const [history, setHistory] = useState<SentMessage[]>([]);

  const loadHistory = async () => {
    if (!contact || (!contact.leadId && !contact.customerId)) { setHistory([]); return; }
    setHistory(await messagingService.getHistory({ leadId: contact.leadId, customerId: contact.customerId }, 10));
  };

  useEffect(() => {
    if (!isOpen || !contact) return;
    setChannel('sms'); setBody(''); setError('');
    messagingService.getStatus().then(setStatus);
    void loadHistory();
  }, [isOpen, contact?.phone, contact?.leadId, contact?.customerId]);

  const company = tenant?.name || 'our team';
  const templates = contact ? [
    { label: 'Introduction', text: `Hello ${contact.name}, this is ${user?.name || 'your agent'} from ${company}. Thank you for your interest. When would be a good time to talk?` },
    { label: 'Site visit reminder', text: `Hello ${contact.name}, a reminder about your site visit with ${company}. Please let me know if you need to reschedule.` },
    { label: 'Follow-up', text: `Hello ${contact.name}, following up on our conversation. Please let me know if you have any questions or would like to proceed.` },
  ] : [];

  const configured = channel === 'whatsapp' ? status?.whatsAppConfigured : status?.smsConfigured;

  const send = async () => {
    if (!contact) return;
    setError('');
    if (!body.trim()) { setError('Write a message first.'); return; }
    setSending(true);
    const res = await messagingService.send({ to: contact.phone, body: body.trim(), channel, leadId: contact.leadId, customerId: contact.customerId });
    setSending(false);
    if (!res.success) { setError(res.message || 'The message could not be sent.'); void loadHistory(); return; }
    toast.success(res.message || 'Message sent.');
    setBody('');
    await loadHistory();
  };

  const tabStyle = (active: boolean): React.CSSProperties => ({ display: 'inline-flex', alignItems: 'center', gap: 6, justifyContent: 'center', flex: 1 });

  return (
    <Modal
      isOpen={isOpen && !!contact}
      onClose={onClose}
      title={`Message ${contact?.name ?? ''}`}
      subtitle={contact?.phone}
      maxWidth={560}
      zIndex={1100}
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose}>Close</button>
          <button type="button" className="btn btn-primary" onClick={send} disabled={sending || !body.trim() || configured === false}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Send size={14} /> {sending ? 'Sending…' : channel === 'whatsapp' ? 'Send on WhatsApp' : 'Send SMS'}
          </button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" className={`btn btn-sm ${channel === 'sms' ? 'btn-primary' : 'btn-secondary'}`} style={tabStyle(channel === 'sms')} onClick={() => setChannel('sms')}>
            <MessageSquareText size={14} /> SMS
          </button>
          <button type="button" className={`btn btn-sm ${channel === 'whatsapp' ? 'btn-primary' : 'btn-secondary'}`} style={tabStyle(channel === 'whatsapp')} onClick={() => setChannel('whatsapp')}>
            <MessageCircle size={14} /> WhatsApp
          </button>
        </div>

        {configured === false && (
          <div role="alert" style={{ fontSize: 12.5, color: '#b45309' }}>Twilio is not configured for {channel === 'whatsapp' ? 'WhatsApp' : 'SMS'} on this server yet.</div>
        )}
        {channel === 'whatsapp' && status?.whatsAppSandbox && (
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', background: 'rgba(245,158,11,0.10)', borderRadius: 8, padding: '8px 10px' }}>
            WhatsApp is running on Twilio's <strong>sandbox</strong>: the customer must first send the sandbox join code to the Twilio WhatsApp number from their phone, otherwise the message is refused. Ask your admin to connect an approved WhatsApp sender for production use.
          </div>
        )}

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {templates.map(t => (
            <button key={t.label} type="button" className="btn btn-ghost btn-sm" onClick={() => setBody(t.text)}>{t.label}</button>
          ))}
        </div>

        <div className="form-group" style={{ margin: 0 }}>
          <textarea
            className="form-textarea"
            rows={5}
            maxLength={MAX_LEN}
            value={body}
            onChange={e => setBody(e.target.value)}
            placeholder="Type your message…"
            aria-label="Message"
          />
          <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', textAlign: 'right' }}>{body.length}/{MAX_LEN}</div>
        </div>
        {error && <div role="alert" style={{ color: '#b91c1c', fontSize: 13 }}>{error}</div>}

        {history.length > 0 && (
          <div>
            <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>Sent to this contact</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 190, overflow: 'auto' }}>
              {history.map(m => (
                <div key={m.id} style={{ border: '1px solid var(--border-base, #e2e8f0)', borderRadius: 8, padding: '6px 10px', fontSize: 12.5 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, color: 'var(--text-secondary)', fontSize: 11.5 }}>
                    <span>{m.channel === 'whatsapp' ? 'WhatsApp' : 'SMS'} · {m.sentByName || '—'} · {fmt(m.createdAt)}</span>
                    <span style={{ fontWeight: 700, color: m.status === 'failed' ? '#b91c1c' : '#047857' }}>{m.status}</span>
                  </div>
                  <div style={{ whiteSpace: 'pre-wrap' }}>{m.body}</div>
                  {m.status === 'failed' && m.errorMessage && <div style={{ color: '#b91c1c', fontSize: 11.5 }}>{m.errorMessage}</div>}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
};
