import React, { useState, useEffect } from 'react';
import {
  Users,
  Clock,
  PhoneCall,
  TrendingUp,
  MapPin,
  Calendar,
  AlertCircle,
  ArrowUpRight,
  Phone,
  Plus,
  PhoneMissed,
  Briefcase,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useCall } from '../../context/CallContext';
import {
  getLeads,
  getDeals,
  getCalls,
  getFollowups,
  getConsultations,
  getInvestors,
  getOpportunities,
} from '../../services/ghlApiService';
import {
  Lead,
  Deal,
  CallRecord,
  Followup,
  Consultation,
  Investor,
  InvestmentOpportunity,
  Plot,
} from '../../types';
import { StatusChip } from '../../components/common/StatusChip';
import { ErrorAlertBanner } from '../../components/common/ErrorAlertBanner';
import { FEATURES } from '../../constants/features';
import { IrmDashboardView } from './components/IrmDashboardView';
import { formatSmartScheduleDate } from '../../utils/dateUtils';
import { canPlaceCalls } from '../../utils/agentRoleUtils';
import { isJaminTenant } from '../../utils/tenantRoles';
import { jaminApiService } from '../../services/jaminApiService';
import './DashboardPage.css';

const getStoredPlots = (): Plot[] => {
  try {
    const raw = localStorage.getItem('nexus_plots');
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
};

interface DashboardPageProps {
  onNavigate: (route: string) => void;
  onOpenQuickCreate: (type: 'lead' | 'followup' | 'deal' | 'visit' | 'consultation') => void;
}

export const DashboardPage: React.FC<DashboardPageProps> = ({ onNavigate, onOpenQuickCreate }) => {
  const { user, tenant, enabledFeatures } = useAuth();
  const { initiateCall } = useCall();

  const [leads, setLeads] = useState<Lead[]>([]);
  const [deals, setDeals] = useState<Deal[]>([]);
  const [calls, setCalls] = useState<CallRecord[]>([]);
  const [followups, setFollowups] = useState<Followup[]>([]);
  const [plots, setPlots] = useState<Plot[]>(() => getStoredPlots());
  const [jaminBookings, setJaminBookings] = useState<any[]>([]);
  const [consultations, setConsultations] = useState<Consultation[]>([]);
  const [investors, setInvestors] = useState<Investor[]>([]);
  const [opportunities, setOpportunities] = useState<InvestmentOpportunity[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadData = async () => {
    let hadError = false;
    try {
      const [l, d, c, f, con, inv, opp] = await Promise.all([
        getLeads(tenant?.id).catch(err => { console.warn('[Dashboard] getLeads failed', err); hadError = true; return []; }),
        getDeals(tenant?.id).catch(err => { console.warn('[Dashboard] getDeals failed', err); hadError = true; return []; }),
        getCalls(tenant?.id).catch(err => { console.warn('[Dashboard] getCalls failed', err); hadError = true; return []; }),
        getFollowups(tenant?.id).catch(err => { console.warn('[Dashboard] getFollowups failed', err); hadError = true; return []; }),
        getConsultations(tenant?.id).catch(err => { console.warn('[Dashboard] getConsultations failed', err); hadError = true; return []; }),
        getInvestors(tenant?.id).catch(err => { console.warn('[Dashboard] getInvestors failed', err); hadError = true; return []; }),
        getOpportunities(tenant?.id).catch(err => { console.warn('[Dashboard] getOpportunities failed', err); hadError = true; return []; }),
      ]);
      setLeads(l);
      setDeals(d);
      setCalls(c);
      setFollowups(f);
      setConsultations(con);
      setInvestors(inv);
      setOpportunities(opp);
      setLoadError(hadError ? 'Some dashboard metrics could not be refreshed from the server.' : null);
    } catch (err: any) {
      console.error('[Dashboard] Failed to load dashboard data', err);
      setLoadError(err?.message || 'Unable to refresh dashboard data from server.');
    }
    // Jamin: the plot cards must reflect the real inventory (holds included), not a stale browser copy.
    if (isJaminTenant(tenant, user)) {
      try {
        const [live, bookings] = await Promise.all([
          jaminApiService.getPlots(),
          jaminApiService.getBookings().catch(() => [] as any[]),
        ]);
        setPlots(live as unknown as Plot[]);
        setJaminBookings(bookings || []);
        return;
      } catch (err) {
        console.warn('[Dashboard] getPlots failed', err);
      }
    }
    setPlots(getStoredPlots());
  };

  // Sync with storage updates, polling interval, and focus/visibility events
  useEffect(() => {
    loadData();
    const handleUpdate = () => {
      if (document.hidden) return;
      loadData();
    };
    const handleVisibilityChange = () => {
      if (!document.hidden) {
        loadData();
      }
    };
    window.addEventListener('nexus_storage_updated', handleUpdate);
    window.addEventListener('focus', handleUpdate);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    const interval = setInterval(() => {
      if (!document.hidden) {
        loadData();
      }
    }, 30000); // 30s auto-refresh when tab is visible

    return () => {
      window.removeEventListener('nexus_storage_updated', handleUpdate);
      window.removeEventListener('focus', handleUpdate);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      clearInterval(interval);
    };
  }, [tenant?.id, user?.id]);

  // ── Role-based scoping (Task 2 & IRM) ────────────────────────────────────
  const roleCode = user?.role?.code;
  const isExec = roleCode === 'sales_executive';
  const isIrm = roleCode === 'irm';

  if (isIrm) {
    return <IrmDashboardView onNavigate={onNavigate} onOpenQuickCreate={onOpenQuickCreate} />;
  }

  const EXCLUDED_PENDING_STATUSES = ['Qualified', 'Converted', 'Follow-up Required', 'Not Interested', 'Junk', 'Wrong Number', 'Lost', 'Closed'];

  const isUserMatch = (agentId?: string | number, agentName?: string) => {
    if (agentId && user?.id && String(agentId) === String(user.id)) return true;
    if (agentName && user?.name && agentName.trim().toLowerCase() === user.name.trim().toLowerCase()) return true;
    return false;
  };

  // Unassigned leads for Admin (leads not yet assigned to any sales rep)
  const unassignedLeads = leads.filter(l => 
    !l.assignedAgentId || 
    l.assignedAgentId === '0' || 
    l.assignmentStatus === 'unassigned'
  );

  const scopedLeads = isExec
    ? leads.filter(l =>
        (isUserMatch(l.assignedAgentId, l.assignedAgentName) || !l.assignedAgentId) &&
        (l.status === 'New' || l.status === 'Contacted')
      )
    : unassignedLeads.filter(l => !EXCLUDED_PENDING_STATUSES.includes(l.status));

  // Pending Leads: Leads assigned to agents that are still in initial leads stage (New for Sales Exec, Interested for IRM)
  const allPendingLeads = leads.filter(l => {
    const isAssigned = Boolean((l.assignedAgentId && l.assignedAgentId !== '0') || l.assignedAgentName) && l.assignmentStatus !== 'unassigned';
    if (!isAssigned) return false;
    if (l.status !== 'New' && l.status !== 'Interested') return false;
    return true;
  });

  const scopedPendingLeads = isIrm
    ? allPendingLeads.filter(l => isUserMatch(l.assignedAgentId, l.assignedAgentName) && l.status === 'Interested')
    : allPendingLeads;

  // IRM "My Leads" KPI — leads assigned to this IRM that are Interested, No Response, Callback, etc.
  const myInterestedLeads = isIrm
    ? leads.filter(l => {
      const s = (l.status || '').trim().toLowerCase();
      return ['interested', 'no response', 'callback', 'new', 'contacted'].includes(s) &&
        isUserMatch(l.assignedAgentId, l.assignedAgentName);
    })
    : [];

  const scopedDeals = isExec
    ? deals.filter(d => isUserMatch(d.assignedAgentId, d.assignedAgentName) || !d.assignedAgentId)
    : deals;

  const scopedCalls = isExec
    ? calls.filter(c => isUserMatch(c.agentId, c.agentName) || !c.agentId)
    : calls;

  const scopedFollowups = isExec
    ? followups.filter(f => isUserMatch(f.assignedAgentId, f.assignedAgentName) || !f.assignedAgentId)
    : followups;

  // Investor domain scoping for IRM (and isExec if applicable)
  const scopedInvestors = (isIrm || isExec)
    ? investors.filter(inv =>
      isUserMatch(inv.assignedAgentId, inv.assignedAgentName) || (!inv.assignedAgentId && !inv.assignedAgentName)
    )
    : investors;

  const scopedOpportunities = (isIrm || isExec)
    ? opportunities.filter(o =>
      isUserMatch(o.assignedAgentId, o.assignedAgentName) ||
      scopedInvestors.some(inv => inv.id === o.investorId)
    )
    : opportunities;

  const scopedConsultations = (isIrm || isExec)
    ? consultations.filter(c =>
      isUserMatch(c.consultantId, c.consultantName) ||
      scopedInvestors.some(inv => inv.id === c.investorId)
    )
    : consultations;

  // ── Derived metrics ──────────────────────────────────────────────────────
  const totalPipelineValue = scopedDeals.reduce((sum, d) => sum + (d.value || 0), 0);
  const overdueFollowups = scopedFollowups.filter(f => {
    if (f.status !== 'Pending') return false;
    if (!f.scheduledAt) return false;
    if (f.scheduledAt.toLowerCase().includes('yesterday')) return true;
    const d = new Date(f.scheduledAt);
    return !isNaN(d.getTime()) && d.getTime() < Date.now();
  });
  const pendingFollowups = scopedFollowups.filter(f => f.status === 'Pending');

  // Task 1a — real "+N this week" delta from scopedLeads.createdAt
  const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const leadsThisWeek = scopedLeads.filter(l => {
    if (!l.createdAt) return false;
    const d = new Date(l.createdAt);
    return !isNaN(d.getTime()) && d.getTime() >= sevenDaysAgo;
  }).length;

  // IRM Derived Metrics
  const parseAumToNumber = (val?: string): number => {
    if (!val) return 0;
    const clean = val.replace(/₹|,|\s/g, '').trim();
    if (!clean) return 0;
    if (clean.toLowerCase().includes('cr') || clean.toLowerCase().includes('crore')) {
      const num = parseFloat(clean);
      return isNaN(num) ? 0 : num * 10000000;
    }
    if (clean.toLowerCase().includes('l') || clean.toLowerCase().includes('lakh') || clean.toLowerCase().includes('lac')) {
      const num = parseFloat(clean);
      return isNaN(num) ? 0 : num * 100000;
    }
    if (clean.toLowerCase().includes('k')) {
      const num = parseFloat(clean);
      return isNaN(num) ? 0 : num * 1000;
    }
    const num = parseFloat(clean);
    return isNaN(num) ? 0 : num;
  };

  const totalCommittedAUM = scopedInvestors.reduce(
    (sum, inv) => sum + parseAumToNumber(inv.committedAUM),
    0
  );

  const activeOpportunities = scopedOpportunities.filter(
    o => o.stage !== 'Closed Lost' && o.stage !== 'Closed Won'
  );
  const committedOppsCount = scopedOpportunities.filter(o => o.stage === 'Committed').length;
  const pipelineOppsCount = activeOpportunities.length - committedOppsCount;

  const upcomingConsultations = scopedConsultations.filter(c => c.status === 'Scheduled');

  const myInterestedLeadsThisWeek = myInterestedLeads.filter(l => {
    if (!l.createdAt) return false;
    const d = new Date(l.createdAt);
    return !isNaN(d.getTime()) && d.getTime() >= sevenDaysAgo;
  }).length;

  // Task 1b — real avg-duration from scopedCalls (same formula as ReportsPage)
  const formatDuration = (seconds: number) => {
    if (!seconds || seconds <= 0) return '0s';
    const mins = Math.trunc(seconds / 60);
    const secs = Math.round(seconds % 60);
    if (mins === 0) return `${secs}s`;
    return `${mins}m ${secs < 10 ? '0' : ''}${secs}s`;
  };
  const connectedCalls = scopedCalls.filter(c => c.duration > 0);
  const totalConnectedDuration = connectedCalls.reduce((sum, c) => sum + (c.duration || 0), 0);
  const avgDuration =
    connectedCalls.length > 0
      ? formatDuration(Math.round(totalConnectedDuration / connectedCalls.length))
      : '0s';

  // Task 4 — missed calls: duration === 0 or disposition === 'No Response'
  const missedCalls = scopedCalls.filter(
    c => c.duration === 0 || c.disposition === 'No Response'
  ).length;

  // Format currency
  const formatCurrency = (val: number) => {
    if (val >= 10000000) return `₹${(val / 10000000).toFixed(2)} Cr`;
    if (val >= 100000) return `₹${(val / 100000).toFixed(1)} L`;
    return `₹${val.toLocaleString('en-IN')}`;
  };

  // Jamin: money tied up in the plot pipeline = plots on hold + bookings still in progress.
  const isJamin = isJaminTenant(tenant, user);
  const holdPlots = (plots as any[]).filter(p => p.status === 'Hold');
  const holdValue = holdPlots.reduce((sum, p) => sum + (Number(p.price ?? p.totalPrice) || 0), 0);
  const activeBookings = jaminBookings.filter(b => !['Cancelled', 'Voided', 'Hold Expired', 'Registration Completed'].includes(b.status));
  const bookingValue = activeBookings.reduce((sum, b) => sum + (Number(b.totalPlotPrice) || 0), 0);
  const jaminPipelineValue = holdValue + bookingValue;

  // ── Task 3 & IRM — label helpers ─────────────────────────────────────────
  const label = {
    activeleads: isExec ? 'MY ACTIVE LEADS' : 'ACTIVE LEADS',
    pendingleads: 'PENDING LEADS',
    pendingfollowups: isExec ? 'MY FOLLOW-UPS' : 'FOLLOW-UPS',
    callslogged: isExec ? 'MY CALLS LOGGED' : 'CALLS LOGGED',
    pipelinevalue: isExec ? 'MY PIPELINE VALUE' : 'PIPELINE VALUE',
    myLeadsKpi: 'MY LEADS',
    bannerSubtitle: isIrm
      ? "Here's your high-net-worth investor portfolio, active opportunities, and advisory schedule."
      : isExec
        ? "Here's your personal pipeline, assigned leads, and today's action items."
        : 'Here is your daily pipeline, incoming inquiries, and pending action items for today.',
    recentLeads: isExec ? 'My Recent Leads' : 'Recent Inbound Leads',
    recentInvestors: 'My Recent Investors',
    followupsTable: isIrm
      ? 'Upcoming Investor Consultations'
      : isExec
        ? 'My Follow-ups & Reminders'
        : 'Scheduled Reminders & Follow-ups',
  };

  return (
    <div className="dashboard-page-container">
      <ErrorAlertBanner message={loadError} onRetry={loadData} />
      {/* Header Banner */}
      <div className="card dashboard-banner">
        <div>
          <div className="dashboard-banner-tag">
            {tenant?.name} • OPERATIONAL SNAPSHOT
          </div>
          <h1 className="dashboard-banner-title">
            Welcome back, {user?.name?.split(' ')[0] || user?.name || 'User'} 👋
          </h1>
          <p className="dashboard-banner-subtitle">
            {label.bannerSubtitle}
          </p>
        </div>

        <div className="dashboard-banner-actions">
          {isIrm ? (
            <>
              <button
                className="btn btn-secondary btn-sm dashboard-banner-btn-secondary"
                onClick={() => onNavigate('investors')}
              >
                <Users size={14} /> View Investors
              </button>
              <button
                className="btn btn-primary btn-sm"
                onClick={() => onOpenQuickCreate('consultation')}
              >
                <Calendar size={14} /> Book Consultation
              </button>
            </>
          ) : (
            <>
              <button
                className="btn btn-secondary btn-sm dashboard-banner-btn-secondary"
                onClick={() => onOpenQuickCreate('lead')}
              >
                <Plus size={14} /> Quick Lead
              </button>
              <button
                className="btn btn-primary btn-sm"
                onClick={() => onOpenQuickCreate('followup')}
              >
                <Calendar size={14} /> Log Follow-up
              </button>
            </>
          )}
        </div>
      </div>

      {/* KPI Cards Row */}
      <div className="dashboard-kpi-grid">
        {isIrm ? (
          <>
            {/* IRM Card 1: My Leads (Interested leads assigned to this agent) */}
            <div className="card card-hover dashboard-kpi-card" onClick={() => onNavigate('leads')}>
              <div className="dashboard-kpi-header">
                <span className="dashboard-kpi-label">{label.myLeadsKpi}</span>
                <div className="dashboard-kpi-icon-box leads">
                  <Users size={18} />
                </div>
              </div>
              <div className="dashboard-kpi-value">
                {myInterestedLeads.length}
              </div>
              <div className="dashboard-kpi-delta-positive">
                <ArrowUpRight size={14} /> +{myInterestedLeadsThisWeek} this week
              </div>
            </div>

            {/* IRM Card 2: Active Opportunities */}
            <div className="card card-hover dashboard-kpi-card" onClick={() => onNavigate('opportunities')}>
              <div className="dashboard-kpi-header">
                <span className="dashboard-kpi-label">ACTIVE OPPORTUNITIES</span>
                <div className="dashboard-kpi-icon-box deals">
                  <TrendingUp size={18} />
                </div>
              </div>
              <div className="dashboard-kpi-value">
                {activeOpportunities.length}
              </div>
              <div className="dashboard-kpi-deals-stat">
                {committedOppsCount > 0
                  ? `${committedOppsCount} Committed • ${pipelineOppsCount} In Pipeline`
                  : `${activeOpportunities.length} open opportunities`}
              </div>
            </div>

            {/* IRM Card 3: Upcoming Consultations */}
            <div className="card card-hover dashboard-kpi-card" onClick={() => onNavigate('consultations')}>
              <div className="dashboard-kpi-header">
                <span className="dashboard-kpi-label">UPCOMING CONSULTATIONS</span>
                <div className="dashboard-kpi-icon-box consultations">
                  <Calendar size={18} />
                </div>
              </div>
              <div className="dashboard-kpi-value">
                {upcomingConsultations.length}
              </div>
              <div className="dashboard-kpi-consultations-stat">
                {upcomingConsultations.length > 0 ? `${upcomingConsultations.length} upcoming this week` : 'No upcoming this week'}
              </div>
            </div>

            {/* IRM Card 4: Committed AUM */}
            <div className="card card-hover dashboard-kpi-card" onClick={() => onNavigate('investors')}>
              <div className="dashboard-kpi-header">
                <span className="dashboard-kpi-label">COMMITTED AUM</span>
                <div className="dashboard-kpi-icon-box plots">
                  <Briefcase size={18} />
                </div>
              </div>
              <div className="dashboard-kpi-value">
                {formatCurrency(totalCommittedAUM)}
              </div>
              <div className="dashboard-kpi-plots-stat">
                Across {scopedInvestors.length} assigned investors
              </div>
            </div>
          </>
        ) : (
          <>
            {/* Card 1: Active Leads */}
            <div className="card card-hover dashboard-kpi-card" onClick={() => onNavigate('leads')}>
              <div className="dashboard-kpi-header">
                <span className="dashboard-kpi-label">{label.activeleads}</span>
                <div className="dashboard-kpi-icon-box leads">
                  <Users size={18} />
                </div>
              </div>
              <div className="dashboard-kpi-value">
                {scopedLeads.length}
              </div>
              <div className="dashboard-kpi-delta-positive">
                <ArrowUpRight size={14} /> {isExec ? `+${leadsThisWeek} this week` : `${unassignedLeads.length} unassigned leads`}
              </div>
            </div>

            {/* Card 2: Pending Leads (Admin only - not for Sales Executive) */}
            {!isExec && (
              <div className="card card-hover dashboard-kpi-card" onClick={() => onNavigate('pending-leads')}>
                <div className="dashboard-kpi-header">
                  <span className="dashboard-kpi-label">{label.pendingleads}</span>
                  <div className="dashboard-kpi-icon-box" style={{ backgroundColor: 'rgba(245, 158, 11, 0.12)', color: '#d97706' }}>
                    <Clock size={18} />
                  </div>
                </div>
                <div className="dashboard-kpi-value">
                  {scopedPendingLeads.length}
                </div>
                <div className="dashboard-kpi-subtext" style={{ fontSize: 12, color: scopedPendingLeads.length > 0 ? '#d97706' : 'var(--text-muted)' }}>
                  {scopedPendingLeads.length > 0 ? 'Awaiting first action / call' : 'All leads in progress'}
                </div>
              </div>
            )}

            {/* Card 3: Follow-ups */}
            <div className="card card-hover dashboard-kpi-card" onClick={() => onNavigate('followups')}>
              <div className="dashboard-kpi-header">
                <span className="dashboard-kpi-label">{label.pendingfollowups}</span>
                <div className="dashboard-kpi-icon-box followups">
                  <Calendar size={18} />
                </div>
              </div>
              <div className="dashboard-kpi-value">
                {pendingFollowups.length}
              </div>
              <div className={`dashboard-kpi-followup-status ${overdueFollowups.length > 0 ? 'overdue' : 'on-time'}`}>
                {overdueFollowups.length > 0 ? (
                  <>
                    <AlertCircle size={14} /> {overdueFollowups.length} overdue item!
                  </>
                ) : (
                  'All scheduled on time'
                )}
              </div>
            </div>

            {/* Card 3: Calls Logged */}
            <div className="card card-hover dashboard-kpi-card" onClick={() => onNavigate('call-history')}>
              <div className="dashboard-kpi-header">
                <span className="dashboard-kpi-label">{label.callslogged}</span>
                <div className="dashboard-kpi-icon-box calls">
                  <PhoneCall size={18} />
                </div>
              </div>
              <div className="dashboard-kpi-value">
                {scopedCalls.length}
              </div>
              {/* Task 4 — Missed Calls inline stat for Sales Executive */}
              {isExec ? (
                <div className="dashboard-kpi-exec-row">
                  <span className="dashboard-kpi-subtext">
                    Avg duration: {avgDuration}
                  </span>
                  <span className={`dashboard-missed-pill ${missedCalls > 0 ? 'has-missed' : 'none'}`}>
                    <PhoneMissed size={11} />
                    {missedCalls} missed
                  </span>
                </div>
              ) : (
                <div className="dashboard-kpi-subtext">
                  Avg duration: {avgDuration}
                </div>
              )}
            </div>

            {/* Card 4: Pipeline Value */}
            {!isExec && (
              <div className="card card-hover dashboard-kpi-card" onClick={() => onNavigate('pipeline')}>
                <div className="dashboard-kpi-header">
                  <span className="dashboard-kpi-label">{label.pipelinevalue}</span>
                  <div className="dashboard-kpi-icon-box deals">
                    <TrendingUp size={18} />
                  </div>
                </div>
                <div className="dashboard-kpi-value">
                  {formatCurrency(isJamin ? jaminPipelineValue : totalPipelineValue)}
                </div>
                <div className="dashboard-kpi-deals-stat">
                  {isJamin
                    ? `${holdPlots.length} on hold · ${activeBookings.length} booking${activeBookings.length === 1 ? '' : 's'} in progress`
                    : `${scopedDeals.length} active deals`}
                </div>
              </div>
            )}

            {/* Tenant Specific 5th Card — plots (not scoped per-agent per spec) */}
            {enabledFeatures.includes(FEATURES.PROPERTIES) && (
              <div className="card card-hover dashboard-kpi-card" onClick={() => onNavigate('plots')}>
                <div className="dashboard-kpi-header">
                  <span className="dashboard-kpi-label">PLOT INVENTORY</span>
                  <div className="dashboard-kpi-icon-box plots">
                    <MapPin size={18} />
                  </div>
                </div>
                {isJamin ? (
                  <>
                    {/* Jamin: only what is on hold - the number of plots and their value */}
                    <div className="dashboard-kpi-value">{holdPlots.length}</div>
                    <div className="dashboard-kpi-plots-stat">
                      {holdPlots.length === 1 ? 'plot' : 'plots'} currently on Hold{holdValue > 0 ? ` · ${formatCurrency(holdValue)} held` : ''}
                    </div>
                  </>
                ) : (
                  <>
                    <div className="dashboard-kpi-value">
                      {plots.filter((p: Plot) => p.status === 'Available').length}{' '}
                      <span className="dashboard-kpi-plots-total">/ {plots.length}</span>
                    </div>
                    <div className="dashboard-kpi-plots-stat">
                      {plots.filter((p: Plot) => p.status === 'Hold').length} currently on Hold
                    </div>
                  </>
                )}
              </div>
            )}

            {enabledFeatures.includes(FEATURES.INVESTORS) && (
              <div className="card card-hover dashboard-kpi-card" onClick={() => onNavigate('consultations')}>
                <div className="dashboard-kpi-header">
                  <span className="dashboard-kpi-label">CONSULTATIONS</span>
                  <div className="dashboard-kpi-icon-box consultations">
                    <Calendar size={18} />
                  </div>
                </div>
                <div className="dashboard-kpi-value">
                  {consultations.length}
                </div>
                <div className="dashboard-kpi-consultations-stat">
                  {consultations.filter(c => c.status === 'Scheduled').length} upcoming this week
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Main Split Row: Recent Inquiries & Actionable Followups */}
      <div className="dashboard-split-grid">
        {isIrm ? (
          /* Recent Investors Table for IRM */
          <div className="card dashboard-split-card">
            <div className="dashboard-split-header">
              <div>
                <h3 className="dashboard-split-title">{label.recentInvestors}</h3>
                <p className="dashboard-split-subtitle">High-net-worth portfolio relationships</p>
              </div>
              <button className="btn btn-ghost btn-sm" onClick={() => onNavigate('investors')}>
                View All Investors &rarr;
              </button>
            </div>

            <div className="dashboard-table-container">
              <table className="dashboard-table">
                <thead>
                  <tr className="dashboard-table-thead-tr">
                    <th className="dashboard-table-th">Investor</th>
                    <th className="dashboard-table-th">Status</th>
                    <th className="dashboard-table-th">Committed AUM</th>
                    {canPlaceCalls(user) && <th className="dashboard-table-th right">Quick Call</th>}
                  </tr>
                </thead>
                <tbody>
                  {scopedInvestors.slice(0, 4).map(inv => (
                    <tr key={inv.id} className="dashboard-table-tbody-tr">
                      <td className="dashboard-table-td">
                        <div className="dashboard-contact-name">{inv.name}</div>
                        <div className="dashboard-contact-meta">{inv.phone}{isExec ? '' : ` • ${inv.preferredAssetClass || 'Equity & Commercial'}`}</div>
                      </td>
                      <td className="dashboard-table-td">
                        <StatusChip status={inv.status} size="sm" />
                      </td>
                      <td className="dashboard-table-td">
                        <span style={{ fontWeight: 600, color: 'var(--text-primary)', fontSize: '13px' }}>
                          {inv.committedAUM || inv.investmentCapacity || '—'}
                        </span>
                      </td>
                      {canPlaceCalls(user) && (
                        <td className="dashboard-table-td right">
                          <button
                            className="btn btn-call btn-sm btn-icon dashboard-call-btn"
                            title={`Call ${inv.name}`}
                            onClick={() => initiateCall(inv.name, inv.phone, 'customer', inv.id)}
                          >
                            <Phone size={13} />
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                  {scopedInvestors.length === 0 && (
                    <tr>
                      <td colSpan={canPlaceCalls(user) ? 4 : 3} style={{ textAlign: 'center', padding: '24px', color: 'var(--text-muted)' }}>
                        No assigned investors found.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          /* Recent Leads Table for Non-IRM */
          <div className="card dashboard-split-card">
            <div className="dashboard-split-header">
              <div>
                <h3 className="dashboard-split-title">{label.recentLeads}</h3>
                <p className="dashboard-split-subtitle">Click phone icon to dial immediately</p>
              </div>
              <button className="btn btn-ghost btn-sm" onClick={() => onNavigate('leads')}>
                View All Leads &rarr;
              </button>
            </div>

            <div className="dashboard-table-container">
              <table className="dashboard-table">
                <thead>
                  <tr className="dashboard-table-thead-tr">
                    <th className="dashboard-table-th">Contact</th>
                    <th className="dashboard-table-th">Status</th>
                    <th className="dashboard-table-th">Priority</th>
                    {canPlaceCalls(user) && <th className="dashboard-table-th right">Quick Call</th>}
                  </tr>
                </thead>
                <tbody>
                  {scopedLeads.slice(0, 4).map(l => (
                    <tr key={l.id} className="dashboard-table-tbody-tr">
                      <td className="dashboard-table-td">
                        <div className="dashboard-contact-name">{l.name}</div>
                        <div className="dashboard-contact-meta">{l.phone} • {l.location}</div>
                      </td>
                      <td className="dashboard-table-td">
                        <StatusChip status={l.status} size="sm" />
                      </td>
                      <td className="dashboard-table-td">
                        <StatusChip status={l.priority} size="sm" />
                      </td>
                      {canPlaceCalls(user) && (
                        <td className="dashboard-table-td right">
                          <button
                            className="btn btn-call btn-sm btn-icon dashboard-call-btn"
                            title={`Call ${l.name}`}
                            onClick={() => initiateCall(l.name, l.phone, 'lead', l.id)}
                          >
                            <Phone size={13} />
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                  {scopedLeads.length === 0 && (
                    <tr>
                      <td colSpan={canPlaceCalls(user) ? 4 : 3} style={{ textAlign: 'center', padding: '24px', color: 'var(--text-muted)' }}>
                        {isExec ? 'No active leads assigned yet.' : 'No inbound leads found.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {isIrm ? (
          /* Upcoming Investor Consultations for IRM */
          <div className="card dashboard-split-card">
            <div className="dashboard-split-header">
              <div>
                <h3 className="dashboard-split-title">{label.followupsTable}</h3>
                <p className="dashboard-split-subtitle">Scheduled advisory & portfolio sessions</p>
              </div>
              <button className="btn btn-ghost btn-sm" onClick={() => onNavigate('consultations')}>
                View All &rarr;
              </button>
            </div>

            <div className="dashboard-followups-list">
              {upcomingConsultations.slice(0, 4).map(c => (
                <div key={c.id} className="dashboard-followup-item">
                  <div>
                    <div className="dashboard-followup-contact">
                      <span className="dashboard-followup-name">{c.investorName}</span>
                      <StatusChip status={c.status} size="sm" />
                    </div>
                    <p className="dashboard-followup-notes">
                      {c.agenda}
                    </p>
                    <div className="dashboard-followup-schedule">
                      ⏰ {formatSmartScheduleDate(c.scheduledAt)} • Advisor: {c.consultantName}
                    </div>
                  </div>

                  {canPlaceCalls(user) && (
                    <button
                      className="btn btn-call btn-sm"
                      onClick={() => initiateCall(c.investorName, c.investorPhone, 'customer', c.investorId)}
                    >
                      <Phone size={13} /> Call
                    </button>
                  )}
                </div>
              ))}
              {upcomingConsultations.length === 0 && (
                <div style={{ textAlign: 'center', padding: '24px', color: 'var(--text-muted)' }}>
                  No upcoming consultations scheduled
                </div>
              )}
            </div>
          </div>
        ) : (
          /* Due Follow-ups & Reminders for Non-IRM */
          <div className="card dashboard-split-card">
            <div className="dashboard-split-header">
              <div>
                <h3 className="dashboard-split-title">{label.followupsTable}</h3>
                <p className="dashboard-split-subtitle">Critical agent engagement tasks</p>
              </div>
              <button className="btn btn-ghost btn-sm" onClick={() => onNavigate('followups')}>
                View All &rarr;
              </button>
            </div>

            <div className="dashboard-followups-list">
              {pendingFollowups.slice(0, 4).map(f => (
                <div key={f.id} className="dashboard-followup-item">
                  <div>
                    <div className="dashboard-followup-contact">
                      <span className="dashboard-followup-name">{f.contactName}</span>
                      <StatusChip status={f.priority} size="sm" />
                    </div>
                    <p className="dashboard-followup-notes">
                      {f.notes}
                    </p>
                    <div className="dashboard-followup-schedule">
                      ⏰ {formatSmartScheduleDate(f.scheduledAt)} • Assignee: {f.assignedAgentName}
                    </div>
                  </div>

                  {canPlaceCalls(user) && (
                    <button
                      className="btn btn-call btn-sm"
                      onClick={() => initiateCall(f.contactName, f.contactPhone, 'lead', f.contactId)}
                    >
                      <Phone size={13} /> Call Now
                    </button>
                  )}
                </div>
              ))}
              {pendingFollowups.length === 0 && (
                <div style={{ textAlign: 'center', padding: '24px', color: 'var(--text-muted)' }}>
                  No pending follow-ups scheduled
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};