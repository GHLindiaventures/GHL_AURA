import React, { useState, useEffect } from 'react';
import { CallTranscriptView } from '../../components/common/CallTranscriptView';
import { CallRecordingPlayer } from '../../components/common/CallRecordingPlayer';
import { MobileCallWrapUpModal, isPendingMobileWrapUp } from '../../components/calling/MobileCallWrapUpModal';
import { History, Phone, FileText, Download, AlertCircle, Users, ShieldAlert, Calendar, Clock, ClipboardCheck } from 'lucide-react';
import Papa from 'papaparse';
import { CallRecord, User, Consultation } from '../../types';
import { useAuth } from '../../context/AuthContext';
import { useCall } from '../../context/CallContext';
import { storageService } from '../../services/storageService';
import { adminUserService } from '../../services/adminUserService';
import { getCalls, getConsultations, getCallById } from '../../services/ghlApiService';
import { isMockMode } from '../../config/environment';
import { DataTable, Column, RowAction } from '../../components/common/DataTable';
import { StatusChip } from '../../components/common/StatusChip';
import { Drawer } from '../../components/common/Drawer';
import { FilterBar } from '../../components/common/FilterBar';
import { LeadDetailDrawerContent } from '../../components/common/LeadDetailDrawerContent';
import { canPlaceCalls } from '../../utils/agentRoleUtils';
import { formatDateYMD, getPresetDates } from '../../utils/dateUtils';
import './CallHistoryPage.css';

