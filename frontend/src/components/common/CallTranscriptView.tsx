import React, { useEffect, useRef, useState } from 'react';
import { apiClient } from '../../services/apiClient';

interface Props {
  callId: string | number;
  twilioCallSid?: string;
  /** Set for calls with a recording but no Twilio SID (Callyzer phone calls); the backend transcribes those too. */
  recordingUrl?: string;
  transcription?: string;
}

type TState = { status: 'idle' | 'loading' | 'processing' | 'completed' | 'unavailable' | 'no_recording' | 'failed' | 'error'; text?: string; message?: string };

/** Shows a call transcript. When none is stored yet, fetches it from Twilio Voice Intelligence on request (starts it if needed). */
export const CallTranscriptView: React.FC<Props> = ({ callId, twilioCallSid, recordingUrl, transcription }) => {
  const [st, setSt] = useState<TState>({ status: 'idle' });
  const timer = useRef<number | undefined>(undefined);
  const numericId = parseInt(String(callId).replace(/\D/g, ''), 10);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const fetchOnce = async () => {
    try {
      const res: any = await apiClient.get(`/voice/recordings/${numericId}/transcript`);
      const d = res?.status ? res : res?.data;
      const next: TState = { status: d?.status || 'error', text: d?.text, message: d?.message };
      setSt(next);
      if (next.status === 'processing') timer.current = window.setTimeout(fetchOnce, 8000);
    } catch {
      setSt({ status: 'error', message: 'Could not load the transcript.' });
    }
  };

  const start = () => { setSt({ status: 'loading' }); void fetchOnce(); };

  const text = transcription || st.text;
  if (text) return <span style={{ display: 'block', whiteSpace: 'pre-wrap', fontSize: 13, lineHeight: 1.6 }}>{text}</span>;
  if (!numericId || (!twilioCallSid && !recordingUrl)) return <span style={{ fontSize: 12 }}>No transcript for this call.</span>;

  return (
    <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, flexWrap: 'wrap' }}>
      {(st.status === 'idle' || st.status === 'error' || st.status === 'failed') && (
        <button type="button" className="btn btn-secondary btn-sm" onClick={start}>Get transcript</button>
      )}
      {(st.status === 'loading' || st.status === 'processing') && <span>Transcribing… this can take a minute.</span>}
      {st.status === 'no_recording' && <span>No recording yet, so nothing to transcribe.</span>}
      {st.status === 'unavailable' && <span>Transcripts are not enabled on this server.</span>}
      {(st.status === 'error' || st.status === 'failed') && <span style={{ color: '#b91c1c' }}>{st.message}</span>}
    </span>
  );
};
