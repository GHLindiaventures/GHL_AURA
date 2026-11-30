import React, { useEffect, useState } from 'react';
import { Volume2 } from 'lucide-react';
import { getAuthToken } from '../../utils/authHeaders';

interface Props {
  callId: string | number;
  twilioCallSid?: string;
  recordingUrl?: string;
  style?: React.CSSProperties;
}

const API_BASE_URL = import.meta.env.VITE_API_URL || '/api';

/**
 * Plays a Twilio call recording. The audio is streamed through the backend (which holds the Twilio credentials),
 * so it is fetched with the user's token and played from a local blob.
 */
export const CallRecordingPlayer: React.FC<Props> = ({ callId, twilioCallSid, recordingUrl, style }) => {
  const [src, setSrc] = useState<string | null>(null);
  const [state, setState] = useState<'idle' | 'loading' | 'missing' | 'error'>('idle');

  useEffect(() => () => { if (src) URL.revokeObjectURL(src); }, [src]);

  const numericId = parseInt(String(callId).replace(/\D/g, ''), 10);
  const playable = recordingUrl && !recordingUrl.startsWith('recording:') ? recordingUrl : null;

  if (playable) return <audio controls src={playable} style={{ width: '100%', height: 36, ...style }} />;
  if (!numericId || (!twilioCallSid && !recordingUrl)) return null;

  const load = async () => {
    setState('loading');
    try {
      const token = getAuthToken();
      const res = await fetch(`${API_BASE_URL}/voice/recordings/${numericId}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (res.status === 404) { setState('missing'); return; }
      if (!res.ok) { setState('error'); return; }
      setSrc(URL.createObjectURL(await res.blob()));
      setState('idle');
    } catch {
      setState('error');
    }
  };

  if (src) return <audio controls autoPlay src={src} style={{ width: '100%', height: 36, ...style }} />;
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, ...style }}>
      <button type="button" className="btn btn-secondary btn-sm" onClick={load} disabled={state === 'loading'} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
        <Volume2 size={12} /> {state === 'loading' ? 'Loading…' : 'Play recording'}
      </button>
      {state === 'missing' && <span style={{ color: 'var(--text-muted)' }}>No recording for this call (it may still be processing).</span>}
      {state === 'error' && <span style={{ color: '#b91c1c' }}>Could not load the recording.</span>}
    </div>
  );
};