export const CallHistoryPage: React.FC = () => {
  const { tenant, user } = useAuth();
  const { initiateCall } = useCall();

  const [calls, setCalls] = useState<CallRecord[]>([]);
  const [consultations, setConsultations] = useState<Consultation[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [selectedCall, setSelectedCall] = useState<CallRecord | null>(null);
  const [transcriptCall, setTranscriptCall] = useState<CallRecord | null>(null);
  const [wrapUpCall, setWrapUpCall] = useState<CallRecord | null>(null);
  const [callAuthError, setCallAuthError] = useState<string | null>(null);

  const [roleFilter, setRoleFilter] = useState('All');
  const [agentFilter, setAgentFilter] = useState('All');
  const [datePreset, setDatePreset] = useState<string>('all');
  const [dateFrom, setDateFrom] = useState<string>('');
  const [dateTo, setDateTo] = useState<string>('');

  const loadData = async () => {
    if (isMockMode()) {
      setCalls(storageService.getCalls(tenant?.id));
      setUsers(storageService.getUsers(tenant?.slug));
      return;
    }
    try {
      const [callsData, consultationsData, fetchedUsers] = await Promise.all([
        getCalls(tenant?.id),
        getConsultations(tenant?.id),
        adminUserService.getUsers(tenant?.id || tenant?.slug || '1').catch(() => []),
      ]);
      setCalls(callsData || []);
      setConsultations(consultationsData || []);
      if (fetchedUsers && fetchedUsers.length > 0) {
        setUsers(fetchedUsers);
      } else {
        const rawUsers = localStorage.getItem('nexus_users');
        const allUsers: User[] = rawUsers ? JSON.parse(rawUsers) : storageService.getUsers(tenant?.slug);
        setUsers(tenant?.slug ? allUsers.filter(u => !u.companySlug || u.companySlug === tenant.slug) : allUsers);
      }
    } catch (err) {
      console.error('Failed to load call history', err);
      setCalls(storageService.getCalls(tenant?.id));
      setUsers(storageService.getUsers(tenant?.slug));
    }
  };

  useEffect(() => {
    loadData();
    const handleUpdate = () => loadData();
    window.addEventListener('nexus_storage_updated', handleUpdate);
    return () => window.removeEventListener('nexus_storage_updated', handleUpdate);
  }, [tenant?.id]);

  // Verify call ownership & access authorization when opening details
  useEffect(() => {
    if (!transcriptCall) {
      setCallAuthError(null);
      return;
    }
    if (!isMockMode()) {
      getCallById(transcriptCall.id)
        .then(() => setCallAuthError(null))
        .catch((err: any) => {
          const msg = String(err?.message || '');
          if (msg.toLowerCase().includes('denied') || msg.toLowerCase().includes('forbidden') || msg.includes('403')) {
            setCallAuthError('Access denied: You are only authorized to view your own call records.');
          } else {
            setCallAuthError(null);
          }
        });
    }
  }, [transcriptCall?.id]);


    const getPresetDates = (preset: string): { from: string; to: string } => {
      const now = new Date();
      const todayStr = formatDateYMD(now);
      switch (preset) {
        case 'today': return { from: todayStr, to: todayStr };
        case 'yesterday': {
          const yest = new Date(now);
          yest.setDate(yest.getDate() - 1);
          return { from: formatDateYMD(yest), to: formatDateYMD(yest) };
        }
        case 'this_week': {
          const d = new Date(now);
          d.setDate(d.getDate() - 6);
          return { from: formatDateYMD(d), to: todayStr };
        }
        case 'this_month': {
          const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
          const endOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0);
          return { from: formatDateYMD(startOfMonth), to: formatDateYMD(endOfMonth) };
        }
        case 'last_30_days': {
          const d = new Date(now);
          d.setDate(d.getDate() - 29);
          return { from: formatDateYMD(d), to: todayStr };
        }
        default: return { from: '', to: '' };
      }
    };

    const handleDatePresetChange = (preset: string) => {
      if (preset === 'all') {
        setDatePreset('all');
        setDateFrom('');
        setDateTo('');
      } else if (preset === 'custom') {
        setDatePreset('custom');
      } else {
        const { from, to } = getPresetDates(preset);
        setDatePreset(preset);
        setDateFrom(from);
        setDateTo(to);
      }
    };

    const parseDateFromTimestamp = (ts: string): string => {
      if (!ts) return '';
      if (ts.startsWith('Today')) return formatDateYMD(new Date());
      if (ts.startsWith('Yesterday')) {
        const d = new Date();
        d.setDate(d.getDate() - 1);
        return formatDateYMD(d);
      }
      const d = new Date(ts);
      if (!isNaN(d.getTime())) return formatDateYMD(d);

      const match = ts.match(/^(\d{1,2})\s+([A-Za-z]{3})(?:[,\s]+(\d{4}))?/);
      if (match) {
        const day = match[1];
        const month = match[2];
        const year = match[3] || new Date().getFullYear().toString();
        const parsed = new Date(`${day} ${month} ${year}`);
        if (!isNaN(parsed.getTime())) return formatDateYMD(parsed);
      }
      return '';
    };

    // ── Role-scoping for Sales Executive and IRM ──────────────────────────────
    const isExec = user?.role?.code === 'sales_executive';
    const isIrm = user?.role?.code === 'irm';
    const isScopedUser = isExec || isIrm;
    const scopedCalls = isScopedUser
      ? calls.filter(c =>
        (c.agentId && (c.agentId === user?.id || String(c.agentId) === String(user?.id))) ||
        (c.agentName && (c.agentName.toLowerCase() === (user?.name || '').toLowerCase() || c.agentName === user?.name))
      )
      : calls;

    const isIrmConnectedCall = (c: CallRecord | null): boolean =>
      !!(c && (c.notes || '').trim().startsWith('Connected to IRM:'));

    const normalizeRoleName = (rawRole?: string, rawCode?: string): string => {
      const r = (rawRole || '').trim().toLowerCase();
      const c = (rawCode || '').trim().toLowerCase();
      if (c === 'irm' || r === 'irm' || r.includes('institutional') || r.includes('investor')) {
        return 'IRM';
      }
      if (c === 'sales_executive' || r.includes('sales') || c === 'agent' || r === 'agent') {
        return 'Sales Executive';
      }
      if (c === 'company_admin' || c === 'admin' || r.includes('admin') || c === 'super_admin') {
        return 'Company Admin';
      }
      return rawRole || 'Sales Executive';
    };

    const findUserForCall = (c: CallRecord): User | undefined => {
      if (c.agentId) {
        const byId = users.find(u => String(u.id) === String(c.agentId) || u.id === c.agentId);
        if (byId) return byId;
      }
      if (c.agentName) {
        const trimmed = c.agentName.trim().toLowerCase();
        const byName = users.find(u => u.name && u.name.trim().toLowerCase() === trimmed);
        if (byName) return byName;
      }
      return undefined;
    };

    const isIrmCall = (c: CallRecord): boolean => {
      if (isIrmConnectedCall(c)) return true;
      if (c.callerType === 'IRM' || c.agentRole === 'IRM' || (c.source || '').toLowerCase() === 'irm') return true;
      if (
        (c.notes || '').includes('IRM') ||
        (c.notes || '').includes('Connect via IRM') ||
        (c.notes || '').includes('[Source: irm]') ||
        Boolean(c.investorId)
      ) {
        return true;
      }
      const u = findUserForCall(c);
      if (u?.role) {
        const r = normalizeRoleName(u.role.name, u.role.code);
        return r === 'IRM';
      }
      return false;
    };

    const getCallRole = (c: CallRecord): string => {
      const u = findUserForCall(c);
      if (u?.role?.name || u?.role?.code) {
        return normalizeRoleName(u.role.name, u.role.code);
      }
      if (isIrmCall(c)) return 'IRM';
      if (c.agentRole) return normalizeRoleName(c.agentRole);
      if (c.callerType === 'IRM') return 'IRM';
      if (c.callerType === 'Agent') return 'Sales Executive';
      return 'Sales Executive';
    };

    const getAgentRole = (agentName: string): string => {
      const trimmed = agentName.trim().toLowerCase();
      const u = users.find(user => user.name && user.name.trim().toLowerCase() === trimmed);
      if (u?.role?.name || u?.role?.code) {
        return normalizeRoleName(u.role.name, u.role.code);
      }
      const call = scopedCalls.find(c => c.agentName && c.agentName.trim().toLowerCase() === trimmed);
      if (call) {
        return getCallRole(call);
      }
      return 'Sales Executive';
    };

    const roleOptions = React.useMemo(() => {
      const roles = new Set<string>();
      scopedCalls.forEach(c => {
        roles.add(getCallRole(c));
      });
      users.forEach(u => {
        if (u.role?.name || u.role?.code) {
          const r = normalizeRoleName(u.role.name, u.role.code);
          if (r === 'Sales Executive' || r === 'IRM') {
            roles.add(r);
          }
        }
      });
      if (roles.size === 0) {
        roles.add('Sales Executive');
        roles.add('IRM');
      }
      return Array.from(roles).sort().map(r => ({ value: r, label: r }));
    }, [scopedCalls, users]);

    const agentOptions = React.useMemo(() => {
      const agents = new Set<string>();
      scopedCalls.forEach(c => {
        if (!c.agentName) return;
        const callRole = getCallRole(c);
        if (roleFilter === 'All' || callRole === roleFilter) {
          agents.add(c.agentName);
        }
      });
      users.forEach(u => {
        if (!u.name) return;
        const uRole = normalizeRoleName(u.role?.name, u.role?.code);
        if (roleFilter === 'All' || uRole === roleFilter) {
          if (uRole === 'Sales Executive' || uRole === 'IRM') {
            const hasCall = scopedCalls.some(c =>
              (c.agentName && c.agentName.trim().toLowerCase() === u.name.trim().toLowerCase()) ||
              (c.agentId && (String(c.agentId) === String(u.id) || c.agentId === u.id))
            );
            if (hasCall) {
              agents.add(u.name);
            }
          }
        }
      });
      return Array.from(agents).sort((a, b) => a.localeCompare(b)).map(a => ({ value: a, label: a }));
    }, [scopedCalls, users, roleFilter]);

    const handleRoleChange = (newRole: string) => {
      setRoleFilter(newRole);
      if (agentFilter !== 'All' && newRole !== 'All') {
        const agentRole = getAgentRole(agentFilter);
        if (agentRole !== newRole) {
          setAgentFilter('All');
        }
      }
    };

    useEffect(() => {
      if (agentFilter !== 'All') {
        const exists = agentOptions.some(opt => opt.value === agentFilter);
        if (!exists) {
          setAgentFilter('All');
        }
      }
    }, [agentOptions, agentFilter]);

    // ── Filters applied on top of role-scoped calls ───────────────────────────
    const filteredCalls = scopedCalls.filter(c => {
      if (roleFilter !== 'All') {
        const callRole = getCallRole(c);
        if (callRole !== roleFilter) return false;
      }

      if (agentFilter !== 'All') {
        if (!c.agentName || c.agentName.trim().toLowerCase() !== agentFilter.trim().toLowerCase()) {
          return false;
        }
      }

      if (datePreset !== 'all') {
        const callDate = parseDateFromTimestamp(c.timestamp);
        if (callDate) {
          if (dateFrom && callDate < dateFrom) return false;
          if (dateTo && callDate > dateTo) return false;
        }
      }
      return true;
    });

    // ── Formatters ────────────────────────────────────────────────────────────
    const formatDuration = (seconds: number) => {
      const mins = Math.trunc(seconds / 60);
      const secs = seconds % 60;
      return `${mins}m ${secs}s`;
    };

    // Parses an ISO timestamp and returns a readable local string.
    // Falls back to the raw value for legacy non-ISO strings (e.g. old "Just now" entries).
    const formatTimestamp = (iso: string): string => {
      if (!iso) return '—';
      const d = new Date(iso);
      if (isNaN(d.getTime())) return iso; // graceful fallback
      const date = d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }); // "16 Sep"
      const time = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true }); // "10:23 AM"
      return `${date}, ${time}`;
    };

    // ── Task 3: CSV export ────────────────────────────────────────────────────
    const handleExportCSV = () => {
      const rows = filteredCalls.map(c => ({
        'Date & Time': formatTimestamp(c.timestamp),
        'Contact Name': c.contactName,
        'Phone': c.contactPhone,
        'Direction': c.direction,
        'Duration (seconds)': c.duration,
        'Agent': c.agentName,
        'Disposition': c.disposition,
        'Notes': c.notes || '',
      }));
      const csv = Papa.unparse(rows);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `call-history-${tenant?.slug}-${new Date().toISOString().slice(0, 10)}.csv`;
      link.click();
      URL.revokeObjectURL(url);
    };

    // ── Table columns ─────────────────────────────────────────────────────────
    const columns: Column<CallRecord>[] = [
      {
        key: 'timestamp',
        header: 'Date & Time',
        width: '16%',
        sortable: true,
        render: c => <span style={{ fontSize: 12, fontWeight: 500 }}>{formatTimestamp(c.timestamp)}</span>,
      },
      {
        key: 'contactName',
        header: 'Contact',
        width: '20%',
        sortable: true,
        render: c => {
          const connectedViaIrm = isIrmConnectedCall(c);
          return (
            <div>
              <div style={{ fontWeight: 700, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 6 }}>
                {c.contactName}
                {connectedViaIrm && (
                  <span title="Connected via IRM" style={{ display: 'inline-flex', alignItems: 'center' }}>
                    <Users size={13} color="var(--primary-600)" />
                  </span>
                )}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{c.contactPhone}</div>
            </div>
          );
        },
      },
      {
        key: 'agentName',
        header: 'Called By',
        width: '16%',
        sortable: true,
        render: c => <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>{c.agentName || '—'}</span>,
      },
      {
        key: 'direction',
        header: 'Direction',
        width: '16%',
        sortable: true,
        render: c => (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 4 }}>
            <StatusChip status={c.direction} size="sm" />
            {c.provider === 'callyzer' && (
              <span
                title="Called from the rep's own phone (synced from Callyzer)"
                style={{ fontSize: 10, fontWeight: 600, padding: '1px 6px', borderRadius: 999, background: 'var(--bg-surface-hover)', color: 'var(--text-secondary)', border: '1px solid var(--border-base)' }}
              >
                📱 Mobile
              </span>
            )}
          </div>
        ),
      },
      {
        key: 'duration',
        header: 'Duration',
        width: '16%',
        sortable: true,
        render: c => <span style={{ fontSize: 12 }}>{formatDuration(c.duration)}</span>,
      },
      {
        key: 'disposition',
        header: 'Outcome / Disposition',
        width: '16%',
        sortable: true,
        render: c => (
          <div>
            {isPendingMobileWrapUp(c) ? (
              <span style={{ fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 999, background: 'rgba(245,158,11,0.12)', color: '#b45309' }}>
                Wrap-up pending
              </span>
            ) : (
              <StatusChip status={c.disposition} size="sm" />
            )}
            {c.disposition === 'Skipped' && c.reason && (
              <div
                style={{
                  fontSize: 11,
                  color: 'var(--text-muted)',
                  marginTop: 3,
                  maxWidth: 160,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
                title={c.reason}
              >
                {c.reason}
              </div>
            )}
          </div>
        ),
      },
    ];

    const isGhlAdmin =
      (tenant?.slug === 'ghl' || tenant?.id === 't-ghl-01' || tenant?.id === '1') &&
      ['company_admin', 'admin', 'super_admin', 'ghl_admin'].includes(user?.role?.code as string);



    // ── Row actions ───────────────────────────────────────────────────────────
    const rowActions: RowAction<CallRecord>[] = [
      {
        // Phone calls synced from Callyzer arrive without an outcome; the rep who made the call records it here.
        label: 'Wrap up',
        icon: <ClipboardCheck size={14} style={{ marginRight: 6 }} />,
        onClick: c => setWrapUpCall(c),
        hidden: c => !isPendingMobileWrapUp(c) || String(c.agentId) !== String(user?.id),
      },
      {
        label: 'View Transcript',
        icon: <FileText size={14} style={{ marginRight: 6 }} />,
        onClick: c => setTranscriptCall(c),
      },
      // Task 4: Call Back quick action (hidden for GHL Admin on IRM calls)
      {
        label: 'Call Back',
        icon: <Phone size={14} style={{ marginRight: 6 }} />,
        onClick: c => initiateCall(c.contactName, c.contactPhone),
        hidden: () => !canPlaceCalls(user),
      },
    ];

    // ── Related consultation for contact profile drawer ───────────────────────
    const matchingConsultations = selectedCall
      ? consultations
        .filter((c: Consultation) => {
          const sPhone = (selectedCall.contactPhone || '').replace(/\D/g, '').slice(-10);
          const cPhone = (c.investorPhone || '').replace(/\D/g, '').slice(-10);
          const phoneMatch = !!(sPhone && cPhone && sPhone === cPhone);
          const idMatch = !!(
            (selectedCall.investorId && c.investorId === selectedCall.investorId) ||
            (selectedCall.leadId && c.investorId === selectedCall.leadId)
          );
          return idMatch || phoneMatch;
        })
        .sort((a: Consultation, b: Consultation) => new Date(b.scheduledAt).getTime() - new Date(a.scheduledAt).getTime())
      : [];

    const relatedConsultation =
      matchingConsultations.find((c: Consultation) => c.status === 'Scheduled') || matchingConsultations[0];

    const irmConsultationReason = (() => {
      if (!selectedCall || !isIrmConnectedCall(selectedCall)) return undefined;
      const match = (selectedCall.notes || '').match(/Reason:\s*([\s\S]*)$/i);
      const parsedReason = match && match[1]?.trim();
      if (parsedReason) return parsedReason;
      return relatedConsultation?.agenda;
    })();

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
        <div className="page-header">
          <div>
            <h1 className="page-title">
              <History size={24} color="var(--primary-600)" /> Call Log & History
            </h1>
            <p className="page-subtitle">
              {isScopedUser
                ? `Auditable archive of your call records, recordings, and transcripts for ${tenant?.name}.`
                : `Auditable archive of all agent calls and automated transcripts for ${tenant?.name}.`}
            </p>
          </div>

          {/* Task 3: Export CSV button — same style as ReportsPage */}
          <button className="btn btn-secondary" onClick={handleExportCSV}>
            <Download size={15} /> Export CSV
          </button>
        </div>

        <MobileCallWrapUpModal call={wrapUpCall} onClose={() => setWrapUpCall(null)} onSaved={() => { void loadData(); }} />

        <DataTable
          columns={columns}
          data={filteredCalls}
          keyExtractor={c => c.id}
          rowActions={rowActions}
          onRowClick={c => setSelectedCall(c)}
          searchPlaceholder="Search calls by contact name, phone, or agent..."
          filtersNode={
            <FilterBar
              filters={
                isScopedUser
                  ? []
                  : [
                    {
                      key: 'role',
                      label: 'Role',
                      value: roleFilter,
                      onChange: handleRoleChange,
                      options: roleOptions,
                    },
                    {
                      key: 'agent',
                      label: 'Agent',
                      value: agentFilter,
                      onChange: setAgentFilter,
                      options: agentOptions,
                    },
                  ]
              }
              dateRange={{
                preset: datePreset,
                onPresetChange: handleDatePresetChange,
                from: dateFrom,
                to: dateTo,
                onChange: (from, to) => {
                  setDatePreset('custom');
                  setDateFrom(from);
                  setDateTo(to);
                },
                presetOptions: [
                  { value: 'all', label: 'All' },
                  { value: 'today', label: 'Today' },
                  { value: 'yesterday', label: 'Yesterday' },
                  { value: 'this_week', label: 'This Week' },
                  { value: 'this_month', label: 'This Month' },
                  { value: 'last_30_days', label: 'Last 30 Days' },
                  { value: 'custom', label: 'Custom Range' },
                ],
              }}
              onClearAll={() => {
                setRoleFilter('All');
                setAgentFilter('All');
                setDatePreset('all');
                setDateFrom('');
                setDateTo('');
              }}
            />
          }
        />

        {/* Contact Profile Drawer (opened on row click) */}
        <Drawer
          isOpen={!!selectedCall}
          onClose={() => setSelectedCall(null)}
          title={selectedCall?.contactName || 'Contact Profile'}
          subtitle={`Phone: ${selectedCall?.contactPhone || '—'} • ${tenant?.name}`}
          width={600}
        >
          {selectedCall && (
            <LeadDetailDrawerContent
              contactName={selectedCall.contactName}
              contactPhone={selectedCall.contactPhone}
              contactId={selectedCall.leadId || selectedCall.investorId || selectedCall.customerId}
              tenantId={tenant?.id}
              tenantName={tenant?.name}
              consultationReason={irmConsultationReason}
              hideAutoNotes={true}
              onCall={canPlaceCalls(user) ? () => initiateCall(selectedCall.contactName, selectedCall.contactPhone) : undefined}
            />
          )}
        </Drawer>

        {/* Single Call Detail & Transcript Drawer (accessible via row action) */}
        <Drawer
          isOpen={!!transcriptCall}
          onClose={() => {
            setTranscriptCall(null);
            setCallAuthError(null);
          }}
          title="Call Record & Details"
          subtitle={`${transcriptCall?.contactName} (${transcriptCall?.contactPhone}) • ${transcriptCall ? formatTimestamp(transcriptCall.timestamp) : ''}`}
          width={580}
        >
          {transcriptCall && (
            callAuthError ? (
              <div className="card" style={{ padding: 32, textAlign: 'center', margin: '20px 0', border: '1px solid rgba(239, 68, 68, 0.3)' }}>
                <ShieldAlert size={44} color="#ef4444" style={{ margin: '0 auto 14px' }} />
                <h4 style={{ color: '#ef4444', marginBottom: 8, fontSize: 16 }}>Unauthorized Access</h4>
                <p style={{ color: 'var(--text-secondary)', fontSize: 13, margin: 0, lineHeight: 1.5 }}>
                  {callAuthError}
                </p>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
                {/* Overview Header */}
                <div
                  style={{
                    padding: 16,
                    borderRadius: 'var(--radius-lg)',
                    backgroundColor: 'var(--bg-surface-hover)',
                    border: '1px solid var(--border-base)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <StatusChip status={transcriptCall.direction} />
                      <StatusChip status={transcriptCall.disposition} />
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 6 }}>
                      Called By: <strong>{transcriptCall.agentName}</strong> • Duration:{' '}
                      <strong>{formatDuration(transcriptCall.duration)}</strong>
                    </div>
                  </div>

                  {canPlaceCalls(user) && (
                    <button
                      className="btn btn-primary btn-sm"
                      style={{ background: 'linear-gradient(135deg, #10b981 0%, #059669 100%)' }}
                      onClick={() => initiateCall(transcriptCall.contactName, transcriptCall.contactPhone)}
                    >
                      <Phone size={13} /> Call Back
                    </button>
                  )}
                </div>

                {/* Call Metadata Details */}
                <div className="card" style={{ padding: 16, border: '1px solid var(--border-base)' }}>
                  <h4 style={{ fontSize: 12, textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 12, letterSpacing: '0.05em' }}>
                    Call Record Details
                  </h4>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, fontSize: 12 }}>
                    <div>
                      <span style={{ color: 'var(--text-muted)', display: 'block', fontSize: 11 }}>Customer / Contact</span>
                      <strong style={{ color: 'var(--text-primary)' }}>{transcriptCall.contactName}</strong>
                      <div style={{ color: 'var(--text-secondary)', fontSize: 11 }}>{transcriptCall.contactPhone}</div>
                    </div>
                    <div>
                      <span style={{ color: 'var(--text-muted)', display: 'block', fontSize: 11 }}>Date & Time</span>
                      <strong style={{ color: 'var(--text-primary)' }}>{formatTimestamp(transcriptCall.timestamp)}</strong>
                    </div>
                    <div>
                      <span style={{ color: 'var(--text-muted)', display: 'block', fontSize: 11 }}>Duration</span>
                      <strong style={{ color: 'var(--text-primary)' }}>{formatDuration(transcriptCall.duration)}</strong>
                    </div>
                    <div>
                      <span style={{ color: 'var(--text-muted)', display: 'block', fontSize: 11 }}>Disposition Outcome</span>
                      <strong style={{ color: 'var(--text-primary)' }}>{transcriptCall.disposition}</strong>
                    </div>
                  </div>
                </div>

                {/* Voice Recording Section */}
                <div className="card" style={{ padding: 18, border: '1px solid var(--border-base)' }}>
                  <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 10, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <span>Call Voice Recording</span>
                    <span className={`badge ${(transcriptCall.recordingUrl || transcriptCall.twilioCallSid) ? 'badge-success' : 'badge-neutral'}`} style={{ fontSize: 11 }}>
                      {(transcriptCall.recordingUrl || transcriptCall.twilioCallSid) ? 'Recording Available' : 'Not Available'}
                    </span>
                  </div>
                  {(transcriptCall.recordingUrl || transcriptCall.twilioCallSid) ? (
                    <CallRecordingPlayer callId={transcriptCall.id} twilioCallSid={transcriptCall.twilioCallSid} recordingUrl={transcriptCall.recordingUrl} style={{ marginTop: 6 }} />
                  ) : (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: 12,
                        padding: '12px 14px',
                        borderRadius: 'var(--radius-md)',
                        backgroundColor: 'var(--bg-surface-hover)',
                        border: '1px dashed var(--border-strong)',
                      }}
                    >
                      <AlertCircle size={18} color="var(--text-muted)" style={{ flexShrink: 0, marginTop: 2 }} />
                      <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                        <strong>Audio recording not available for this call.</strong>
                        <p style={{ margin: '4px 0 0', color: 'var(--text-muted)' }}>
                          No audio recording file is attached to this call record. Telephony audio recording requires carrier PBX trunking (e.g., Twilio Voice / Exotel) and secure cloud media bucket storage (AWS S3 or Azure Blob) configured on the backend server.
                        </p>
                      </div>
                    </div>
                  )}
                </div>

                {/* Transcript Section */}
                <div className="card" style={{ padding: 18 }}>
                  <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 10, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <span style={{ textTransform: 'uppercase', color: 'var(--text-muted)', fontSize: 12 }}>Call Transcript</span>
                    <span className={`badge ${(transcriptCall.transcription || transcriptCall.twilioCallSid || transcriptCall.recordingUrl) ? 'badge-success' : 'badge-neutral'}`} style={{ fontSize: 11 }}>
                      {(transcriptCall.transcription || transcriptCall.twilioCallSid || transcriptCall.recordingUrl) ? 'Transcript Available' : 'Not Available'}
                    </span>
                  </div>
                  {(transcriptCall.transcription || transcriptCall.twilioCallSid || transcriptCall.recordingUrl) ? (
                    <p style={{ fontSize: 13, color: 'var(--text-primary)', lineHeight: 1.6, whiteSpace: 'pre-wrap', margin: 0 }}>
                      <CallTranscriptView callId={transcriptCall.id} twilioCallSid={transcriptCall.twilioCallSid} recordingUrl={transcriptCall.recordingUrl} transcription={transcriptCall.transcription} />
                    </p>
                  ) : (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: 12,
                        padding: '12px 14px',
                        borderRadius: 'var(--radius-md)',
                        backgroundColor: 'var(--bg-surface-hover)',
                        border: '1px dashed var(--border-strong)',
                      }}
                    >
                      <FileText size={18} color="var(--text-muted)" style={{ flexShrink: 0, marginTop: 2 }} />
                      <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                        <strong>No transcript available for this call.</strong>
                        <p style={{ margin: '4px 0 0', color: 'var(--text-muted)' }}>
                          Speech-to-text transcription service is not currently configured on the server. Automatic call transcripts require integrating an AI speech-to-text engine (e.g., OpenAI Whisper API, Deepgram, or AWS Transcribe) into the backend audio capture pipeline.
                        </p>
                      </div>
                    </div>
                  )}
                </div>

                {/* Agent Discussion Notes */}
                <div className="card" style={{ padding: 18 }}>
                  <h4 style={{ fontSize: 13, textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 10 }}>
                    Agent Post-Call Notes
                  </h4>
                  <p style={{ fontSize: 13, color: 'var(--text-primary)', lineHeight: 1.5, margin: 0, whiteSpace: 'pre-wrap' }}>
                    {transcriptCall.notes || 'No agent notes entered during call disposition.'}
                  </p>
                </div>

                {/* Skip Reason or Disposition Reason */}
                {(transcriptCall.reason || (transcriptCall.notes && /(?:\[(?:Skip Reason|Reason)\]:\s*|(?:Skip Reason|Reason):\s*)/i.test(transcriptCall.notes))) && (
                  <div
                    className="card"
                    style={{
                      padding: 18,
                      border: transcriptCall.disposition === 'Skipped' ? '1px solid rgba(245,158,11,0.3)' : '1px solid rgba(239,68,68,0.2)',
                      backgroundColor: transcriptCall.disposition === 'Skipped' ? 'rgba(245,158,11,0.06)' : 'rgba(239,68,68,0.04)',
                      borderRadius: 'var(--radius-lg)',
                    }}
                  >
                    <h4 style={{ fontSize: 13, textTransform: 'uppercase', color: transcriptCall.disposition === 'Skipped' ? '#d97706' : 'var(--text-muted)', marginBottom: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
                      <AlertCircle size={14} color={transcriptCall.disposition === 'Skipped' ? '#d97706' : '#ef4444'} />
                      {transcriptCall.disposition === 'Skipped' ? 'Wrap-up Skip Reason' : 'Disposition Reason'}
                    </h4>
                    <p style={{ fontSize: 13, color: 'var(--text-primary)', lineHeight: 1.5, margin: 0, fontWeight: 500 }}>
                      {transcriptCall.reason || (() => {
                        const m = transcriptCall.notes?.match(/(?:\[(?:Skip Reason|Reason)\]:\s*|(?:Skip Reason|Reason):\s*)([^\n]+)/i);
                        return m ? m[1].trim() : transcriptCall.notes;
                      })()}
                    </p>
                  </div>
                )}
              </div>
            )
          )}
        </Drawer>
      </div>
    );
};
