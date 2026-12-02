import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import { CallDisposition, CallRecord, Lead, Customer, Deal, Followup } from '../types';
import {
  logCall as apiLogCall,
  saveLead as apiSaveLead,
  saveCustomer as apiSaveCustomer,
  saveFollowup as apiSaveFollowup,
  getFollowups as apiGetFollowups,
  saveDeal as apiSaveDeal,
  getDeals as apiGetDeals,
  getLeads as apiGetLeads,
  getCustomers as apiGetCustomers,
  transitionFollowupToKyc,
  unblockOtherRecord,
} from '../services/ghlApiService';
import { storageService } from '../services/storageService';
import { callPolicyService, CompanyCallPolicy } from '../services/callPolicyService';
import { apiClient } from '../services/apiClient';
import { useAuth } from './AuthContext';
import { twilioVoiceService } from '../services/twilioVoiceService';
import { canPlaceCalls } from '../utils/agentRoleUtils';
import { Call } from '@twilio/voice-sdk';

export type AgentAvailability = 'Available' | 'Busy' | 'Offline';
export type CallStatus = 'idle' | 'ringing' | 'connected' | 'ended' | 'simulated' | 'error' | 'unavailable';

interface MatchedRecord {
  type: 'lead' | 'customer' | 'unknown';
  id?: string;
  name?: string;
  meta?: string;
}

interface ActiveCall {
  id: string;
  contactName: string;
  contactPhone: string;
  direction: 'inbound' | 'outbound';
  status: CallStatus;
  duration: number;
  isMuted: boolean;
  isOnHold: boolean;
  quickNotes: string;
  matchedRecord?: MatchedRecord;
  // view-mode fields
  isExpanded: boolean;
  isVideoMode: boolean;
  // Google Meet integration
  meetingLink: string | null;
  // Follow-up task linkage — set when the call is initiated from a scheduled follow-up task.
  // The disposition modal uses this to restrict available Call Outcome options.
  sourceFollowupId?: string;
  callModule?: string;
  isFromOther?: boolean;
  customerId?: string;
  leadId?: string;
  isSimulated?: boolean;
  providerStatus?: string;
  twilioCallSid?: string;
  wasConnected?: boolean;
  errorMessage?: string;
}

/**
 * Creates a lead from a call, but a "this contact already exists" answer from the server is not a failure of the
 * call wrap-up: the call record is already saved, so just carry on with the existing lead.
 */
const saveLeadIgnoringDuplicate = async (lead: Lead) => {
  try {
    return await apiSaveLead(lead);
  } catch (e: any) {
    const errs: unknown = e?.errors;
    const isDuplicate = Array.isArray(errs) && errs.some(x => typeof x === 'string' && x.startsWith('DUPLICATE'));
    if (isDuplicate) {
      console.warn('[CallContext] Contact already exists, not creating a duplicate lead:', e?.message);
      return undefined;
    }
    throw e;
  }
};

interface CallContextType {
  availability: AgentAvailability;
  setAvailability: (status: AgentAvailability) => void;
  activeCall: ActiveCall | null;
  showDispositionModal: boolean;
  lastCallRecord: ActiveCall | null;
  initiateCall: (
    name: string,
    phone: string,
    recordType?: 'lead' | 'customer',
    recordId?: string,
    sourceFollowupId?: string,
    callModule?: string,
    isFromOther?: boolean
  ) => void;
  simulateIncomingCall: (name?: string, phone?: string) => void;
  acceptCall: () => void;
  rejectCall: () => void;
  canDeclineCall: boolean;
  endCall: (skipDisposition?: boolean | unknown) => void;
  toggleMute: () => void;
  toggleHold: () => void;
  toggleExpanded: () => void;
  toggleVideoMode: () => void;
  setMeetingLink: (link: string | null) => void;
  setQuickNotes: (notes: string) => void;
  saveDisposition: (
    disposition: CallDisposition,
    notes: string,
    scheduleFollowup?: { scheduledAt: string; priority: 'Low' | 'Medium' | 'High'; notes: string },
    reason?: string
  ) => void;
  skipDispositionWithReason: (reason: string, notes?: string) => Promise<void>;
  closeDispositionModal: () => void;
}

const CallContext = createContext<CallContextType | undefined>(undefined);

function getCallPreferences() {
  try {
    const raw = localStorage.getItem('nexus_call_prefs') || localStorage.getItem('nexus_call_preferences');
    return raw
      ? JSON.parse(raw)
      : { soundEnabled: true, desktopNotifEnabled: false, autoBusyEnabled: true, defaultFollowupTime: '11:00' };
  } catch {
    return { soundEnabled: true, desktopNotifEnabled: false, autoBusyEnabled: true, defaultFollowupTime: '11:00' };
  }
}

export const CallProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, tenant, requiredAccountAction } = useAuth();
  const [availability, setAvailability] = useState<AgentAvailability>('Available');
  const [activeCall, setActiveCall] = useState<ActiveCall | null>(null);
  const [lastCallRecord, setLastCallRecord] = useState<ActiveCall | null>(null);
  const [showDispositionModal, setShowDispositionModal] = useState(false);
  const [leads, setLeads] = useState<Lead[]>([]);
  const [callPolicy, setCallPolicy] = useState<CompanyCallPolicy>({
    allowSalesExecutiveDecline: true,
    allowIrmDecline: true,
  });

  useEffect(() => {
    if (!user?.id || requiredAccountAction) return;
    callPolicyService.getPolicy().then(setCallPolicy).catch(() => {});
    const onPolicyUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent<CompanyCallPolicy>).detail;
      if (detail) setCallPolicy(detail);
    };
    window.addEventListener('nexus_call_policy_updated', onPolicyUpdated);
    return () => window.removeEventListener('nexus_call_policy_updated', onPolicyUpdated);
  }, [user?.id, requiredAccountAction]);

  const roleCode = (user?.role?.code || '').toLowerCase();
  const canDeclineCall =
    roleCode === 'sales_executive'
      ? callPolicy.allowSalesExecutiveDecline
      : roleCode === 'irm'
      ? callPolicy.allowIrmDecline
      : true;

  const timerRef = useRef<any>(null);
  const twilioCallRef = useRef<Call | null>(null);

  // Sync leads for incoming call lookup
  useEffect(() => {
    if (requiredAccountAction) return;
    const fetchLeads = () => {
      if (tenant?.id && !requiredAccountAction) {
        apiGetLeads(tenant.id).then(setLeads).catch(console.error);
      }
    };
    fetchLeads();
    window.addEventListener('nexus_storage_updated', fetchLeads);
    return () => {
      window.removeEventListener('nexus_storage_updated', fetchLeads);
    };
  }, [tenant?.id, requiredAccountAction]);

  // Register Twilio Voice device and incoming call listener
  useEffect(() => {
    if (!requiredAccountAction && user?.id && canPlaceCalls(user)) {
      twilioVoiceService.initializeDevice().catch(err => {
        console.warn('[CallContext] Twilio Voice initialization notice:', err?.message || err);
      });

      const unsubIncoming = twilioVoiceService.onIncomingCall((incomingCall: Call) => {
        if (availability === 'Offline' || availability === 'Busy') {
          try { incomingCall.reject(); } catch {}
          return;
        }

        twilioCallRef.current = incomingCall;
        const phone = incomingCall.parameters.From || 'Unknown';
        const sid = incomingCall.parameters.CallSid;

        const matchedLead = leads.find(l => l.phone.includes(phone.slice(-5)) || l.name.toLowerCase().includes(phone.toLowerCase()));

        const newCall: ActiveCall = {
          id: `call-${Date.now()}`,
          contactName: matchedLead ? matchedLead.name : (incomingCall.parameters.From || 'Incoming Caller'),
          contactPhone: phone,
          direction: 'inbound',
          status: 'ringing',
          isSimulated: false,
          twilioCallSid: sid,
          providerStatus: 'Incoming Twilio Voice Call',
          duration: 0,
          isMuted: false,
          isOnHold: false,
          quickNotes: '',
          matchedRecord: matchedLead
            ? { type: 'lead', id: matchedLead.id, name: matchedLead.name, meta: `Lead • Priority: ${matchedLead.priority}` }
            : { type: 'unknown', name: 'Unknown Caller', meta: 'Unregistered Number' },
          isExpanded: true,
          isVideoMode: false,
          meetingLink: null,
        };
        setActiveCall(newCall);

        incomingCall.on('accept', () => {
          setActiveCall(prev => (prev ? {
            ...prev,
            status: 'connected',
            isSimulated: false,
            twilioCallSid: incomingCall.parameters.CallSid || prev.twilioCallSid,
            providerStatus: 'Twilio Call Connected',
          } : null));
        });

        const handleEnded = () => {
          setActiveCall(prev => {
            if (prev) {
              const finished: ActiveCall = {
                ...prev,
                status: 'ended',
                twilioCallSid: incomingCall.parameters.CallSid || prev.twilioCallSid,
                duration: prev.status === 'connected' ? prev.duration : 0,
              wasConnected: prev.status === 'connected',
              };
              setLastCallRecord(finished);
              setShowDispositionModal(true);
            }
            return null;
          });
          twilioCallRef.current = null;
        };

        incomingCall.on('disconnect', handleEnded);
        incomingCall.on('cancel', handleEnded);
        incomingCall.on('reject', handleEnded);
        incomingCall.on('error', (twErr: any) => {
          console.error('[Twilio] Incoming call error:', twErr);
          handleEnded();
        });

        const prefs = getCallPreferences();
        if (prefs.soundEnabled) {
          try {
            const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
            if (AudioCtx) {
              const ctx = new AudioCtx();
              const osc = ctx.createOscillator();
              osc.frequency.value = 880;
              osc.type = 'sine';
              osc.connect(ctx.destination);
              osc.start();
              osc.stop(ctx.currentTime + 0.3);
            }
          } catch {}
        }
        if (prefs.desktopNotifEnabled && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          try {
            new Notification('Incoming Twilio Call', { body: `${newCall.contactName} — ${newCall.contactPhone}` });
          } catch {}
        }
        if (prefs.autoBusyEnabled) {
          setAvailability('Busy');
        }
      });

      return () => {
        unsubIncoming();
      };
    }
  }, [user?.id, user?.role?.code, availability, leads]);

  // Timer for connected or simulated active calls
  useEffect(() => {
    if (activeCall && (activeCall.status === 'connected' || activeCall.status === 'simulated')) {
      timerRef.current = setInterval(() => {
        setActiveCall(prev => (prev ? { ...prev, duration: prev.duration + 1 } : null));
      }, 1000);
    } else {
      if (timerRef.current) clearInterval(timerRef.current);
    }
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [activeCall?.status]);

  const initiateCall = async (
    name: string,
    phone: string,
    recordType: 'lead' | 'customer' = 'lead',
    recordId?: string,
    sourceFollowupId?: string,
    callModule?: string,
    isFromOther?: boolean
  ) => {
    if (!canPlaceCalls(user)) {
      console.warn('[CallContext] Current user role is not permitted to initiate calls.');
      return;
    }

    const callId = `call-${Date.now()}`;
    const newCall: ActiveCall = {
      id: callId,
      contactName: name,
      contactPhone: phone,
      direction: 'outbound',
      status: 'ringing',
      isSimulated: false,
      providerStatus: 'Connecting to Twilio Voice...',
      duration: 0,
      isMuted: false,
      isOnHold: false,
      quickNotes: '',
      matchedRecord: {
        type: recordType,
        id: recordId,
        name: name,
        meta: recordType === 'lead' ? 'Active Inbound Lead' : 'Customer Account',
      },
      isExpanded: true,
      isVideoMode: false,
      meetingLink: null,
      sourceFollowupId,
      callModule,
      isFromOther,
    };
    setActiveCall(newCall);

    const prefs = getCallPreferences();
    if (prefs.autoBusyEnabled && availability === 'Available') {
      setAvailability('Busy');
    }

    try {
      const call = await twilioVoiceService.makeCall(phone);
      twilioCallRef.current = call;

      const sid = call.parameters.CallSid;
      if (sid) {
        setActiveCall(prev => (prev ? { ...prev, twilioCallSid: sid } : null));
      }

      call.on('ringing', () => {
        setActiveCall(prev => (prev ? { ...prev, status: 'ringing', providerStatus: 'Twilio: Ringing...' } : null));
      });

      call.on('accept', () => {
        const confirmedSid = call.parameters.CallSid || sid;
        setActiveCall(prev => (prev ? {
          ...prev,
          status: 'connected',
          isSimulated: false,
          twilioCallSid: confirmedSid,
          providerStatus: 'Twilio: Call Connected',
        } : null));
      });

      const handleCallEnded = () => {
        setActiveCall(prev => {
          if (prev) {
            const finished: ActiveCall = {
              ...prev,
              status: 'ended',
              twilioCallSid: call.parameters.CallSid || prev.twilioCallSid,
              duration: prev.status === 'connected' ? prev.duration : 0,
              wasConnected: prev.status === 'connected',
            };
            setLastCallRecord(finished);
            setShowDispositionModal(true);
          }
          return null;
        });
        twilioCallRef.current = null;
      };

      call.on('disconnect', handleCallEnded);
      call.on('cancel', handleCallEnded);
      call.on('reject', handleCallEnded);
      call.on('error', (twErr: any) => {
        console.error('[TwilioCall] Call error:', twErr);
        const errMsg = twErr?.message || 'Call failed';
        setActiveCall(prev => (prev ? {
          ...prev,
          status: 'error',
          providerStatus: `Twilio Error: ${errMsg}`,
          errorMessage: errMsg,
        } : null));
      });

      call.on('mute', (isMuted: boolean) => {
        setActiveCall(prev => (prev ? { ...prev, isMuted } : null));
      });
    } catch (err: any) {
      console.warn('[TwilioCall] Outbound telephony trunk offline, activating simulated outbound call:', err);
      setActiveCall(prev => (prev ? {
        ...prev,
        status: 'simulated',
        isSimulated: true,
        providerStatus: 'Simulated Outbound Call (Telephony Carrier Offline)',
      } : null));
    }
  };

  const simulateIncomingCall = (name = 'Kishore Varma', phone = '+91 98860 77112') => {
    if (!canPlaceCalls(user) || availability === 'Offline' || availability === 'Busy') {
      return;
    }

    // Check if phone matches any existing lead
    const matchedLead = leads.find(l => l.phone.includes(phone.slice(-5)) || l.name.toLowerCase().includes(name.toLowerCase()));

    const newCall: ActiveCall = {
      id: `call-${Date.now()}`,
      contactName: matchedLead ? matchedLead.name : name,
      contactPhone: matchedLead ? matchedLead.phone : phone,
      direction: 'inbound',
      status: 'ringing',
      isSimulated: true,
      providerStatus: 'Simulated Incoming Call (Carrier Offline)',
      duration: 0,
      isMuted: false,
      isOnHold: false,
      quickNotes: '',
      matchedRecord: matchedLead
        ? { type: 'lead', id: matchedLead.id, name: matchedLead.name, meta: `Lead • Priority: ${matchedLead.priority}` }
        : { type: 'unknown', name: 'Unknown Caller', meta: 'Unregistered Number' },
      isExpanded: true,
      isVideoMode: false,
      meetingLink: null,
    };
    setActiveCall(newCall);
    const prefs = getCallPreferences();
    if (prefs.soundEnabled) {
      try {
        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          const osc = ctx.createOscillator();
          osc.frequency.value = 880;
          osc.type = 'sine';
          osc.connect(ctx.destination);
          osc.start();
          osc.stop(ctx.currentTime + 0.3);
        }
      } catch { /* audio not available */ }
    }
    if (prefs.desktopNotifEnabled && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try {
        new Notification('Incoming Call', { body: `${newCall.contactName} — ${newCall.contactPhone}` });
      } catch { /* notifications not available */ }
    }
    if (prefs.autoBusyEnabled) {
      setAvailability('Busy');
    }
  };

  const acceptCall = () => {
    if (twilioCallRef.current) {
      try {
        twilioCallRef.current.accept();
      } catch (err) {
        console.error('[TwilioCall] accept error:', err);
      }
    } else if (activeCall) {
      const status: CallStatus = activeCall.isSimulated ? 'simulated' : 'connected';
      setActiveCall({ 
        ...activeCall, 
        status, 
        duration: 0, 
        isExpanded: true, 
        isVideoMode: false, 
        meetingLink: null 
      });
    }
  };

  const rejectCall = () => {
    if (twilioCallRef.current) {
      try {
        twilioCallRef.current.reject();
      } catch (err) {
        console.error('[TwilioCall] reject error:', err);
      }
      twilioCallRef.current = null;
    }
    setActiveCall(null);
    setAvailability(prev => prev === 'Busy' ? 'Available' : prev);
  };

  const endCall = (skipDisposition?: boolean | unknown) => {
    if (twilioCallRef.current) {
      try {
        twilioCallRef.current.disconnect();
      } catch (err) {
        console.error('[TwilioCall] disconnect error:', err);
      }
      twilioCallRef.current = null;
    }
    if (activeCall) {
      const finishedCall: ActiveCall = { 
        ...activeCall, 
        status: 'ended' as CallStatus,
        duration: activeCall.duration || 0,
        isFromOther: activeCall.isFromOther,
      };
      setLastCallRecord(finishedCall);
      setActiveCall(null);
      if (skipDisposition === true) {
        setAvailability(prev => prev === 'Busy' ? 'Available' : prev);
      } else {
        setShowDispositionModal(true);
      }
    }
  };

  const toggleMute = () => {
    if (twilioCallRef.current) {
      const nextMute = !activeCall?.isMuted;
      try {
        twilioCallRef.current.mute(nextMute);
      } catch (err) {
        console.error('[TwilioCall] mute error:', err);
      }
      if (activeCall) {
        setActiveCall({ ...activeCall, isMuted: nextMute });
      }
    } else if (activeCall) {
      setActiveCall({ ...activeCall, isMuted: !activeCall.isMuted });
    }
  };

  const toggleHold = () => {
    if (activeCall) {
      setActiveCall({ ...activeCall, isOnHold: !activeCall.isOnHold });
    }
  };

  const toggleExpanded = () => {
    if (activeCall) {
      setActiveCall({ ...activeCall, isExpanded: !activeCall.isExpanded });
    }
  };

  const toggleVideoMode = () => {
    if (activeCall) {
      setActiveCall({ ...activeCall, isVideoMode: !activeCall.isVideoMode });
    }
  };

  const setMeetingLink = (link: string | null) => {
    if (activeCall) {
      setActiveCall({ ...activeCall, meetingLink: link });
    }
  };

  const setQuickNotes = (notes: string) => {
    if (activeCall) {
      setActiveCall({ ...activeCall, quickNotes: notes });
    }
  };

  const saveDisposition = async (
    disposition: CallDisposition,
    notes: string,
    scheduleFollowup?: { scheduledAt: string; priority: 'Low' | 'Medium' | 'High'; notes: string },
    reason?: string
  ) => {
    if (lastCallRecord && tenant && user) {
      const isRealConnected = !lastCallRecord.isSimulated && (lastCallRecord.status === 'connected' || !!lastCallRecord.wasConnected);
      const isSim = !isRealConnected;
      let finalNotes = notes || lastCallRecord.quickNotes || '';
      if (isSim && !finalNotes.includes('Simulated') && !finalNotes.includes('Not Connected')) {
        finalNotes = finalNotes 
          ? `[Provider Result: Call Not Connected (0s)]\n${finalNotes}` 
          : '[Provider Result: Call Not Connected (0s)]';
      }
      if (reason?.trim()) {
        finalNotes = finalNotes ? `${finalNotes}\n[Reason]: ${reason.trim()}` : `[Reason]: ${reason.trim()}`;
      }
      // Do not mark simulated or unconfirmed calls as connected or successful
      let effectiveDispo = disposition;
      if (isSim && (effectiveDispo === 'Interested' || effectiveDispo === 'Converted')) {
        effectiveDispo = 'No Response';
      }
      const rawLeadId = lastCallRecord.matchedRecord?.type === 'lead' ? lastCallRecord.matchedRecord.id : undefined;
      const rawCustomerId = lastCallRecord.matchedRecord?.type === 'customer' ? lastCallRecord.matchedRecord.id : undefined;

      const callRecord: CallRecord = {
        id: lastCallRecord.id,
        companyId: tenant.id,
        contactName: lastCallRecord.contactName,
        contactPhone: lastCallRecord.contactPhone,
        direction: lastCallRecord.direction,
        duration: isSim ? 0 : lastCallRecord.duration,
        agentId: user.id,
        agentName: user.name,
        disposition: effectiveDispo,
        timestamp: new Date().toISOString(),
        recordingUrl: undefined,
        transcription: undefined,
        notes: finalNotes || undefined,
        reason: reason || undefined,
        callModule: (user?.role?.code === 'irm' || (user as any)?.roleCode === 'irm') ? lastCallRecord.callModule : undefined,
        module: (user?.role?.code === 'irm' || (user as any)?.roleCode === 'irm') ? lastCallRecord.callModule : undefined,
        isFromOther: (user?.role?.code === 'irm' || (user as any)?.roleCode === 'irm') ? lastCallRecord.isFromOther : undefined,
        leadId: rawLeadId,
        customerId: rawCustomerId,
        twilioCallSid: lastCallRecord.twilioCallSid,
      };

      await apiLogCall(callRecord);

      // Locate matched lead if any
      const leadId = rawLeadId || null;
      const normalize = (p: string) => (p || '').replace(/\D/g, '').slice(-10);
      const callPhoneDigits = normalize(lastCallRecord.contactPhone);

      const storedLeads = storageService.getLeads();
      const combinedLeads = [...leads, ...storedLeads];

      let matchedLead = leadId
        ? combinedLeads.find((l: Lead) => String(l.id) === String(leadId))
        : undefined;

      if (!matchedLead && callPhoneDigits) {
        matchedLead = combinedLeads.find((l: Lead) => normalize(l.phone) === callPhoneDigits);
      }
      if (!matchedLead && !callPhoneDigits && lastCallRecord.contactName) {
        matchedLead = combinedLeads.find((l: Lead) => (l.name || '').trim().toLowerCase() === lastCallRecord.contactName.trim().toLowerCase());
      }
      if (!matchedLead && lastCallRecord.sourceFollowupId?.startsWith('flw-lead-')) {
        const synthLeadId = lastCallRecord.sourceFollowupId.replace('flw-lead-', '');
        matchedLead = combinedLeads.find((l: Lead) => String(l.id) === synthLeadId);
      }

      if (!matchedLead && leadId) {
        try {
          const numId = parseInt(String(leadId).replace(/\D/g, ''), 10);
          if (numId) {
            const res = await apiClient.get<any>(`/sales-executive/leads/${numId}`);
            if (res && res.success && res.data) {
              matchedLead = {
                id: String(res.data.id),
                companyId: String(res.data.companyId || tenant.id),
                name: res.data.name,
                phone: res.data.phone,
                email: res.data.email || '',
                location: res.data.location || '',
                source: res.data.source || 'Phone Call',
                status: res.data.status,
                priority: res.data.priority || 'Medium',
                assignedAgentId: res.data.assignedAgentId ? String(res.data.assignedAgentId) : '',
                assignedAgentName: res.data.assignedAgentName || '',
                createdAt: res.data.createdAt,
                notes: res.data.notes,
                nextFollowupDate: res.data.nextFollowupDate,
                customFields: res.data.customFields || {},
              };
            }
          }
        } catch (e) {
          console.warn('[CallContext] Could not fetch matched lead from API:', e);
        }
      }

      // Detect whether this call originated from Follow-ups or has a source follow-up
      const isCustomerContact = lastCallRecord.matchedRecord?.type === 'customer' || Boolean(rawCustomerId) || Boolean(lastCallRecord.customerId);
      const callMod = (lastCallRecord.callModule || '').toLowerCase();
      const isCallFromFollowup = callMod === 'follow_up' || Boolean(lastCallRecord.sourceFollowupId);
      const isCallFromKyc = callMod === 'kyc';
      const isCallFromOpportunities = callMod === 'opportunities';
      const isCallFromInvestor360 = callMod === 'investor_360';
      const isCallFromOther = callMod === 'other';
      const isIrmRole = user?.role?.code === 'irm' || (user as any)?.roleCode === 'irm';
      const isCallFromMyLeads = isIrmRole && (callMod === 'my_leads' || (!isCallFromFollowup && !isCallFromKyc && !isCallFromOpportunities && !isCallFromInvestor360 && !isCallFromOther && !isCustomerContact));

      // Locate matched deal / customer / investor if any
      const callTargetId = lastCallRecord.customerId || lastCallRecord.matchedRecord?.id;
      const dealsList = await apiGetDeals(tenant.id).catch(() => storageService.getDeals(tenant.id) || []);
      let matchedDeal = dealsList.find((d: Deal) =>
        (callTargetId && (String(d.id) === String(callTargetId) || String(d.customerId) === String(callTargetId))) ||
        (callPhoneDigits && d.phone && normalize(d.phone) === callPhoneDigits) ||
        (!callPhoneDigits && lastCallRecord.contactName && (d.customerName || '').trim().toLowerCase() === lastCallRecord.contactName.trim().toLowerCase())
      );

      const customersList = await apiGetCustomers(tenant.id).catch(() => storageService.getCustomers(tenant.id) || []);
      let matchedCustomer = customersList.find((c: Customer) =>
        (callTargetId && String(c.id) === String(callTargetId)) ||
        (callPhoneDigits && c.phone && normalize(c.phone) === callPhoneDigits) ||
        (!callPhoneDigits && lastCallRecord.contactName && (c.name || '').trim().toLowerCase() === lastCallRecord.contactName.trim().toLowerCase())
      );

      // Locate existing follow-up for this contact if any exists
      const followupsList = await apiGetFollowups(tenant.id).catch(() => storageService.getFollowups(tenant.id) || []);
      const existingFollowup =
        (lastCallRecord.sourceFollowupId ? followupsList.find(f => f.id === lastCallRecord.sourceFollowupId) : undefined) ||
        followupsList.find(f =>
          f.status === 'Pending' && (
            (f.contactId && (f.contactId === matchedLead?.id || (matchedDeal && f.contactId === matchedDeal.id) || f.contactId === lastCallRecord.matchedRecord?.id)) ||
            (callPhoneDigits && f.contactPhone && normalize(f.contactPhone) === callPhoneDigits)
          )
        );

      // 1. Interested -> Mark lead as Interested for IRM pickup.
      // NOTE: The backend status update is already handled by apiLogCall() above — the LogCall
      // endpoint updates lead.Status = 'Interested' using only CompanyId (no AssignedAgentId
      // restriction), so it works even when the lead is assigned to another agent.
      // We do NOT call apiSaveCustomer here — customer creation is the IRM team's responsibility
      // when they formally convert the lead. Doing it here triggers a duplicate-phone backend error.
      // We also skip apiSaveLead (PUT) for cross-agent leads since FindScopedLeadAsync restricts
      // sales executives to only their own leads.
      if (disposition === 'Interested') {
        if (matchedLead) {
          // Update local state so the UI reacts immediately (lead removed from active list)
          matchedLead.status = 'Interested';
          matchedLead.notes = `${matchedLead.notes ? matchedLead.notes + '\n\n' : ''}[${new Date().toLocaleDateString()}] ${tenant?.slug === 'jamin' ? 'Interested' : 'Interested - Handed over to IRM'}${notes ? `: ${notes}` : ''}`;
          if (!matchedLead.customFields) matchedLead.customFields = {};
          matchedLead.customFields.qualifiedByAgentName = user.name;
          matchedLead.customFields.qualifiedAt = new Date().toISOString();
          matchedLead.customFields.transferredToIrm = 'true';
          storageService.saveLead(matchedLead);

          // Attempt PUT on the lead only when it's the current exec's own lead (numeric backend ID).
          // For leads assigned to other agents this will silently fail — the LogCall above already
          // persisted the status change on the backend.
          const matchedNumId = parseInt(String(matchedLead.id).replace(/\D/g, ''), 10);
          if (matchedNumId > 0) {
            try {
              await apiSaveLead(matchedLead);
            } catch (e) {
              // Expected when lead belongs to another agent — LogCall already updated status.
              console.warn('[CallContext] apiSaveLead skipped for cross-agent lead (Interested):', e);
            }
          }
        }

        // If this call was associated with an existing follow-up, mark it completed!
        if (existingFollowup) {
          try {
            await apiSaveFollowup({
              ...existingFollowup,
              status: 'Completed',
              notes: `${existingFollowup.notes ? existingFollowup.notes + ' | ' : ''}${tenant?.slug === 'jamin' ? 'Interested' : 'Interested - Handed over to IRM'}`,
            });
          } catch (e) {
            console.warn('[CallContext] Failed to complete follow-up on Interested:', e);
          }
        }
      }

      // 2. Follow-up Required -> Move lead status to 'Follow-up Required'; update existing follow-up or create single new one
      else if (disposition === 'Follow-up Required') {
        const followupScheduledAt = scheduleFollowup?.scheduledAt || new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
        const followupPriority = scheduleFollowup?.priority || 'High';
        const followupNotes = scheduleFollowup?.notes || (notes ? `Follow-up required: ${notes}` : `Follow-up required from call with ${lastCallRecord.contactName}`);

        if (matchedLead) {
          // Setting status to 'Follow-up Required' reliably moves it out of My Leads to Follow-up
          matchedLead.status = 'Follow-up Required';
          matchedLead.nextFollowupDate = followupScheduledAt;
          if (isIrmRole) {
            matchedLead.assignedAgentId = user.id;
            matchedLead.assignedAgentName = user.name;
            matchedLead.assignedIrmId = user.id;
            matchedLead.assignedIrmName = user.name;
            if (!matchedLead.assignedByName) {
              matchedLead.assignedByName = 'Created by IRM';
            }
          }
          if (notes) {
            matchedLead.notes = `${matchedLead.notes ? matchedLead.notes + '\n\n' : ''}[${new Date().toLocaleDateString()}] Follow-up Required: ${notes}`;
          }
          await apiSaveLead(matchedLead).catch(err => {
            console.warn('[CallContext] apiSaveLead failed/skipped for lead (Follow-up Required):', err);
          });
          storageService.saveLead(matchedLead);
        } else if (leadId) {
          const numId = parseInt(String(leadId).replace(/\D/g, ''), 10);
          if (numId) {
            try {
              await apiClient.put(`/sales-executive/leads/${numId}`, {
                status: 'Follow-up Required',
                nextFollowupDate: followupScheduledAt,
                notes: notes ? `[${new Date().toLocaleDateString()}] Follow-up Required: ${notes}` : undefined
              });
            } catch (e) {
              console.warn('[CallContext] Failed to update lead status via PUT:', e);
            }
          }
        }

        // In-place update if existing follow-up found; otherwise create a single new follow-up
        if (existingFollowup) {
          await apiSaveFollowup({
            ...existingFollowup,
            scheduledAt: followupScheduledAt,
            priority: followupPriority,
            status: 'Pending',
            notes: followupNotes,
            assignedAgentId: isIrmRole ? user.id : (existingFollowup.assignedAgentId || user.id),
            assignedAgentName: isIrmRole ? user.name : (existingFollowup.assignedAgentName || user.name),
            assignedRole: isIrmRole ? 'irm' : existingFollowup.assignedRole,
            assignedByName: isIrmRole && (!existingFollowup.assignedByName || existingFollowup.assignedByName === 'Created by IRM') ? 'Created by IRM' : existingFollowup.assignedByName,
          });
        } else {
          await apiSaveFollowup({
            id: `flw-${Date.now()}`,
            companyId: tenant.id,
            contactId: matchedLead?.id || lastCallRecord.matchedRecord?.id || `contact-${Date.now()}`,
            contactName: lastCallRecord.contactName,
            contactPhone: lastCallRecord.contactPhone,
            contactEmail: (matchedLead as any)?.email || (lastCallRecord.matchedRecord as any)?.email || undefined,
            contactType: lastCallRecord.matchedRecord?.type === 'customer' ? 'customer' : 'lead',
            scheduledAt: followupScheduledAt,
            priority: followupPriority,
            status: 'Pending',
            notes: followupNotes,
            assignedAgentId: isIrmRole ? user.id : (matchedLead?.assignedAgentId || user.id),
            assignedAgentName: isIrmRole ? user.name : (matchedLead?.assignedAgentName || user.name),
            assignedRole: isIrmRole ? 'irm' : undefined,
            assignedById: matchedLead?.assignedById,
            assignedByName: isIrmRole && (!matchedLead?.assignedByName || matchedLead.assignedByName === 'Created by IRM') ? 'Created by IRM' : matchedLead?.assignedByName,
          });
        }
      }

      // 3. Call Back ->
      // If from KYC, Opportunities, or Investor 360: STAY in respective module, do not demote, do not create sales lead
      // If from Follow-ups: STAY in Follow-ups, reschedule existing follow-up in place (no duplicate!)
      // If from My Leads: STAY in My Leads, update lead status to Callback (no followup record created!)
      else if (disposition === 'Call Back') {
        const followupScheduledAt = scheduleFollowup?.scheduledAt || new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString();
        const followupPriority = scheduleFollowup?.priority || 'Medium';
        const cbNotes = scheduleFollowup?.notes || (notes ? `Call Back: ${notes}` : existingFollowup?.notes || `Callback scheduled for ${lastCallRecord.contactName}`);

        if (isCallFromKyc || isCallFromOpportunities || isCallFromInvestor360 || (isCustomerContact && !isCallFromFollowup && !isCallFromMyLeads && !isCallFromOther)) {
          // Contact is in KYC, Opportunities, or Investor 360.
          // CRITICAL: They must STAY in their current module! Do NOT create a separate sales lead or external follow-up task!
          if (existingFollowup) {
            await apiSaveFollowup({
              ...existingFollowup,
              scheduledAt: followupScheduledAt,
              priority: followupPriority,
              status: 'Pending',
              notes: cbNotes,
              assignedAgentId: isIrmRole ? user.id : (existingFollowup.assignedAgentId || user.id),
              assignedRole: isIrmRole ? 'irm' : existingFollowup.assignedRole,
            });
          } else if (scheduleFollowup) {
            await apiSaveFollowup({
              id: `flw-${Date.now()}`,
              companyId: tenant.id,
              contactId: matchedDeal?.id || matchedCustomer?.id || matchedLead?.id || lastCallRecord.matchedRecord?.id || `contact-${Date.now()}`,
              contactName: lastCallRecord.contactName,
              contactPhone: lastCallRecord.contactPhone,
              contactEmail: (matchedDeal as any)?.email || (matchedCustomer as any)?.email || (matchedLead as any)?.email || undefined,
              contactType: lastCallRecord.matchedRecord?.type === 'lead' ? 'lead' : 'customer',
              scheduledAt: followupScheduledAt,
              priority: followupPriority,
              status: 'Pending',
              notes: cbNotes,
              assignedAgentId: isIrmRole ? user.id : (matchedDeal?.assignedAgentId || user.id),
              assignedAgentName: isIrmRole ? user.name : (matchedDeal?.assignedAgentName || user.name),
              assignedRole: isIrmRole ? 'irm' : undefined,
            });
          }

          if (matchedDeal) {
            matchedDeal.nextFollowupDate = followupScheduledAt;
            matchedDeal.expectedCloseDate = followupScheduledAt;
            matchedDeal.notes = `${matchedDeal.notes ? matchedDeal.notes + '\n\n' : ''}[${new Date().toLocaleDateString()}] Call Back (${new Date(followupScheduledAt).toLocaleString()}): ${notes || 'Callback scheduled'}`;
            await apiSaveDeal(matchedDeal).catch(() => {});
            storageService.saveDeal(matchedDeal);
          }

          if (matchedCustomer) {
            matchedCustomer.notes = `${matchedCustomer.notes ? matchedCustomer.notes + '\n\n' : ''}[${new Date().toLocaleDateString()}] Call Back (${new Date(followupScheduledAt).toLocaleString()}): ${notes || 'Callback scheduled'}`;
            matchedCustomer.lastContacted = 'Just now';
            await apiSaveCustomer(matchedCustomer).catch(() => {});
            storageService.saveCustomer(matchedCustomer);
          }

          if (matchedLead) {
            matchedLead.nextFollowupDate = followupScheduledAt;
            if (notes) {
              matchedLead.notes = `${matchedLead.notes ? matchedLead.notes + '\n\n' : ''}[${new Date().toLocaleDateString()}] Call Back: ${notes}`;
            }
            storageService.saveLead(matchedLead);
          }
        } else if (isCallFromFollowup || isCallFromOther) {
          // Stay in Follow-ups or transition from Other to Follow-ups: update/create follow-up
          const targetAgentId = isIrmRole ? user.id : (matchedLead?.assignedAgentId || user.id);
          const targetAgentName = isIrmRole ? user.name : (matchedLead?.assignedAgentName || user.name);

          if (existingFollowup) {
            await apiSaveFollowup({
              ...existingFollowup,
              scheduledAt: followupScheduledAt,
              priority: followupPriority,
              status: 'Pending',
              notes: cbNotes,
              assignedAgentId: targetAgentId,
              assignedAgentName: targetAgentName,
              assignedRole: isIrmRole ? 'irm' : existingFollowup.assignedRole,
              assignedByName: isIrmRole && (!existingFollowup.assignedByName || existingFollowup.assignedByName === 'Created by IRM') ? 'Created by IRM' : existingFollowup.assignedByName,
            });
          } else {
            await apiSaveFollowup({
              id: `flw-${Date.now()}`,
              companyId: tenant.id,
              contactId: matchedLead?.id || lastCallRecord.matchedRecord?.id || `contact-${Date.now()}`,
              contactName: lastCallRecord.contactName,
              contactPhone: lastCallRecord.contactPhone,
              contactEmail: (matchedLead as any)?.email || (lastCallRecord.matchedRecord as any)?.email || undefined,
              contactType: lastCallRecord.matchedRecord?.type === 'customer' ? 'customer' : 'lead',
              scheduledAt: followupScheduledAt,
              priority: followupPriority,
              status: 'Pending',
              notes: cbNotes,
              assignedAgentId: targetAgentId,
              assignedAgentName: targetAgentName,
              assignedRole: isIrmRole ? 'irm' : undefined,
              assignedByName: isIrmRole && (!matchedLead?.assignedByName || matchedLead.assignedByName === 'Created by IRM') ? 'Created by IRM' : matchedLead?.assignedByName,
            });
          }

          if (matchedLead) {
            matchedLead.nextFollowupDate = followupScheduledAt;
            matchedLead.status = 'Callback';
            if (isIrmRole) {
              matchedLead.assignedAgentId = user.id;
              matchedLead.assignedAgentName = user.name;
              matchedLead.assignedIrmId = user.id;
              matchedLead.assignedIrmName = user.name;
              if (!matchedLead.assignedByName) {
                matchedLead.assignedByName = 'Created by IRM';
              }
            }
            if (notes) {
              matchedLead.notes = `${matchedLead.notes ? matchedLead.notes + '\n\n' : ''}[${new Date().toLocaleDateString()}] Call Back: ${notes}`;
            }
            await apiSaveLead(matchedLead).catch(err => {
              console.warn('[CallContext] apiSaveLead failed/skipped for lead (Call Back):', err);
            });
            storageService.saveLead(matchedLead);
          }
        } else {
          // General / My Leads call: update lead status to Callback and create/update pending follow-up record
          const targetAgentId = isIrmRole ? user.id : (matchedLead?.assignedAgentId || user.id);
          const targetAgentName = isIrmRole ? user.name : (matchedLead?.assignedAgentName || user.name);

          if (matchedLead) {
            matchedLead.status = 'Callback';
            matchedLead.nextFollowupDate = followupScheduledAt;
            if (isIrmRole) {
              matchedLead.assignedAgentId = user.id;
              matchedLead.assignedAgentName = user.name;
              matchedLead.assignedIrmId = user.id;
              matchedLead.assignedIrmName = user.name;
              if (!matchedLead.assignedByName) {
                matchedLead.assignedByName = 'Created by IRM';
              }
            }
            if (notes) {
              matchedLead.notes = `${matchedLead.notes ? matchedLead.notes + '\n\n' : ''}[${new Date().toLocaleDateString()}] Call Back: ${notes}`;
            }
            await apiSaveLead(matchedLead).catch(err => {
              console.warn('[CallContext] apiSaveLead failed/skipped for lead (Call Back):', err);
            });
            storageService.saveLead(matchedLead);
          } else {
            const newLead: Lead = {
              id: `lead-${Date.now()}`,
              companyId: tenant.id,
              name: lastCallRecord.contactName || 'Unknown Caller',
              phone: lastCallRecord.contactPhone,
              email: '',
              location: '',
              source: 'Inbound Call',
              status: 'Callback',
              priority: 'Medium',
              assignedAgentId: user.id,
              assignedAgentName: user.name,
              createdAt: new Date().toISOString().split('T')[0],
              nextFollowupDate: followupScheduledAt,
              notes: notes || '',
              customFields: {},
            };
            await saveLeadIgnoringDuplicate(newLead);
            storageService.saveLead(newLead);
          }

          // Create or update pending follow-up task so callback is properly scheduled in Follow-ups
          if (existingFollowup) {
            await apiSaveFollowup({
              ...existingFollowup,
              scheduledAt: followupScheduledAt,
              priority: followupPriority,
              status: 'Pending',
              notes: cbNotes,
              assignedAgentId: targetAgentId,
              assignedAgentName: targetAgentName,
              assignedRole: isIrmRole ? 'irm' : existingFollowup.assignedRole,
              assignedByName: isIrmRole && (!existingFollowup.assignedByName || existingFollowup.assignedByName === 'Created by IRM') ? 'Created by IRM' : existingFollowup.assignedByName,
            });
          } else {
            await apiSaveFollowup({
              id: `flw-${Date.now()}`,
              companyId: tenant.id,
              contactId: matchedLead?.id || lastCallRecord.matchedRecord?.id || `contact-${Date.now()}`,
              contactName: lastCallRecord.contactName,
              contactPhone: lastCallRecord.contactPhone,
              contactEmail: (matchedLead as any)?.email || (lastCallRecord.matchedRecord as any)?.email || undefined,
              contactType: lastCallRecord.matchedRecord?.type === 'customer' ? 'customer' : 'lead',
              scheduledAt: followupScheduledAt,
              priority: followupPriority,
              status: 'Pending',
              notes: cbNotes,
              assignedAgentId: targetAgentId,
              assignedAgentName: targetAgentName,
              assignedRole: isIrmRole ? 'irm' : undefined,
              assignedByName: isIrmRole && (!matchedLead?.assignedByName || matchedLead.assignedByName === 'Created by IRM') ? 'Created by IRM' : matchedLead?.assignedByName,
            });
          }
        }
      }

      // 4. Not Interested -> Remove from active queue, move to Not Interested section
      else if (disposition === 'Not Interested') {
        const reasonText = reason || notes || 'Not Interested';
        if (matchedLead) {
          matchedLead.status = 'Not Interested';
          matchedLead.customFields = { ...matchedLead.customFields, dispositionReason: reasonText };
          await apiSaveLead(matchedLead).catch(err => {
            console.warn('[CallContext] apiSaveLead failed/skipped for lead (Not Interested):', err);
          });
          storageService.saveLead(matchedLead);
        } else {
          const newLead: Lead = {
            id: `lead-${Date.now()}`,
            companyId: tenant.id,
            name: lastCallRecord.contactName || 'Unknown Caller',
            phone: lastCallRecord.contactPhone,
            email: '',
            location: '',
            source: 'Inbound Call',
            status: 'Not Interested',
            priority: 'Low',
            assignedAgentId: user.id,
            assignedAgentName: user.name,
            createdAt: new Date().toISOString().split('T')[0],
            notes: '',
            customFields: { dispositionReason: reasonText },
          };
          await saveLeadIgnoringDuplicate(newLead);
          storageService.saveLead(newLead);
        }

        if (existingFollowup) {
          try {
            await apiSaveFollowup({
              ...existingFollowup,
              status: 'Completed',
              notes: `${existingFollowup.notes ? existingFollowup.notes + ' | ' : ''}Not Interested: ${reasonText}`,
            });
          } catch {}
        }
      }

      // 5. Wrong Number -> Remove from active queue, move to Junk section
      else if (disposition === 'Wrong Number') {
        const reasonText = reason || notes || 'Wrong Number';
        if (matchedLead) {
          matchedLead.status = 'Junk';
          matchedLead.customFields = { ...matchedLead.customFields, dispositionReason: reasonText };
          await apiSaveLead(matchedLead).catch(err => {
            console.warn('[CallContext] apiSaveLead failed/skipped for lead (Wrong Number):', err);
          });
          storageService.saveLead(matchedLead);
        } else {
          const newLead: Lead = {
            id: `lead-${Date.now()}`,
            companyId: tenant.id,
            name: lastCallRecord.contactName || 'Unknown Caller',
            phone: lastCallRecord.contactPhone,
            email: '',
            location: '',
            source: 'Inbound Call',
            status: 'Junk',
            priority: 'Low',
            assignedAgentId: user.id,
            assignedAgentName: user.name,
            createdAt: new Date().toISOString().split('T')[0],
            notes: '',
            customFields: { dispositionReason: reasonText },
          };
          await saveLeadIgnoringDuplicate(newLead);
          storageService.saveLead(newLead);
        }

        if (existingFollowup) {
          try {
            await apiSaveFollowup({
              ...existingFollowup,
              status: 'Completed',
              notes: `${existingFollowup.notes ? existingFollowup.notes + ' | ' : ''}Wrong Number: ${reasonText}`,
            });
          } catch {}
        }
      }

      // 6. No Response ->
      // If from KYC, Opportunities, or Investor 360: STAY in respective module, do not demote, do not create sales lead
      // If from Follow-ups: STAY in Follow-ups, reschedule existing follow-up in place (no duplicate!)
      // If from My Leads: STAY in My Leads, update lead status to No Response (no followup record created!)
      else if (disposition === 'No Response') {
        const followupScheduledAt = scheduleFollowup?.scheduledAt || new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
        const followupPriority = scheduleFollowup?.priority || 'Low';
        const nrNotes = scheduleFollowup?.notes || (notes ? `No Response: ${notes}` : existingFollowup?.notes || `No response follow-up scheduled for ${lastCallRecord.contactName}`);

        if (isCallFromKyc || isCallFromOpportunities || isCallFromInvestor360 || (isCustomerContact && !isCallFromFollowup && !isCallFromMyLeads)) {
          // Contact is in KYC, Opportunities, or Investor 360.
          // CRITICAL: They must STAY in their current module! Do NOT create a separate sales lead or external follow-up task!
          if (existingFollowup) {
            await apiSaveFollowup({
              ...existingFollowup,
              scheduledAt: followupScheduledAt,
              priority: followupPriority,
              status: 'Pending',
              notes: nrNotes,
              assignedRole: isIrmRole ? 'irm' : existingFollowup.assignedRole,
            });
          } else if (scheduleFollowup) {
            await apiSaveFollowup({
              id: `flw-${Date.now()}`,
              companyId: tenant.id,
              contactId: matchedDeal?.id || matchedCustomer?.id || matchedLead?.id || lastCallRecord.matchedRecord?.id || `contact-${Date.now()}`,
              contactName: lastCallRecord.contactName,
              contactPhone: lastCallRecord.contactPhone,
              contactEmail: (matchedDeal as any)?.email || (matchedCustomer as any)?.email || (matchedLead as any)?.email || undefined,
              contactType: lastCallRecord.matchedRecord?.type === 'lead' ? 'lead' : 'customer',
              scheduledAt: followupScheduledAt,
              priority: followupPriority,
              status: 'Pending',
              notes: nrNotes,
              assignedAgentId: isIrmRole ? user.id : (matchedDeal?.assignedAgentId || user.id),
              assignedAgentName: isIrmRole ? user.name : (matchedDeal?.assignedAgentName || user.name),
              assignedRole: isIrmRole ? 'irm' : undefined,
            });
          }

          if (matchedDeal) {
            matchedDeal.nextFollowupDate = followupScheduledAt;
            matchedDeal.notes = `${matchedDeal.notes ? matchedDeal.notes + '\n\n' : ''}[${new Date().toLocaleDateString()}] No Response: ${notes || 'No response from investor'}`;
            await apiSaveDeal(matchedDeal).catch(() => {});
            storageService.saveDeal(matchedDeal);
          }

          if (matchedCustomer) {
            matchedCustomer.notes = `${matchedCustomer.notes ? matchedCustomer.notes + '\n\n' : ''}[${new Date().toLocaleDateString()}] No Response: ${notes || 'No response from investor'}`;
            matchedCustomer.lastContacted = 'Just now';
            await apiSaveCustomer(matchedCustomer).catch(() => {});
            storageService.saveCustomer(matchedCustomer);
          }

          if (matchedLead) {
            matchedLead.nextFollowupDate = followupScheduledAt;
            if (notes) {
              matchedLead.notes = `${matchedLead.notes ? matchedLead.notes + '\n\n' : ''}[${new Date().toLocaleDateString()}] No Response: ${notes}`;
            }
            storageService.saveLead(matchedLead);
          }
        } else if (isCallFromFollowup) {
          // Stay in Follow-ups: reschedule existing follow-up in place
          if (existingFollowup) {
            await apiSaveFollowup({
              ...existingFollowup,
              scheduledAt: followupScheduledAt,
              priority: followupPriority,
              status: 'Pending',
              notes: nrNotes,
            });
          } else {
            await apiSaveFollowup({
              id: `flw-${Date.now()}`,
              companyId: tenant.id,
              contactId: matchedLead?.id || lastCallRecord.matchedRecord?.id || `contact-${Date.now()}`,
              contactName: lastCallRecord.contactName,
              contactPhone: lastCallRecord.contactPhone,
              contactEmail: (matchedLead as any)?.email || (lastCallRecord.matchedRecord as any)?.email || undefined,
              contactType: lastCallRecord.matchedRecord?.type === 'customer' ? 'customer' : 'lead',
              scheduledAt: followupScheduledAt,
              priority: followupPriority,
              status: 'Pending',
              notes: nrNotes,
              assignedAgentId: matchedLead?.assignedAgentId || user.id,
              assignedAgentName: matchedLead?.assignedAgentName || user.name,
              assignedRole: isIrmRole ? 'irm' : undefined,
            });
          }

          if (matchedLead) {
            matchedLead.nextFollowupDate = followupScheduledAt;
            if (notes) {
              matchedLead.notes = `${matchedLead.notes ? matchedLead.notes + '\n\n' : ''}[${new Date().toLocaleDateString()}] No Response: ${notes}`;
            }
            await apiSaveLead(matchedLead).catch(err => {
              console.warn('[CallContext] apiSaveLead failed/skipped for lead (No Response):', err);
            });
            storageService.saveLead(matchedLead);
          }
        } else {
          // Stay in My Leads: update lead only, DO NOT create any follow-up row
          if (matchedLead) {
            matchedLead.status = 'No Response';
            matchedLead.nextFollowupDate = followupScheduledAt;
            if (isIrmRole) {
              matchedLead.assignedAgentId = user.id;
              matchedLead.assignedAgentName = user.name;
              matchedLead.assignedIrmId = user.id;
              matchedLead.assignedIrmName = user.name;
              if (!matchedLead.assignedByName) {
                matchedLead.assignedByName = 'Created by IRM';
              }
            }
            if (notes) {
              matchedLead.notes = `${matchedLead.notes ? matchedLead.notes + '\n\n' : ''}[${new Date().toLocaleDateString()}] No Response: ${notes}`;
            }
            await apiSaveLead(matchedLead).catch(err => {
              console.warn('[CallContext] apiSaveLead failed/skipped for lead (No Response):', err);
            });
            storageService.saveLead(matchedLead);
          } else {
            const newLead: Lead = {
              id: `lead-${Date.now()}`,
              companyId: tenant.id,
              name: lastCallRecord.contactName || 'Unknown Caller',
              phone: lastCallRecord.contactPhone,
              email: '',
              location: '',
              source: 'Inbound Call',
              status: 'No Response',
              priority: 'Low',
              assignedAgentId: user.id,
              assignedAgentName: user.name,
              createdAt: new Date().toISOString().split('T')[0],
              nextFollowupDate: followupScheduledAt,
              notes: notes || '',
              customFields: {},
            };
            await saveLeadIgnoringDuplicate(newLead);
            storageService.saveLead(newLead);
          }

          // If an accidental pending follow-up existed previously for this lead, complete it so the lead stays in My Leads
          if (existingFollowup) {
            try {
              await apiSaveFollowup({
                ...existingFollowup,
                status: 'Completed',
                notes: `${existingFollowup.notes ? existingFollowup.notes + ' | ' : ''}Lead remains in My Leads (No Response)`,
              });
            } catch {}
          }
        }
      }

      // 7. Converted -> Existing conversion behavior
      else if (disposition === 'Converted') {
        if (matchedLead) {
          const existingCustomers = await apiGetCustomers(tenant.id).catch(() => []);
          let cust = existingCustomers.find(c => c.phone === matchedLead.phone || (matchedLead.email && c.email === matchedLead.email));
          if (!cust) {
            cust = {
              id: `cust-${matchedLead.id.replace('lead-', '')}`,
              companyId: tenant.id,
              name: matchedLead.name,
              phone: matchedLead.phone,
              email: matchedLead.email || '',
              status: 'Active',
              assignedAgentId: matchedLead.assignedAgentId || user.id,
              assignedAgentName: matchedLead.assignedAgentName || user.name,
              location: matchedLead.location || '',
              lastContacted: 'Just now',
              openDealsCount: 1,
              totalValue: 5000000,
              createdAt: new Date().toISOString().split('T')[0],
              notes: `Converted from lead. Original notes: ${matchedLead.notes || ''}`,
              customFields: matchedLead.customFields,
            };
            await apiSaveCustomer(cust);
          }

          const newDeal: Deal = {
            id: `deal-${Date.now()}`,
            companyId: tenant.id,
            title: `${cust.name} - Investment Consultation`,
            customerId: cust.id,
            customerName: cust.name,
            stage: tenant.slug === 'jamin' ? 'site_visit' : 'consultation',
            value: 5000000,
            expectedCloseDate: 'Within 30 Days',
            assignedAgentId: matchedLead.assignedAgentId || user.id,
            assignedAgentName: matchedLead.assignedAgentName || user.name,
            notes: `Deal initiated upon converting lead ${matchedLead.name}. ${notes ? `Call notes: ${notes}` : ''}`,
            createdAt: new Date().toISOString().split('T')[0],
          };
          await apiSaveDeal(newDeal);

          matchedLead.status = 'Converted';
          if (notes) {
            matchedLead.notes = `${matchedLead.notes ? matchedLead.notes + '\n\n' : ''}[${new Date().toLocaleDateString()}] Converted: ${notes}`;
          }
          await apiSaveLead(matchedLead).catch(err => {
            console.warn('[CallContext] apiSaveLead failed/skipped for lead (Converted):', err);
          });
          storageService.saveLead(matchedLead);
        }

        if (existingFollowup) {
          try {
            await apiSaveFollowup({
              ...existingFollowup,
              status: 'Completed',
              notes: `${existingFollowup.notes ? existingFollowup.notes + ' | ' : ''}Lead Converted to Customer`,
            });
          } catch {}
        }
      }

      // 8. Contacted (IRM Modules)
      else if (disposition === 'Contacted') {
        const contactedNote = `[${new Date().toLocaleDateString()}] Contacted: ${notes || 'Call completed'}`;
        if (existingFollowup) {
          // Stay in Follow-ups: append note and keep pending
          await apiSaveFollowup({
            ...existingFollowup,
            notes: `${existingFollowup.notes ? existingFollowup.notes + '\n\n' : ''}${contactedNote}`,
          });
        }
        if (matchedDeal) {
          matchedDeal.notes = `${matchedDeal.notes ? matchedDeal.notes + '\n\n' : ''}${contactedNote}`;
          await apiSaveDeal(matchedDeal).catch(() => {});
          storageService.saveDeal(matchedDeal);
        }
        if (matchedCustomer) {
          matchedCustomer.notes = `${matchedCustomer.notes ? matchedCustomer.notes + '\n\n' : ''}${contactedNote}`;
          matchedCustomer.lastContacted = 'Just now';
          await apiSaveCustomer(matchedCustomer).catch(() => {});
          storageService.saveCustomer(matchedCustomer);
        }
        if (matchedLead) {
          if (isCallFromMyLeads) {
            matchedLead.status = 'Contacted';
          }
          matchedLead.notes = `${matchedLead.notes ? matchedLead.notes + '\n\n' : ''}${contactedNote}`;
          await apiSaveLead(matchedLead).catch(err => {
            console.warn('[CallContext] apiSaveLead failed/skipped for lead (Contacted):', err);
          });
          storageService.saveLead(matchedLead);
        }
      }

      // 9. Ready for KYC -> Transition contact to KYC module and mark follow-up completed
      else if (disposition === 'Ready for KYC') {
        try {
          await transitionFollowupToKyc({
            contactName: lastCallRecord.contactName,
            contactPhone: lastCallRecord.contactPhone,
            contactId: lastCallRecord.matchedRecord?.id,
            followupId: lastCallRecord.sourceFollowupId || existingFollowup?.id,
            followupNotes: notes,
            assignedAgentId: user.id,
            assignedAgentName: user.name,
            tenantId: tenant.id,
            tenantName: tenant.name,
            actorName: user.name,
            actorEmail: user.email,
          });
        } catch (err) {
          console.error('[CallContext] Failed to transition to KYC on disposition:', err);
        }
      }

      // 10. Other -> Move contact to Other module, remove from Follow-ups
      else if (disposition === 'Other') {
        if (matchedLead) {
          matchedLead.status = 'Other';
          matchedLead.notes = `${matchedLead.notes ? matchedLead.notes + '\n\n' : ''}[${new Date().toLocaleDateString()}] Other: ${reason || notes || ''}`;
          if (!matchedLead.customFields) matchedLead.customFields = {};
          matchedLead.customFields.dispositionReason = reason || notes || 'Other';
          await apiSaveLead(matchedLead).catch(() => {});
          storageService.saveLead(matchedLead);
          setLeads(prev => prev.map(l => l.id === matchedLead!.id ? matchedLead! : l));
        }

        if (existingFollowup) {
          const completedFollowup: Followup = {
            ...existingFollowup,
            status: 'Completed',
            notes: `${existingFollowup.notes ? existingFollowup.notes + ' | ' : ''}Reclassified to Other: ${reason || notes || ''}`,
          };
          try {
            await apiSaveFollowup(completedFollowup);
          } catch (err) {
            console.error('[CallContext] Failed to mark source follow-up completed on Other:', err);
          }
          storageService.saveFollowup(completedFollowup);
        } else if (lastCallRecord.sourceFollowupId) {
          try {
            await apiSaveFollowup({
              id: lastCallRecord.sourceFollowupId,
              companyId: tenant.id,
              status: 'Completed',
              notes: `Reclassified to Other: ${reason || notes || ''}`,
            } as any);
          } catch {}
        }

        if (matchedDeal) {
          matchedDeal.notes = `${matchedDeal.notes ? matchedDeal.notes + '\n\n' : ''}[${new Date().toLocaleDateString()}] Other: ${reason || notes || ''}`;
          await apiSaveDeal(matchedDeal).catch(() => {});
          storageService.saveDeal(matchedDeal);
        }
        if (matchedCustomer) {
          matchedCustomer.notes = `${matchedCustomer.notes ? matchedCustomer.notes + '\n\n' : ''}[${new Date().toLocaleDateString()}] Other: ${reason || notes || ''}`;
          await apiSaveCustomer(matchedCustomer).catch(() => {});
          storageService.saveCustomer(matchedCustomer);
        }

        // Clear any stale local dismissal/moved flags so contact shows in Other page
        unblockOtherRecord({
          phone: lastCallRecord.contactPhone,
          leadId: matchedLead?.id || lastCallRecord.matchedRecord?.id,
          customerId: matchedCustomer?.id,
          callId: lastCallRecord.id,
        });
      }
    }

    try {
      window.dispatchEvent(new Event('nexus_storage_updated'));
      window.dispatchEvent(new Event('nexus_call_logged'));
    } catch {}
    setShowDispositionModal(false);
    setLastCallRecord(null);
    setAvailability(prev => prev === 'Busy' ? 'Available' : prev);
  };

  const skipDispositionWithReason = async (reason: string, notes?: string) => {
    if (lastCallRecord && tenant && user) {
      const trimmedReason = reason.trim();
      const combinedNotes = notes?.trim()
        ? `${notes.trim()}\n[Skip Reason]: ${trimmedReason}`
        : `[Skip Reason]: ${trimmedReason}`;

      const callRecord: CallRecord = {
        id: lastCallRecord.id,
        companyId: tenant.id,
        contactName: lastCallRecord.contactName,
        contactPhone: lastCallRecord.contactPhone,
        direction: lastCallRecord.direction,
        duration: lastCallRecord.duration,
        agentId: user.id,
        agentName: user.name,
        disposition: 'Skipped',
        timestamp: new Date().toISOString(),
        recordingUrl: undefined,
        transcription: undefined,
        notes: combinedNotes,
        reason: trimmedReason,
        leadId: lastCallRecord.matchedRecord?.type === 'lead' ? lastCallRecord.matchedRecord.id : undefined,
        customerId: lastCallRecord.matchedRecord?.type === 'customer' ? lastCallRecord.matchedRecord.id : undefined,
      };

      await apiLogCall(callRecord);

      // Record activity on matched lead
      const leadId = lastCallRecord.matchedRecord?.type === 'lead' ? lastCallRecord.matchedRecord.id : null;
      const allLeads = leads.length > 0 ? leads : (tenant ? storageService.getLeads(tenant.id) : []);
      const normalize = (p: string) => (p || '').replace(/\D/g, '').slice(-10);
      const callPhoneDigits = normalize(lastCallRecord.contactPhone);
      const matchedLead = leadId
        ? allLeads.find((l: Lead) => l.id === leadId)
        : allLeads.find((l: Lead) =>
          (callPhoneDigits && normalize(l.phone) === callPhoneDigits) ||
          (!callPhoneDigits && l.name && l.name.toLowerCase() === lastCallRecord.contactName.toLowerCase())
        );

      if (matchedLead) {
        const durM = Math.trunc(lastCallRecord.duration / 60);
        const durS = lastCallRecord.duration % 60;
        const entry = `[${new Date().toLocaleDateString()}] Call (${durM}m ${durS}s) - Wrap-up Skipped. Reason: ${trimmedReason}${notes?.trim() ? ` • Notes: ${notes.trim()}` : ''}`;
        matchedLead.notes = matchedLead.notes ? `${matchedLead.notes}\n\n${entry}` : entry;
        if (!matchedLead.customFields) matchedLead.customFields = {};
        matchedLead.customFields.lastCallDisposition = 'Skipped';
        matchedLead.customFields.lastCallSkipReason = trimmedReason;
        await apiSaveLead(matchedLead);
        storageService.saveLead(matchedLead);
      }

      try {
        window.dispatchEvent(new Event('nexus_storage_updated'));
        window.dispatchEvent(new Event('nexus_call_logged'));
      } catch {}
    }
    setShowDispositionModal(false);
    setLastCallRecord(null);
    setAvailability(prev => prev === 'Busy' ? 'Available' : prev);
  };

  const closeDispositionModal = () => {
    setShowDispositionModal(false);
    setLastCallRecord(null);
    setAvailability(prev => prev === 'Busy' ? 'Available' : prev);
  };

  return (
    <CallContext.Provider
      value={{
        availability,
        setAvailability,
        activeCall,
        showDispositionModal,
        lastCallRecord,
        initiateCall,
        simulateIncomingCall,
        acceptCall,
        rejectCall,
        canDeclineCall,
        endCall,
        toggleMute,
        toggleHold,
        toggleExpanded,
        toggleVideoMode,
        setMeetingLink,
        setQuickNotes,
        saveDisposition,
        skipDispositionWithReason,
        closeDispositionModal,
      }}
    >
      {children}
    </CallContext.Provider>
  );
};

export const useCall = () => {
  const context = useContext(CallContext);
  if (!context) {
    throw new Error('useCall must be used within a CallProvider');
  }
  return context;
};
