import React, { useState, useEffect } from 'react';
import {
  Briefcase,
  Plus,
  Phone,
  Edit2,
  Trash2,
  ArrowRight,
  Mail,
  MapPin,
  Clock,
  CheckCircle,
  FileText,
  AlertCircle,
} from 'lucide-react';
import {
  validateInvestmentAmount,
  formatIndianCurrencyWords,
  INVESTMENT_ROUTE_LIMITS,
  InvestmentRouteKey,
} from '../../constants/investmentRoutes';
import { FUND_DETAILS_DATA } from '../../constants/fundDetails';
import { InvestmentOpportunity, Investor, Deal, DealActivity, CallRecord, Consultation, Followup } from '../../types';
import { useAuth } from '../../context/AuthContext';
import { useCall } from '../../context/CallContext';
import { useTheme } from '../../context/ThemeContext';
import { storageService } from '../../services/storageService';
import {
  getOpportunities,
  saveOpportunity as apiSaveOpportunity,
  deleteOpportunity as apiDeleteOpportunity,
  getInvestors,
  getDeals,
  getCalls,
  getConsultations,
  getFollowups,
  saveDeal as apiSaveDeal,
  addDealActivity as apiAddDealActivity,
  saveInvestor as apiSaveInvestor,
  persistDeal,
} from '../../services/ghlApiService';
import { DataTable, Column, RowAction } from '../../components/common/DataTable';
import { StatusChip } from '../../components/common/StatusChip';
import { FilterBar } from '../../components/common/FilterBar';
import { Modal } from '../../components/common/Modal';
import { ErrorAlertBanner } from '../../components/common/ErrorAlertBanner';
import { canPlaceCalls } from '../../utils/agentRoleUtils';
import { markRouteSeen, markSeenIds } from '../../components/layout/Sidebar';
import './OpportunitiesPage.css';
import { apiClient } from '../../services/apiClient';
import { investmentService, type SuggestedAmount } from '../../services/investmentService';
import { formatAmountInWords } from '../../utils/amountWords';

// ─── Stage enum (full ordered list) ─────────────────────────────────────────
const STAGES: InvestmentOpportunity['stage'][] = [
  'Enquiry',
  'Contacted',
  'Consultation',
  'Qualified',
  'Opportunity',
  'Committed',
  'Closed Won',
  'Closed Lost',
];

const stageOptions = STAGES.map(s => ({ value: s, label: s }));

// ─── Form state shape ────────────────────────────────────────────────────────
interface OppForm {
  title: string;
  investorId: string;
  investorName: string;
  stage: InvestmentOpportunity['stage'];
  targetAmount: string;
  committedAmount: string;
  assignedAgentId: string;
  assignedAgentName: string;
  expectedCloseDate: string;
  notes: string;
}

const BLANK_OPP_FORM: OppForm = {
  title: '',
  investorId: '',
  investorName: '',
  stage: 'Enquiry',
  targetAmount: '',
  committedAmount: '',
  assignedAgentId: '',
  assignedAgentName: '',
  expectedCloseDate: '',
  notes: '',
};

// ─── Component ───────────────────────────────────────────────────────────────
export const OpportunitiesPage: React.FC = () => {
  const { tenant, user } = useAuth();
  const { initiateCall } = useCall();
  const { theme } = useTheme();

  const roleCode = (user?.role?.code || '').toLowerCase();
  const isExec = roleCode === 'sales_executive';
  const isIrm = roleCode === 'irm';
  const isGhl =
    tenant?.slug === 'ghl' ||
    tenant?.id === 't-ghl-01' ||
    tenant?.id === '1' ||
    tenant?.name === 'GHL India Ventures' ||
    user?.companySlug === 'ghl' ||
    user?.companyName === 'GHL India Ventures';
  const isGhlIrm = isIrm && isGhl;
  const isGhlAdmin =
    isGhl &&
    ['company_admin', 'admin', 'super_admin', 'ghl_admin'].includes(roleCode);

  // ── Core data ─────────────────────────────────────────────────────────────
  const [opps, setOpps] = useState<InvestmentOpportunity[]>([]);
  const [investors, setInvestors] = useState<Investor[]>([]);
  const [deals, setDeals] = useState<Deal[]>([]);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  };

  // ── Filters ───────────────────────────────────────────────────────────────
  const [stageFilter, setStageFilter] = useState('All');
  const [agentFilter, setAgentFilter] = useState('All');

  // ── Create / Edit modal ───────────────────────────────────────────────────
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingOpp, setEditingOpp] = useState<InvestmentOpportunity | null>(null);
  const [form, setForm] = useState<OppForm>(BLANK_OPP_FORM);
  const [formErrors, setFormErrors] = useState<Partial<Record<keyof OppForm, string>>>({});

  // ── Move Stage mini-modal ─────────────────────────────────────────────────
  const [stageModalOpp, setStageModalOpp] = useState<InvestmentOpportunity | null>(null);
  const [newStage, setNewStage] = useState<InvestmentOpportunity['stage']>('Enquiry');

  // ── IRM Customer Detail Modal state ───────────────────────────────────────
  const [detailDeal, setDetailDeal] = useState<Deal | null>(null);
  const [liveKycData, setLiveKycData] = useState<any>(null);
  const [isKycLoading, setIsKycLoading] = useState<boolean>(false);
  const [amountInput, setAmountInput] = useState<string>('');
  const [isEditingAmount, setIsEditingAmount] = useState<boolean>(false);
  // An amount that is already known for this person (lead, investor record, earlier investment). Only a suggestion.
  const [amountSuggestion, setAmountSuggestion] = useState<SuggestedAmount | null>(null);
  const [showConfirmDialog, setShowConfirmDialog] = useState<boolean>(false);
  const [amountError, setAmountError] = useState<string | null>(null);
  const [selectedFundTab, setSelectedFundTab] = useState<'debenture' | 'direct_aif'>('debenture');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [allCalls, setAllCalls] = useState<CallRecord[]>([]);
  const [allConsultations, setAllConsultations] = useState<Consultation[]>([]);
  const [allFollowups, setAllFollowups] = useState<Followup[]>([]);
  const [activeDossierTab, setActiveDossierTab] = useState<'all' | 'basic' | 'identity' | 'bank' | 'demat' | 'nominees'>('all');
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const copyToClipboard = (text: string, fieldKey: string) => {
    if (!text) return;
    navigator.clipboard.writeText(text);
    setCopiedField(fieldKey);
    setTimeout(() => setCopiedField(null), 2000);
  };

  const isDark = theme === 'dark';

  // ── Data loading ──────────────────────────────────────────────────────────
  const loadData = async () => {
    try {
      setLoadError(null);
      const [oppsData, investorsData, dealsData, callsData, consultationsData, followupsData] = await Promise.all([
        getOpportunities(tenant?.id),
        getInvestors(tenant?.id),
        getDeals(tenant?.id),
        getCalls(tenant?.id).catch(() => storageService.getCalls(tenant?.id) || []),
        getConsultations(tenant?.id).catch(() => storageService.getConsultations(tenant?.id) || []),
        getFollowups(tenant?.id).catch(() => storageService.getFollowups(tenant?.id) || []),
      ]);
      setOpps(oppsData || []);
      setInvestors(investorsData || []);
      setDeals(dealsData || []);
      const uid = user?.id ? String(user.id) : (user?.email ? user.email.toLowerCase().trim() : '');
      const tenantId = tenant?.id || tenant?.slug || 'ghl';
      markRouteSeen(tenantId, uid, 'opportunities', oppsData || [], (o: any) => String(o.id));
      setAllCalls(callsData || []);
      setAllConsultations(consultationsData || []);
      setAllFollowups(followupsData || []);
      setDetailDeal(prev => {
        if (!prev) return null;
        const fresh = (dealsData || []).find(d => d.id === prev.id);
        return fresh || prev;
      });
    } catch (err: any) {
      console.error('Failed to load opportunities data:', err);
      setOpps([]);
      setInvestors([]);
      setDeals([]);
      setLoadError(err?.message || 'Failed to load investment opportunities from server.');
    }
  };

  useEffect(() => {
    loadData();
    let timeoutId: any;
    const handleUpdate = () => {
      clearTimeout(timeoutId);
      timeoutId = setTimeout(() => {
        loadData();
      }, 300);
    };
    window.addEventListener('nexus_storage_updated', handleUpdate);
    return () => {
      clearTimeout(timeoutId);
      window.removeEventListener('nexus_storage_updated', handleUpdate);
    };
  }, [tenant?.id]);

  // ── Role-based scoping ────────────────────────────────────────────────────
  const scopedOpps = isExec
    ? opps.filter(
      o =>
        (o.assignedAgentId && o.assignedAgentId === user?.id) ||
        (o.assignedAgentName && o.assignedAgentName === user?.name),
    )
    : opps;

  // ── Filter options ────────────────────────────────────────────────────────
  const agentOptions = Array.from(new Set(scopedOpps.map(o => o.assignedAgentName)))
    .filter(Boolean)
    .map(name => ({ value: name, label: name }));

  // ── Filtered list ─────────────────────────────────────────────────────────
  const filteredOpps = scopedOpps.filter(o => {
    if (stageFilter !== 'All' && o.stage !== stageFilter) return false;
    if (agentFilter !== 'All' && o.assignedAgentName !== agentFilter) return false;
    return true;
  });

  // ── Currency formatter ────────────────────────────────────────────────────
  const formatCurrency = (val: number) => {
    if (val >= 10000000) return `₹${(val / 10000000).toFixed(2)} Cr`;
    if (val >= 100000) return `₹${(val / 100000).toFixed(1)} L`;
    return `₹${val.toLocaleString('en-IN')}`;
  };

  // ── Modal helpers ─────────────────────────────────────────────────────────
  const openNewModal = () => {
    setEditingOpp(null);
    setForm({
      ...BLANK_OPP_FORM,
      assignedAgentId: isExec ? (user?.id ?? '') : '',
      assignedAgentName: isExec ? (user?.name ?? '') : '',
    });
    setFormErrors({});
    setIsModalOpen(true);
  };

  const openEditModal = (o: InvestmentOpportunity) => {
    setEditingOpp(o);
    setForm({
      title: o.title,
      investorId: o.investorId,
      investorName: o.investorName,
      stage: o.stage,
      targetAmount: String(o.targetAmount),
      committedAmount: String(o.committedAmount),
      assignedAgentId: o.assignedAgentId?.toString() || '',
      assignedAgentName: o.assignedAgentName,
      expectedCloseDate: o.expectedCloseDate,
      notes: o.notes,
    });
    setFormErrors({});
    setIsModalOpen(true);
  };

  const closeModal = () => {
    setIsModalOpen(false);
    setEditingOpp(null);
    setForm(BLANK_OPP_FORM);
    setFormErrors({});
  };

  const setField = <K extends keyof OppForm>(key: K, value: OppForm[K]) => {
    setForm(prev => ({ ...prev, [key]: value }));
    if (formErrors[key]) setFormErrors(prev => ({ ...prev, [key]: undefined }));
  };

  const handleSaveOpp = async () => {
    const errors: Partial<Record<keyof OppForm, string>> = {};
    if (!form.title.trim()) errors.title = 'Title is required.';
    if (!form.investorId) errors.investorId = 'Please select an investor.';
    if (Object.keys(errors).length > 0) {
      setFormErrors(errors);
      return;
    }

    const now = new Date().toISOString().split('T')[0];
    const opp: InvestmentOpportunity = {
      id: editingOpp ? editingOpp.id : `opp-${Date.now()}`,
      companyId: tenant?.id ?? '',
      title: form.title.trim(),
      investorId: form.investorId,
      investorName: form.investorName,
      stage: form.stage,
      targetAmount: parseFloat(form.targetAmount) || 0,
      committedAmount: parseFloat(form.committedAmount) || 0,
      assignedAgentId: form.assignedAgentId.trim() || (user?.id ?? ''),
      assignedAgentName: form.assignedAgentName.trim() || (user?.name ?? ''),
      expectedCloseDate: form.expectedCloseDate || now,
      notes: form.notes.trim(),
    };

    try {
      await apiSaveOpportunity(opp);
      closeModal();
      showToast('Opportunity saved successfully.');
    } catch (err: any) {
      console.error('Failed to save opportunity:', err);
      showToast(err?.message || 'Failed to save opportunity.');
    }
  };

  // ── Delete handler ────────────────────────────────────────────────────────
  const handleDeleteOpp = async (o: InvestmentOpportunity) => {
    if (!window.confirm(`Delete opportunity "${o.title}"? This cannot be undone.`)) return;
    try {
      await apiDeleteOpportunity(o.id);
      showToast('Opportunity deleted.');
    } catch (err: any) {
      console.error('Failed to delete opportunity:', err);
      showToast(err?.message || 'Failed to delete opportunity.');
    }
  };

  // ── Move Stage handlers ───────────────────────────────────────────────────
  const openStageModal = (o: InvestmentOpportunity) => {
    setStageModalOpp(o);
    setNewStage(o.stage);
  };

  const handleMoveStage = async () => {
    if (!stageModalOpp) return;
    try {
      await apiSaveOpportunity({ ...stageModalOpp, stage: newStage });
      setStageModalOpp(null);
      showToast(`Stage updated to ${newStage}.`);
    } catch (err: any) {
      console.error('Failed to move opportunity stage:', err);
      showToast(err?.message || 'Failed to update opportunity stage.');
    }
  };

  // ── Table columns ─────────────────────────────────────────────────────────
  const columns: Column<InvestmentOpportunity>[] = [
    {
      key: 'title',
      header: 'Commercial Asset / Tranche',
      sortable: true,
      render: o => (
        <div>
          <div className="opp-title-primary">{o.title}</div>
          <div className="opp-notes-sub">{o.notes}</div>
        </div>
      ),
    },
    {
      key: 'investorName',
      header: 'Lead Institutional Backer',
      sortable: true,
      render: o => <span className="opp-investor-text">{o.investorName}</span>,
    },
    {
      key: 'targetAmount',
      header: 'Target Tranche',
      sortable: true,
      render: o => <span className="opp-target-text">{formatCurrency(o.targetAmount)}</span>,
    },
    {
      key: 'committedAmount',
      header: 'Committed Capital',
      sortable: true,
      render: o => <span className="opp-committed-text">{formatCurrency(o.committedAmount)}</span>,
    },
    {
      key: 'stage',
      header: 'Syndicate Stage',
      sortable: true,
      render: o => <StatusChip status={o.stage} size="sm" />,
    },
    {
      key: 'assignedAgentName',
      header: 'Wealth Manager',
      render: o => <span style={{ fontSize: 12 }}>{o.assignedAgentName}</span>,
    },
    {
      key: 'expectedCloseDate',
      header: 'Target Execution',
      sortable: true,
    },
  ];

  // ── Row actions ───────────────────────────────────────────────────────────
  const rowActions: RowAction<InvestmentOpportunity>[] = [
    {
      label: 'Call Customer',
      icon: <Phone size={14} color="#059669" style={{ marginRight: 6 }} />,
      onClick: o => {
        const inv = investors.find(i => i.id === o.investorId);
        if (inv) initiateCall(inv.name, inv.phone, 'customer', inv.id, undefined, 'opportunities');
      },
      hidden: () => !canPlaceCalls(user),
    },
    {
      label: 'Edit',
      icon: <Edit2 size={14} color="var(--primary-600)" style={{ marginRight: 6 }} />,
      onClick: o => openEditModal(o),
      hidden: () => isGhlAdmin,
    },
    {
      label: 'Move Stage',
      icon: <ArrowRight size={14} style={{ marginRight: 6 }} />,
      onClick: o => openStageModal(o),
      hidden: () => isGhlAdmin,
    },
    {
      label: 'Delete',
      icon: <Trash2 size={14} color="#dc2626" style={{ marginRight: 6 }} />,
      onClick: o => handleDeleteOpp(o),
      hidden: () => isIrm || isGhlAdmin,
    },
  ];

  // ── IRM Stage & Investor Type Handlers ─────────────────────────────────────
  const isScopedAgent = isIrm || isExec;
  const myNameLower = (user?.name || '').toLowerCase().trim();
  const myIdStr = user?.id ? String(user.id) : '';
  const scopedOpportunitiesDeals = isScopedAgent
    ? deals.filter(d => {
      const agentId = d.assignedAgentId ? String(d.assignedAgentId) : '';
      const agentName = (d.assignedAgentName || '').toLowerCase().trim();
      if (myIdStr && agentId === myIdStr) return true;
      if (myNameLower && (agentName === myNameLower || agentName.includes(myNameLower) || myNameLower.includes(agentName))) return true;
      if (!agentId && !agentName) return true;
      return false;
    })
    : deals;
  const irmDeals = scopedOpportunitiesDeals.filter(d => d.stage === 'investment_opportunity');


  const handleAdvanceToConverted = async (deal: Deal) => {
    // 1. Create or link Investor record in DB with stable ID
    let linkedInvestorId = deal.customerId && !deal.customerId.startsWith('lead-') && !deal.customerId.startsWith('cust-') ? deal.customerId : '';

    // Check if an investor already exists with this phone or email or customerId
    const fDigits = (deal.phone || '').replace(/\D/g, '').slice(-10);
    const existingInv = investors.find(inv => {
      if (linkedInvestorId && String(inv.id) === String(linkedInvestorId)) return true;
      const invDigits = (inv.phone || '').replace(/\D/g, '').slice(-10);
      if (fDigits && invDigits && invDigits === fDigits) return true;
      if (deal.email && inv.email && inv.email.toLowerCase() === deal.email.toLowerCase()) return true;
      return false;
    });

    const isKnownInvestorId = Boolean(linkedInvestorId && investors.some(inv => String(inv.id) === String(linkedInvestorId)));
    const targetInvestorId = existingInv ? existingInv.id : (isKnownInvestorId ? linkedInvestorId : '');

    const investorPayload: Investor = {
      id: targetInvestorId,
      companyId: tenant?.id || '',
      name: deal.customerName,
      phone: deal.phone || '',
      email: deal.email || '',
      status: 'Active Investor',
      investmentCapacity: deal.investmentRange || '',
      preferredAssetClass:
        (deal.preferredAssetClass && deal.preferredAssetClass !== '—' && deal.preferredAssetClass.toLowerCase() !== 'not specified' ? deal.preferredAssetClass : '') ||
        (deal.investmentRoute === 'direct_aif' ? 'Direct AIF' : deal.investmentRoute === 'debenture' ? 'Debenture' : '') ||
        (deal.investorType?.toLowerCase().includes('direct') ? 'Direct AIF' : deal.investorType?.toLowerCase().includes('debenture') ? 'Debenture' : ''),
      assignedAgentId: deal.assignedAgentId || user?.id || '',
      assignedAgentName: deal.assignedAgentName || user?.name || '',
      referralSource: 'IRM Pipeline',
      notes: deal.notes || (deal.value ? `Converted from Investment Opportunity. Investment Amount: ₹${(deal.value || 0).toLocaleString('en-IN')}` : ''),
      committedAUM: deal.value ? String(deal.value) : (deal.investmentRange || ''),
      investmentMandate: deal.investorType || '',
      riskTolerance: undefined,
      createdAt: existingInv?.createdAt || new Date().toISOString(),
    };

    let savedInvestor: Investor | null = null;
    try {
      savedInvestor = await apiSaveInvestor(investorPayload);
    } catch (err) {
      console.warn('[OpportunitiesPage] API saveInvestor failed:', err);
    }

    const finalCustomerId = savedInvestor?.id ? String(savedInvestor.id) : (existingInv?.id ? String(existingInv.id) : deal.customerId);

    // 2. Update deal to 'converted' stage with stable linked customerId
    const updatedDeal: Deal = {
      ...deal,
      stage: 'converted',
      customerId: finalCustomerId,
      stageEnteredAt: new Date().toISOString(),
    };
    try {
      await persistDeal(updatedDeal);
    } catch (err) {
      console.warn('[OpportunitiesPage] API saveDeal (convert) failed:', err);
      showToast('Failed to update deal stage');
      return;
    }

    // 3. Log activity
    const activity: DealActivity = {
      id: `act-${Date.now()}`,
      dealId: deal.id,
      companyId: tenant?.id || '',
      type: 'stage_change',
      fromStage: 'investment_opportunity',
      toStage: 'converted',
      text: `Investment Opportunity → Investor 360 (Investment Amount: ₹${(deal.value || 0).toLocaleString('en-IN')})`,
      loggedByName: user?.name || 'IRM User',
      loggedByRole: 'IRM',
      timestamp: new Date().toISOString(),
    };
    try {
      await apiAddDealActivity(activity);
    } catch (err) {
      console.warn('[OpportunitiesPage] API addDealActivity failed:', err);
      storageService.addDealActivity(activity);
    }

    loadData();
    showToast(`✓ ${deal.customerName} is now an Investor! Moved to Investors 360.`);
  };

  const getDealDaysInStage = (deal: Deal) => {
    const timestamp = deal.stageEnteredAt || deal.createdAt;
    if (!timestamp) return 0;
    const time = new Date(timestamp).getTime();
    if (Number.isNaN(time)) return 0;
    const diffMs = new Date().getTime() - time;
    const days = Math.trunc(diffMs / (1000 * 60 * 60 * 24));
    return Math.max(0, days);
  };

  // Helper to resolve route key from deal
  const getDealRouteKey = (deal: Deal | null): 'debenture' | 'direct_aif' => {
    if (!deal) return 'debenture';
    if (deal.investmentRoute === 'direct_aif' || deal.investmentRoute === 'debenture') {
      return deal.investmentRoute;
    }
    const invType = (deal.investorType || '').toLowerCase();
    if (invType.includes('direct') || invType.includes('aif - direct')) {
      return 'direct_aif';
    }
    return 'debenture';
  };

  // ── IRM Customer Detail & Investment Amount Handlers ───────────────────────
  const handleOpenDetailModal = (deal: Deal) => {
    setDetailDeal(deal);
    setAmountInput(deal.value ? String(deal.value) : '');
    setAmountSuggestion(null);
    setIsEditingAmount(false);
    setShowConfirmDialog(false);
    setAmountError(null);
    const initialRoute = getDealRouteKey(deal);
    setSelectedFundTab(initialRoute);

    // No amount on this deal yet: offer one that is already recorded for the same person. It is only pre-filled in
    // the box; nothing is saved until the user confirms it, and the user can change it.
    if (!deal.value && !deal.investmentAmountConfirmed) {
      void investmentService.suggestedAmount(deal.id).then(s => {
        if (!s) return;
        setAmountSuggestion(s);
        setAmountInput(prev => (prev && prev.trim() !== '' ? prev : String(s.amount)));
        const res = validateInvestmentAmount(String(s.amount), initialRoute);
        setAmountError(res.isValid ? null : (res.error || null));
      });
    }
  };

  const handleCloseDetailModal = () => {
    setDetailDeal(null);
    setAmountSuggestion(null);
    setIsEditingAmount(false);
    setShowConfirmDialog(false);
    setAmountError(null);
  };

  const handleAmountChange = (val: string) => {
    setAmountInput(val);
    const route = getDealRouteKey(detailDeal);
    if (!val || val.trim() === '') {
      setAmountError('Please enter an investment amount.');
      return;
    }
    const res = validateInvestmentAmount(val, route);
    setAmountError(res.isValid ? null : (res.error || null));
  };

  const handleEditAmount = async () => {
    if (!detailDeal) return;
    const currentRoute = getDealRouteKey(detailDeal);
    const updatedDeal: Deal = {
      ...detailDeal,
      investmentAmountConfirmed: false,
    };
    try {
      await persistDeal(updatedDeal);
    } catch (e) {
      console.error("Error saving deal:", e);
      showToast('Failed to update deal');
    }
    setDetailDeal(updatedDeal);
    setIsEditingAmount(true);
    const currentVal = detailDeal.value ? String(detailDeal.value) : '';
    setAmountInput(currentVal);
    if (currentVal) {
      const res = validateInvestmentAmount(currentVal, currentRoute);
      setAmountError(res.isValid ? null : (res.error || null));
    } else {
      setAmountError(null);
    }
    loadData();
  };

  const handleConfirmAmount = async () => {
    if (!detailDeal) return;
    const currentRoute = getDealRouteKey(detailDeal);
    const validationResult = validateInvestmentAmount(amountInput, currentRoute);
    if (!validationResult.isValid) {
      setAmountError(validationResult.error || 'Invalid investment amount.');
      showToast(validationResult.error || 'Invalid investment amount.');
      setShowConfirmDialog(false);
      return;
    }

    const numericAmount = parseFloat(amountInput) || 0;
    const updatedDeal: Deal = {
      ...detailDeal,
      value: numericAmount,
      investmentAmountConfirmed: true,
      investmentRoute: currentRoute,
      investorType: currentRoute === 'debenture' ? 'Alternate route to Invest in AIF via Debenture' : 'Direct AIF',
      customFields: {
        ...(detailDeal.customFields || {}),
        investmentRoute: currentRoute,
      },
    };

    // Save investment amount confirmed to DB
    try {
      await persistDeal(updatedDeal);
    } catch (err: any) {
      console.warn('[OpportunitiesPage] API saveDeal (amount confirm) failed:', err);
      const errMsg = err?.response?.data?.message || err?.message || 'Failed to save investment amount';
      showToast(errMsg);
      setAmountError(errMsg);
      setShowConfirmDialog(false);
      return;
    }

    setDetailDeal(updatedDeal);
    setIsEditingAmount(false);
    setShowConfirmDialog(false);
    setAmountError(null);
    loadData();
    showToast(`✓ Investment amount ₹${numericAmount.toLocaleString('en-IN')} confirmed for "${detailDeal.customerName}"`);
  };

  const handleRouteChange = async (route: 'direct_aif' | 'debenture') => {
    if (!detailDeal || isGhlAdmin) return;
    const assetClassVal = route === 'debenture' ? 'Debenture' : 'Direct AIF';
    const updatedDeal: Deal = {
      ...detailDeal,
      investmentRoute: route,
      preferredAssetClass: assetClassVal,
      investorType: route === 'debenture' ? 'Alternate route to Invest in AIF via Debenture' : 'Direct AIF',
      customFields: {
        ...(detailDeal.customFields || {}),
        investmentRoute: route,
        preferredAssetClass: assetClassVal,
        assetClass: assetClassVal,
      },
    };
    setDetailDeal(updatedDeal);
    setSelectedFundTab(route);

    // If currently editing amount or an amount is entered, revalidate against the new route limits
    if (amountInput && amountInput.trim() !== '') {
      const res = validateInvestmentAmount(amountInput, route);
      setAmountError(res.isValid ? null : (res.error || null));
    } else {
      setAmountError(null);
    }

    try {
      await persistDeal(updatedDeal);
      loadData();
    } catch (err) {
      console.error('Failed to change investment route:', err);
    }
  };

  const getDealKycStatus = (deal: Deal, liveKyc?: any): 'Pending' | 'Partially Completed' | 'Submitted' | 'Verified' | 'Wrong' => {
    // 1. Prefer DB-sourced status from deal or live KYC record
    const raw = (deal.kycStatus || liveKyc?.status || '').toString().toLowerCase();
    if (raw === 'verified' || raw === 'completed' || raw === 'approved' || raw === '3') return 'Verified';
    if (raw === 'wrong' || raw === 'rejected' || raw === '4') return 'Wrong';
    if (raw === 'submitted' || raw === 'pending_review' || raw === 'under_review' || raw === '2') return 'Submitted';
    if (raw === 'partially completed' || raw === 'in_progress' || raw === '1') return 'Partially Completed';

    // 2. kycValidated flag
    if ((deal as any).kycValidated === true) return 'Verified';

    return 'Pending';
  };

  const mapKycDtoToFormData = (dto: any) => {
    if (!dto) return null;
    let parsedNominees: any[] = [];
    if (dto.nomineesJson) {
      try {
        parsedNominees = typeof dto.nomineesJson === 'string' ? JSON.parse(dto.nomineesJson) : dto.nomineesJson;
      } catch {
        parsedNominees = [];
      }
    } else if (Array.isArray(dto.nominees)) {
      parsedNominees = dto.nominees;
    }

    return {
      investorName: dto.investorName || '',
      phone: dto.phone || '',
      email: dto.email || '',
      gender: dto.gender || '',
      investorType: dto.investorType || '',
      residentType: dto.residentType || dto.residentialStatus || '',
      occupation: dto.occupation || '',
      panNumber: dto.panNumber || '',
      nameAsPerPan: dto.nameAsPerPan || '',
      aadhaarNumber: dto.aadhaarNumber || '',
      fatherName: dto.fatherName || '',
      dob: dto.dateOfBirth || dto.dob || '',
      dateOfBirth: dto.dateOfBirth || dto.dob || '',
      city: dto.city || '',
      state: dto.state || '',
      pincode: dto.pincode || '',
      address: [dto.addressLine1, dto.addressLine2].filter(Boolean).join(', ') || dto.address || '',
      bankName: dto.bankName || '',
      branchName: dto.branchName || '',
      accountNumber: dto.accountNumber || '',
      ifscCode: dto.ifscCode || '',
      accountType: dto.accountType || 'Savings',
      accountHolderName: dto.accountHolderName || dto.investorName || '',
      dematAccountNumber: dto.dematAccountNumber || '',
      dpId: dto.dpId || dto.dematDpId || '',
      dematDpId: dto.dpId || dto.dematDpId || '',
      dematClientId: dto.dematClientId || '',
      dematDepository: dto.dematDepository || '',
      hasNoDemat: dto.hasNoDemat === true || (!dto.dematAccountNumber && !dto.dpId),
      nominees: Array.isArray(parsedNominees) ? parsedNominees : [],
      panDoc: dto.panDocumentUrl ? { name: 'PAN Card Copy', url: dto.panDocumentUrl } : null,
      aadhaarDoc: dto.aadhaarDocumentUrl ? { name: 'Aadhaar Card Copy', url: dto.aadhaarDocumentUrl } : null,
      bankProofDoc: dto.bankChequeUrl ? { name: 'Bank Cheque / Statement', url: dto.bankChequeUrl } : null,
      dematDoc: dto.dematDocumentUrl ? { name: 'Demat Statement Proof', url: dto.dematDocumentUrl } : null,
      status: dto.status || '',
    };
  };

  // ── Fetch live KYC details directly from PostgreSQL database ──────────────────
  useEffect(() => {
    if (!detailDeal) {
      setLiveKycData(null);
      setIsKycLoading(false);
      return;
    }

    let isCancelled = false;

    const fetchLiveKyc = async () => {
      setIsKycLoading(true);
      try {
        let kycRecord: any = null;

        // 1. Direct KYC ID on deal if present
        const kycId = (detailDeal as any).kycId || (detailDeal as any).kycRecordId;
        if (kycId) {
          try {
            const res = await apiClient.fetchRaw(`/irm/kyc/${kycId}`);
            if (res.ok) {
              const json = await res.json();
              if (json.success && json.data) kycRecord = json.data;
            }
          } catch { }
        }

        // 2. Fetch by numeric customer ID / investor ID
        if (!kycRecord && detailDeal.customerId) {
          const numId = parseInt(String(detailDeal.customerId).replace(/\D/g, ''), 10);
          if (numId > 0) {
            try {
              const res = await apiClient.fetchRaw(`/irm/kyc/${numId}`);
              if (res.ok) {
                const json = await res.json();
                if (json.success && json.data) kycRecord = json.data;
              }
            } catch { }
          }
        }

        // 3. Fetch by email
        if (!kycRecord && detailDeal.email && detailDeal.email.trim()) {
          try {
            const res = await apiClient.fetchRaw(`/irm/kyc/by-email?email=${encodeURIComponent(detailDeal.email.trim())}`);
            if (res.ok) {
              const json = await res.json();
              if (json.success && json.data) kycRecord = json.data;
            }
          } catch { }
        }

        // 4. Fetch by phone
        if (!kycRecord && detailDeal.phone && detailDeal.phone.trim()) {
          try {
            const res = await apiClient.fetchRaw(`/irm/kyc/by-phone?phone=${encodeURIComponent(detailDeal.phone.trim())}`);
            if (res.ok) {
              const json = await res.json();
              if (json.success && json.data) kycRecord = json.data;
            }
          } catch { }
        }

        // 5. Fallback: match from all KYCs in DB
        if (!kycRecord) {
          try {
            const res = await apiClient.fetchRaw('/irm/kyc/all');
            if (res.ok) {
              const json = await res.json();
              if (json.success && Array.isArray(json.data)) {
                const pDigits = (detailDeal.phone || '').replace(/\D/g, '').slice(-10);
                const cleanMail = (detailDeal.email || '').trim().toLowerCase();
                const cleanName = (detailDeal.customerName || '').trim().toLowerCase();

                const matchedSummary = json.data.find((k: any) => {
                  const kp = (k.phone || '').replace(/\D/g, '').slice(-10);
                  if (pDigits && kp && pDigits === kp) return true;
                  const km = (k.email || '').trim().toLowerCase();
                  if (cleanMail && km && cleanMail === km) return true;
                  const kn = (k.investorName || '').trim().toLowerCase();
                  if (cleanName && kn && cleanName === kn) return true;
                  return false;
                });

                if (matchedSummary?.id) {
                  const detailRes = await apiClient.fetchRaw(`/irm/kyc/${matchedSummary.id}`);
                  if (detailRes.ok) {
                    const detailJson = await detailRes.json();
                    if (detailJson.success && detailJson.data) kycRecord = detailJson.data;
                  }
                }
              }
            }
          } catch { }
        }

        if (!isCancelled) {
          setLiveKycData(kycRecord ? mapKycDtoToFormData(kycRecord) : null);
        }
      } catch (err) {
        console.error('Failed to load live KYC form details:', err);
      } finally {
        if (!isCancelled) {
          setIsKycLoading(false);
        }
      }
    };

    fetchLiveKyc();
    return () => {
      isCancelled = true;
    };
  }, [detailDeal?.id, detailDeal?.phone, detailDeal?.email, detailDeal?.customerName]);

  const irmColumns: Column<Deal>[] = [
    {
      key: 'customerName',
      header: 'Name & Contact',
      sortable: true,
      render: deal => (
        <div>
          <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-primary)' }}>
            {deal.customerName}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, marginTop: 4, fontSize: 12, color: 'var(--text-secondary)' }}>
            {deal.phone && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Phone size={12} color="var(--text-muted)" />
                <span>{deal.phone}</span>
              </div>
            )}
            {deal.email && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Mail size={12} color="var(--text-muted)" />
                <span style={{ maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {deal.email}
                </span>
              </div>
            )}
          </div>
        </div>
      ),
    },
    {
      key: 'investmentRange',
      header: 'Investment Capacity',
      sortable: true,
      render: deal => {
        const cap = deal.investmentRange;
        const hasCap = cap && cap !== '—' && cap.trim() !== '' && cap.toLowerCase() !== 'not specified';
        return hasCap ? (
          <span style={{ color: '#10b981', fontWeight: 800, fontSize: 13 }}>
            {cap}
          </span>
        ) : (
          <span className="not-specified-badge">
            Not Specified
          </span>
        );
      },
    },
    {
      key: 'value',
      header: 'Investment Amount',
      sortable: true,
      render: deal => {
        const val = deal.value || (deal as any).customFields?.investmentAmount;
        return val && Number(val) > 0 ? (
          <span style={{ color: '#10b981', fontWeight: 800, fontSize: 13 }}>
            {formatCurrency(Number(val))}
          </span>
        ) : (
          <span className="not-specified-badge">
            Not Specified
          </span>
        );
      },
    },
    {
      key: 'preferredAssetClass',
      header: 'Preferred Asset Class',
      render: deal => {
        const pref =
          (deal.preferredAssetClass && deal.preferredAssetClass !== '—' && deal.preferredAssetClass.toLowerCase() !== 'not specified' ? deal.preferredAssetClass : '') ||
          (deal.investmentRoute === 'direct_aif' ? 'Direct AIF' : deal.investmentRoute === 'debenture' ? 'Debenture' : '') ||
          (deal.investorType?.toLowerCase().includes('direct') ? 'Direct AIF' : deal.investorType?.toLowerCase().includes('debenture') ? 'Debenture' : '');
        const hasPref = Boolean(pref && pref !== '—' && pref.trim() !== '' && pref.toLowerCase() !== 'not specified');
        return hasPref ? (
          <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
            {pref}
          </span>
        ) : (
          <span className="not-specified-badge">
            Not Specified
          </span>
        );
      },
    },
    {
      key: 'assignedAgentName',
      header: 'Assigned IRM',
      render: deal => (
        <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
          {deal.assignedAgentName || 'Ananya Iyer'}
        </span>
      ),
    },
    {
      key: 'actions',
      header: 'Action',
      render: deal => {
        const isConfirmed = Boolean(deal.investmentAmountConfirmed);
        return (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }} onClick={e => e.stopPropagation()}>
            {canPlaceCalls(user) && deal.phone && (
              <button
                type="button"
                className="btn btn-sm btn-ghost btn-icon"
                title={`Call ${deal.customerName}`}
                onClick={() => initiateCall(deal.customerName, deal.phone || '', 'customer', deal.customerId || deal.id, undefined, 'opportunities')}
              >
                <Phone size={14} color="#059669" />
              </button>
            )}
            {!isGhlAdmin && (
              <button
                type="button"
                className="irm-convert-btn"
                title={
                  isConfirmed
                    ? 'Convert deal (Mandate executed & funds committed)'
                    : 'Set the investment amount before converting.'
                }
                disabled={!isConfirmed}
                onClick={e => {
                  e.stopPropagation();
                  if (isConfirmed) {
                    handleAdvanceToConverted(deal);
                  }
                }}
                style={{
                  opacity: isConfirmed ? 1 : 0.45,
                  cursor: isConfirmed ? 'pointer' : 'not-allowed',
                }}
              >
                <CheckCircle size={13} /> Convert
              </button>
            )}
          </div>
        );
      },
    },
  ];


  return (
    <div className="opportunities-page">
      {/* Toast Notification */}
      {toastMessage && (() => {
        const lower = toastMessage.toLowerCase();
        const isErr =
          lower.includes('failed') ||
          lower.includes('error') ||
          lower.includes('denied') ||
          lower.includes('missing') ||
          lower.includes('invalid') ||
          lower.includes('cannot') ||
          lower.includes('could not') ||
          lower.includes('rejected') ||
          lower.includes('wrong') ||
          lower.includes('⚠️') ||
          lower.includes('❌') ||
          lower.includes('unauthorized') ||
          lower.includes('forbidden') ||
          lower.includes('please select') ||
          lower.includes('please enter') ||
          lower.includes('please provide') ||
          lower.startsWith('no matching');

        return (
          <div
            style={{
              position: 'fixed',
              bottom: 24,
              right: 24,
              backgroundColor: isErr ? '#dc2626' : '#059669',
              color: '#ffffff',
              padding: '12px 20px',
              borderRadius: 8,
              border: isErr ? '1px solid #ef4444' : '1px solid #10b981',
              boxShadow: isErr
                ? '0 6px 20px rgba(220, 38, 38, 0.45)'
                : '0 6px 20px rgba(5, 150, 105, 0.35)',
              zIndex: 99999,
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              fontSize: 14,
              fontWeight: 600,
              maxWidth: 480,
            }}
          >
            {isErr ? <AlertCircle size={18} color="#ffffff" /> : <CheckCircle size={18} color="#ffffff" />}
            <span>{toastMessage}</span>
          </div>
        );
      })()}

      <div className="page-header">
        <div>
          <h1 className="page-title">
            <Briefcase size={24} color={(isGhlIrm || isGhlAdmin) ? '#ec4899' : '#0284c7'} />{' '}
            {(isGhlIrm || isGhlAdmin) ? 'Investment Opportunities & Term Sheets' : 'Investment Opportunities Syndicate'}
          </h1>
          <p className="page-subtitle">
            {isGhlAdmin
              ? 'Company-wide oversight of active investment opportunities across all IRMs before mandate execution and investor conversion.'
              : isGhlIrm
                ? 'Pitch deck shared, term sheet under review, legal team active.'
                : `Commercial real-estate fractional tranches, warehousing yields, and capital commitments for ${tenant?.name}.`}
          </p>
        </div>

        {!isGhlIrm && !isGhlAdmin && (
          <button
            id="opps-new-opportunity"
            className="btn btn-primary"
            style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}
            onClick={openNewModal}
          >
            <Plus size={15} /> New Opportunity
          </button>
        )}
      </div>

      <ErrorAlertBanner message={loadError} />

      {/* ── Data table ───────────────────────────────────────────────────── */}
      {(isGhlIrm || isGhlAdmin) ? (
        <DataTable
          columns={irmColumns}
          data={irmDeals}
          keyExtractor={d => d.id}
          onRowClick={deal => handleOpenDetailModal(deal)}
          searchPlaceholder="Search opportunities by investor, deal, or asset class..."
          emptyTitle="No Investment Opportunities"
          emptyDescription="No deals currently in the Investment Opportunity stage."
        />
      ) : (
        <DataTable
          columns={columns}
          data={filteredOpps}
          keyExtractor={o => o.id}
          rowActions={rowActions}
          onRowClick={isGhlAdmin ? undefined : o => openEditModal(o)}
          searchPlaceholder="Search opportunities by asset title or investor..."
          filtersNode={
            <FilterBar
              filters={[
                {
                  key: 'stage',
                  label: 'Stage',
                  value: stageFilter,
                  onChange: setStageFilter,
                  options: stageOptions,
                },
                {
                  key: 'agent',
                  label: 'Agent',
                  value: agentFilter,
                  onChange: setAgentFilter,
                  options: agentOptions,
                },
              ]}
              onClearAll={() => {
                setStageFilter('All');
                setAgentFilter('All');
              }}
            />
          }
        />
      )}

      {/* ── Create / Edit Opportunity Modal ──────────────────────────────── */}
      <Modal
        isOpen={isModalOpen && !isGhlAdmin}
        onClose={closeModal}
        title={editingOpp ? 'Edit Opportunity' : 'New Investment Opportunity'}
        subtitle={
          editingOpp
            ? `Editing "${editingOpp.title}"`
            : 'Create a new capital syndication opportunity linked to a real investor.'
        }
        maxWidth={640}
        footer={
          <>
            <button className="btn btn-secondary" onClick={closeModal}>
              Cancel
            </button>
            <button className="btn btn-primary" onClick={handleSaveOpp}>
              {editingOpp ? 'Update Opportunity' : 'Save Opportunity'}
            </button>
          </>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* Title */}
          <div className="form-group">
            <label htmlFor="opp-form-title" className="form-label">Opportunity Title *</label>
            <input
              id="opp-form-title"
              name="title"
              className={`form-input${formErrors.title ? ' is-invalid' : ''}`}
              placeholder="e.g. Warehouse Tranche A — Phase II"
              value={form.title}
              onChange={e => setField('title', e.target.value)}
            />
            {formErrors.title && <div className="form-error">{formErrors.title}</div>}
          </div>

          {/* Row: Investor + Stage */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div className="form-group">
              <label htmlFor="opp-form-investor" className="form-label">Investor *</label>
              <select
                id="opp-form-investor"
                name="investorId"
                className={`form-select${formErrors.investorId ? ' is-invalid' : ''}`}
                value={form.investorId}
                onChange={e => {
                  const inv = investors.find(i => i.id === e.target.value);
                  setField('investorId', e.target.value);
                  setField('investorName', inv?.name ?? '');
                }}
              >
                <option value="">— Select Investor —</option>
                {investors.map(inv => (
                  <option key={inv.id} value={inv.id}>
                    {inv.name}
                  </option>
                ))}
              </select>
              {formErrors.investorId && (
                <div className="form-error">{formErrors.investorId}</div>
              )}
            </div>

            <div className="form-group">
              <label htmlFor="opp-form-stage" className="form-label">Stage</label>
              <select
                id="opp-form-stage"
                name="stage"
                className="form-select"
                value={form.stage}
                onChange={e =>
                  setField('stage', e.target.value as InvestmentOpportunity['stage'])
                }
              >
                {STAGES.map(s => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Row: Target Amount + Committed Amount */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div className="form-group">
              <label htmlFor="opp-form-target" className="form-label">Target Amount (₹)</label>
              <input
                id="opp-form-target"
                name="targetAmount"
                className="form-input"
                placeholder="e.g. 5000000"
                type="number"
                min="0"
                value={form.targetAmount}
                onChange={e => setField('targetAmount', e.target.value)}
              />
            </div>
            <div className="form-group">
              <label htmlFor="opp-form-committed" className="form-label">Committed Amount (₹)</label>
              <input
                id="opp-form-committed"
                name="committedAmount"
                className="form-input"
                placeholder="e.g. 2500000"
                type="number"
                min="0"
                value={form.committedAmount}
                onChange={e => setField('committedAmount', e.target.value)}
              />
            </div>
          </div>

          {/* Row: Assigned Agent + Expected Close Date */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div className="form-group">
              <label htmlFor="opp-form-agent" className="form-label">
                Assigned Agent
                {isExec && (
                  <span
                    style={{
                      marginLeft: 6,
                      fontSize: 11,
                      color: 'var(--text-muted)',
                      fontWeight: 400,
                    }}
                  >
                    (auto-assigned to you)
                  </span>
                )}
              </label>
              {isExec ? (
                <input
                  id="opp-form-agent"
                  name="assignedAgentName"
                  className="form-input"
                  value={form.assignedAgentName}
                  readOnly
                  style={{
                    backgroundColor: 'var(--bg-surface-hover)',
                    cursor: 'not-allowed',
                    color: 'var(--text-secondary)',
                  }}
                />
              ) : (
                <input
                  id="opp-form-agent"
                  name="assignedAgentName"
                  className="form-input"
                  placeholder="e.g. Ananya Iyer"
                  value={form.assignedAgentName}
                  onChange={e => {
                    setField('assignedAgentName', e.target.value);
                    setField('assignedAgentId', '');
                  }}
                />
              )}
            </div>

            <div className="form-group">
              <label htmlFor="opp-form-close-date" className="form-label">Expected Close Date</label>
              <input
                id="opp-form-close-date"
                name="expectedCloseDate"
                className="form-input"
                type="date"
                value={form.expectedCloseDate}
                onChange={e => setField('expectedCloseDate', e.target.value)}
              />
            </div>
          </div>

          {/* Notes */}
          <div className="form-group">
            <label htmlFor="opp-form-notes" className="form-label">Notes</label>
            <textarea
              id="opp-form-notes"
              name="notes"
              className="form-input"
              rows={3}
              placeholder="Deal highlights, key terms, risk summary…"
              value={form.notes}
              onChange={e => setField('notes', e.target.value)}
              style={{ resize: 'vertical' }}
            />
          </div>
        </div>
      </Modal>

      {/* ── Move Stage Mini-Modal ─────────────────────────────────────────── */}
      <Modal
        isOpen={!!stageModalOpp}
        onClose={() => setStageModalOpp(null)}
        title="Move Stage"
        subtitle={stageModalOpp ? `Update stage for: "${stageModalOpp.title}"` : ''}
        maxWidth={400}
        footer={
          <>
            <button className="btn btn-secondary" onClick={() => setStageModalOpp(null)}>
              Cancel
            </button>
            <button className="btn btn-primary" onClick={handleMoveStage}>
              Update Stage
            </button>
          </>
        }
      >
        <div className="form-group">
          <label htmlFor="opp-stage-select" className="form-label">New Stage</label>
          <select
            id="opp-stage-select"
            name="newStage"
            className="form-select"
            value={newStage}
            onChange={e =>
              setNewStage(e.target.value as InvestmentOpportunity['stage'])
            }
          >
            {STAGES.map(s => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          {stageModalOpp && (
            <div
              style={{
                marginTop: 10,
                fontSize: 12,
                color: 'var(--text-secondary)',
                display: 'flex',
                alignItems: 'center',
                gap: 8,
              }}
            >
              Current:{' '}
              <StatusChip status={stageModalOpp.stage} size="sm" />
              {newStage !== stageModalOpp.stage && (
                <>
                  <ArrowRight size={13} />
                  <StatusChip status={newStage} size="sm" />
                </>
              )}
            </div>
          )}
        </div>
      </Modal>

      {/* ── Customer Detail Card Modal (IRM Only) ────────────────────────── */}
      {detailDeal && (
        <Modal
          isOpen={!!detailDeal}
          onClose={handleCloseDetailModal}
          title="Customer Detail Card"
          subtitle={`${detailDeal.customerName} • Deal Details`}
          maxWidth="min(1160px, 94vw)"
          footer={
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', gap: 12 }}>
              <div>
                {canPlaceCalls(user) && detailDeal.phone && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
                    onClick={() => initiateCall(detailDeal.customerName, detailDeal.phone || '', 'customer', detailDeal.customerId || detailDeal.id, undefined, 'opportunities')}
                  >
                    <Phone size={13} color="#059669" />
                    <span>Call Investor</span>
                  </button>
                )}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={handleCloseDetailModal}
                >
                  Close
                </button>
                {!isGhlAdmin && Boolean(detailDeal.investmentAmountConfirmed) && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
                    onClick={() => {
                      handleAdvanceToConverted(detailDeal);
                      handleCloseDetailModal();
                    }}
                  >
                    <CheckCircle size={14} />
                    <span>Convert Deal</span>
                  </button>
                )}
              </div>
            </div>
          }
        >
          {(() => {
            const kycStatus = getDealKycStatus(detailDeal, liveKycData);
            const kycBadgeStyles = {
              Verified: { bg: '#ecfdf5', color: '#059669', border: '#a7f3d0' },
              Submitted: { bg: '#eff6ff', color: '#2563eb', border: '#bfdbfe' },
              'Partially Completed': { bg: '#fffbeb', color: '#d97706', border: '#fde68a' },
              Wrong: { bg: '#fef2f2', color: '#dc2626', border: '#fecaca' },
              Pending: { bg: '#f8fafc', color: '#64748b', border: '#cbd5e1' },
            }[kycStatus];
            const kycData = liveKycData;
            const isConfirmed = Boolean(detailDeal.investmentAmountConfirmed) && !isEditingAmount;

            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
                {/* Header: Customer Name, Phone, Email */}
                <div
                  style={{
                    padding: '16px 20px',
                    borderRadius: 10,
                    background: 'var(--bg-surface-hover, #f8fafc)',
                    border: '1px solid var(--border-color, #e2e8f0)',
                    display: 'flex',
                    flexWrap: 'wrap',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 16,
                  }}
                >
                  <div>
                    <div style={{ fontSize: 18, fontWeight: 700, color: 'var(--text-primary)' }}>
                      {detailDeal.customerName}
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, marginTop: 6, fontSize: 13, color: 'var(--text-secondary)' }}>
                      {detailDeal.phone && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <Phone size={13} color="var(--text-muted)" />
                          <span>{detailDeal.phone}</span>
                        </div>
                      )}
                      {detailDeal.email && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <Mail size={13} color="var(--text-muted)" />
                          <span>{detailDeal.email}</span>
                        </div>
                      )}
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span style={{ color: 'var(--text-muted)' }}>Assigned Owner:</span>
                        <strong style={{ color: 'var(--text-primary)' }}>{detailDeal.assignedAgentName || 'Unassigned'}</strong>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span style={{ color: 'var(--text-muted)' }}>Preferred Asset Class:</span>
                        {(() => {
                          const pref =
                            (detailDeal.preferredAssetClass && detailDeal.preferredAssetClass !== '—' && detailDeal.preferredAssetClass.toLowerCase() !== 'not specified' ? detailDeal.preferredAssetClass : '') ||
                            (detailDeal.investmentRoute === 'direct_aif' ? 'Direct AIF' : detailDeal.investmentRoute === 'debenture' ? 'Debenture' : '') ||
                            (detailDeal.investorType?.toLowerCase().includes('direct') ? 'Direct AIF' : detailDeal.investorType?.toLowerCase().includes('debenture') ? 'Debenture' : '');
                          return pref && pref !== '—' && pref.trim() !== '' && pref.toLowerCase() !== 'not specified' ? (
                            <strong style={{ color: 'var(--text-primary)' }}>{pref}</strong>
                          ) : (
                            <span className="not-specified-badge">Not Specified</span>
                          );
                        })()}
                      </div>
                      {detailDeal.customerId && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span style={{ color: 'var(--text-muted)' }}>Customer ID:</span>
                          <strong style={{ fontFamily: 'monospace' }}>#{detailDeal.customerId}</strong>
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Top Row: KYC Status, Investment Route & Investment Amount */}
                {(() => {
                  const activeRouteKey = getDealRouteKey(detailDeal);
                  const currentRouteLimits = INVESTMENT_ROUTE_LIMITS[activeRouteKey];
                  const numericAmount = parseFloat(amountInput) || 0;
                  const isCurrentAmountValid = Boolean(
                    amountInput &&
                    amountInput.trim() !== '' &&
                    validateInvestmentAmount(amountInput, activeRouteKey).isValid
                  );

                  return (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 16 }}>
                      {/* 1. KYC Status Section */}
                      <div
                        style={{
                          padding: '16px',
                          borderRadius: 10,
                          border: '1px solid var(--border-color, #e2e8f0)',
                          background: 'var(--bg-surface, #ffffff)',
                          display: 'flex',
                          flexDirection: 'column',
                          justifyContent: 'space-between',
                        }}
                      >
                        <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 10 }}>
                          KYC Status
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              padding: '4px 12px',
                              borderRadius: 9999,
                              fontSize: 12,
                              fontWeight: 700,
                              backgroundColor: kycBadgeStyles.bg,
                              color: kycBadgeStyles.color,
                              border: `1px solid ${kycBadgeStyles.border}`,
                            }}
                          >
                            {kycStatus}
                          </span>
                        </div>
                        <div style={{ marginTop: 10, fontSize: 11, color: 'var(--text-muted)' }}>
                          Status from KYC dossier
                        </div>
                      </div>

                      {/* 2. Investment Route Selector */}
                      <div
                        style={{
                          padding: '16px',
                          borderRadius: 10,
                          border: '1px solid var(--border-color, #e2e8f0)',
                          background: 'var(--bg-surface, #ffffff)',
                          display: 'flex',
                          flexDirection: 'column',
                          justifyContent: 'space-between',
                        }}
                      >
                        <div>
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                            <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                              Investment Route
                            </span>
                            <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--primary-600, #3b82f6)' }}>
                              Category II AIF
                            </span>
                          </div>

                          {isGhlAdmin ? (
                            <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)', padding: '8px 12px', background: 'var(--bg-surface-hover, #f8fafc)', borderRadius: 6, border: '1px solid var(--border-color, #e2e8f0)' }}>
                              {activeRouteKey === 'direct_aif' ? 'Direct AIF Route' : 'Debenture (Category II AIF)'}
                            </div>
                          ) : (
                            <div style={{ display: 'flex', gap: 8 }}>
                              <button
                                type="button"
                                onClick={() => handleRouteChange('debenture')}
                                style={{
                                  flex: 1,
                                  padding: '7px 8px',
                                  fontSize: 12,
                                  fontWeight: 700,
                                  borderRadius: 6,
                                  border: activeRouteKey === 'debenture' ? '2px solid #3b82f6' : '1px solid var(--border-color, #cbd5e1)',
                                  backgroundColor: activeRouteKey === 'debenture' ? 'rgba(59, 130, 246, 0.12)' : 'var(--bg-surface, #ffffff)',
                                  color: activeRouteKey === 'debenture' ? '#2563eb' : 'var(--text-secondary, #64748b)',
                                  cursor: 'pointer',
                                  transition: 'all 0.15s ease',
                                  textAlign: 'center',
                                }}
                              >
                                Debenture
                              </button>
                              <button
                                type="button"
                                onClick={() => handleRouteChange('direct_aif')}
                                style={{
                                  flex: 1,
                                  padding: '7px 8px',
                                  fontSize: 12,
                                  fontWeight: 700,
                                  borderRadius: 6,
                                  border: activeRouteKey === 'direct_aif' ? '2px solid #3b82f6' : '1px solid var(--border-color, #cbd5e1)',
                                  backgroundColor: activeRouteKey === 'direct_aif' ? 'rgba(59, 130, 246, 0.12)' : 'var(--bg-surface, #ffffff)',
                                  color: activeRouteKey === 'direct_aif' ? '#2563eb' : 'var(--text-secondary, #64748b)',
                                  cursor: 'pointer',
                                  transition: 'all 0.15s ease',
                                  textAlign: 'center',
                                }}
                              >
                                Direct AIF
                              </button>
                            </div>
                          )}
                        </div>

                        <div style={{ marginTop: 8, fontSize: 11, color: 'var(--text-muted)' }}>
                          Limits: Min <strong>{currentRouteLimits.minLabel}</strong> (Max {currentRouteLimits.maxLabel})
                        </div>
                      </div>

                      {/* 3. Investment Amount Section (Editable) */}
                      <div
                        style={{
                          padding: '16px',
                          borderRadius: 10,
                          border: '1px solid var(--border-color, #e2e8f0)',
                          background: 'var(--bg-surface, #ffffff)',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                          <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                            Investment Amount
                          </span>
                          {isConfirmed ? (
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                padding: '3px 8px',
                                borderRadius: 9999,
                                fontSize: 11,
                                fontWeight: 700,
                                backgroundColor: '#ecfdf5',
                                color: '#059669',
                                border: '1px solid #a7f3d0',
                              }}
                            >
                              Confirmed
                            </span>
                          ) : (
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                padding: '3px 8px',
                                borderRadius: 9999,
                                fontSize: 11,
                                fontWeight: 700,
                                backgroundColor: '#fffbeb',
                                color: '#d97706',
                                border: '1px solid #fde68a',
                              }}
                            >
                              Unconfirmed
                            </span>
                          )}
                        </div>

                        {isGhlAdmin ? (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                            <input
                              id="opp-admin-amount"
                              name="adminAmount"
                              aria-label="Investment Amount"
                              type="text"
                              readOnly
                              className="form-input"
                              value={detailDeal.value && Number(detailDeal.value) > 0 ? `${formatCurrency(detailDeal.value)} (${formatIndianCurrencyWords(Number(detailDeal.value))})` : 'Not Specified'}
                              style={{
                                width: '100%',
                                fontSize: 13,
                                fontWeight: 700,
                                color: detailDeal.value && Number(detailDeal.value) > 0 ? '#10b981' : 'var(--text-muted)',
                                height: 38,
                                backgroundColor: 'var(--bg-surface-hover, #f8fafc)',
                                cursor: 'default',
                              }}
                            />
                          </div>
                        ) : isConfirmed ? (
                          <div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                              <div style={{ flex: 1, position: 'relative' }}>
                                <input
                                  id="opp-confirmed-amount"
                                  name="confirmedAmount"
                                  aria-label="Confirmed Investment Amount"
                                  type="text"
                                  readOnly
                                  className="form-input"
                                  value={formatCurrency(detailDeal.value)}
                                  style={{
                                    width: '100%',
                                    fontSize: 14,
                                    fontWeight: 700,
                                    color: '#10b981',
                                    height: 38,
                                    backgroundColor: 'var(--bg-surface-hover, #f8fafc)',
                                    cursor: 'default',
                                  }}
                                />
                              </div>
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onClick={handleEditAmount}
                                style={{ display: 'flex', alignItems: 'center', gap: 6, height: 38, padding: '0 14px' }}
                              >
                                <Edit2 size={13} /> Edit
                              </button>
                            </div>
                            <div style={{ marginTop: 6, fontSize: 12, color: 'var(--text-secondary)' }}>
                              Display: <strong style={{ color: '#10b981' }}>{formatIndianCurrencyWords(Number(detailDeal.value) || 0)}</strong>
                            </div>
                          </div>
                        ) : (
                          <div>
                            {amountSuggestion && (
                              <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 6 }}>
                                Pre-filled ₹{amountSuggestion.amount.toLocaleString('en-IN')} from {amountSuggestion.source}. Change it if the new amount is different.
                              </div>
                            )}
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                              <div style={{ position: 'relative', flex: 1 }}>
                                <input
                                  id="opp-enter-amount"
                                  name="amountInput"
                                  aria-label="Enter investment amount in rupees"
                                  type="number"
                                  min="0"
                                  step="100000"
                                  className="form-input"
                                  placeholder={`Min ₹${currentRouteLimits.minAmount.toLocaleString('en-IN')}`}
                                  value={amountInput}
                                  onChange={e => handleAmountChange(e.target.value)}
                                  style={{
                                    width: '100%',
                                    fontSize: 13,
                                    height: 38,
                                    borderColor: amountError ? '#ef4444' : undefined,
                                  }}
                                />
                                {formatAmountInWords(amountInput) && (
                                  <div style={{ marginTop: 6, fontSize: 12, fontWeight: 600, color: 'var(--primary-600)' }}>
                                    {formatAmountInWords(amountInput)}
                                  </div>
                                )}
                              </div>
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                disabled={!isCurrentAmountValid}
                                onClick={() => {
                                  if (isCurrentAmountValid) {
                                    setShowConfirmDialog(true);
                                  }
                                }}
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: 6,
                                  height: 38,
                                  padding: '0 14px',
                                  opacity: isCurrentAmountValid ? 1 : 0.6,
                                  cursor: isCurrentAmountValid ? 'pointer' : 'not-allowed',
                                }}
                              >
                                <CheckCircle size={13} /> Confirm
                              </button>
                            </div>

                            {amountError && (
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6, fontSize: 12, color: '#ef4444', fontWeight: 500 }}>
                                <AlertCircle size={13} style={{ flexShrink: 0 }} />
                                <span>{amountError}</span>
                              </div>
                            )}

                            <div style={{ marginTop: 6, fontSize: 12, color: 'var(--text-secondary)' }}>
                              Display format:{' '}
                              <strong style={{ color: '#10b981' }}>
                                {formatCurrency(numericAmount)} ({formatIndianCurrencyWords(numericAmount)})
                              </strong>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })()}

                {/* Form Details Section */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <span>Form Details</span>
                    {liveKycData && (
                      <span style={{ fontSize: 11, fontWeight: 600, color: '#10b981', display: 'flex', alignItems: 'center', gap: 4 }}>
                        <CheckCircle size={12} /> Database Verified
                      </span>
                    )}
                  </div>

                  {isKycLoading ? (
                    <div
                      style={{
                        padding: '32px',
                        borderRadius: 8,
                        background: 'var(--bg-surface-hover, #f8fafc)',
                        border: '1px dashed var(--border-color, #cbd5e1)',
                        color: 'var(--text-secondary, #64748b)',
                        fontSize: 13,
                        textAlign: 'center',
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        gap: 10,
                      }}
                    >
                      <div
                        style={{
                          width: 22,
                          height: 22,
                          borderRadius: '50%',
                          border: '2px solid var(--border-color, #cbd5e1)',
                          borderTopColor: '#3b82f6',
                          animation: 'spin 1s linear infinite',
                        }}
                      />
                      <span>Loading KYC details from database...</span>
                    </div>
                  ) : !kycData ? (
                    <div
                      style={{
                        padding: '24px',
                        borderRadius: 8,
                        background: 'var(--bg-surface-hover, #f8fafc)',
                        border: '1px dashed var(--border-color, #cbd5e1)',
                        color: 'var(--text-muted, #94a3b8)',
                        fontSize: 13,
                        textAlign: 'center',
                      }}
                    >
                      Not filled yet.
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                      {/* 1. Basic Details */}
                      <div
                        style={{
                          border: '1px solid var(--border-color, #e2e8f0)',
                          borderRadius: 8,
                          padding: '16px',
                          background: 'var(--bg-surface, #ffffff)',
                        }}
                      >
                        <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 12 }}>
                          1. Basic Details
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px 16px', fontSize: 13 }}>
                          <div>
                            <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>Investor Name</div>
                            <div style={{ color: 'var(--text-primary)', fontWeight: 500, marginTop: 2 }}>{kycData.investorName || detailDeal.customerName || '—'}</div>
                          </div>
                          <div>
                            <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>Phone</div>
                            <div style={{ color: 'var(--text-primary)', fontWeight: 500, marginTop: 2 }}>{kycData.phone || detailDeal.phone || '—'}</div>
                          </div>
                          <div>
                            <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>Email</div>
                            <div style={{ color: 'var(--text-primary)', fontWeight: 500, marginTop: 2 }}>{kycData.email || detailDeal.email || '—'}</div>
                          </div>
                          <div>
                            <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>Gender</div>
                            <div style={{ color: 'var(--text-primary)', fontWeight: 500, marginTop: 2 }}>{kycData.gender || '—'}</div>
                          </div>
                          <div>
                            <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>Investor Type</div>
                            <div style={{ color: 'var(--text-primary)', fontWeight: 500, marginTop: 2 }}>{kycData.investorType || '—'}</div>
                          </div>
                          <div>
                            <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>Resident Type</div>
                            <div style={{ color: 'var(--text-primary)', fontWeight: 500, marginTop: 2 }}>{kycData.residentType || '—'}</div>
                          </div>
                          {kycData.occupation && (
                            <div>
                              <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>Occupation</div>
                              <div style={{ color: 'var(--text-primary)', fontWeight: 500, marginTop: 2 }}>{kycData.occupation}</div>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* 2. Identity Details & Address */}
                      <div
                        style={{
                          border: '1px solid var(--border-color, #e2e8f0)',
                          borderRadius: 8,
                          padding: '16px',
                          background: 'var(--bg-surface, #ffffff)',
                        }}
                      >
                        <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 12 }}>
                          2. Identity Details & Address
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px 16px', fontSize: 13 }}>
                          <div>
                            <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>PAN Number</div>
                            <div style={{ color: 'var(--text-primary)', fontWeight: 600, marginTop: 2, fontFamily: 'monospace' }}>{kycData.panNumber || '—'}</div>
                          </div>
                          <div>
                            <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>Name as per PAN</div>
                            <div style={{ color: 'var(--text-primary)', fontWeight: 500, marginTop: 2 }}>{kycData.nameAsPerPan || '—'}</div>
                          </div>
                          <div>
                            <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>Aadhaar Number</div>
                            <div style={{ color: 'var(--text-primary)', fontWeight: 500, marginTop: 2, fontFamily: 'monospace' }}>
                              {kycData.aadhaarNumber ? (kycData.aadhaarNumber.length >= 4 ? `•••• •••• ${kycData.aadhaarNumber.slice(-4)}` : kycData.aadhaarNumber) : '—'}
                            </div>
                          </div>
                          <div>
                            <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>Father's Name</div>
                            <div style={{ color: 'var(--text-primary)', fontWeight: 500, marginTop: 2 }}>{kycData.fatherName || '—'}</div>
                          </div>
                          <div>
                            <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>Date of Birth</div>
                            <div style={{ color: 'var(--text-primary)', fontWeight: 500, marginTop: 2 }}>{kycData.dob || '—'}</div>
                          </div>
                          <div>
                            <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>City / State / Pincode</div>
                            <div style={{ color: 'var(--text-primary)', fontWeight: 500, marginTop: 2 }}>
                              {[kycData.city, kycData.state, kycData.pincode].filter(Boolean).join(', ') || '—'}
                            </div>
                          </div>
                          {kycData.address && (
                            <div style={{ gridColumn: '1 / -1' }}>
                              <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>Address</div>
                              <div style={{ color: 'var(--text-primary)', fontWeight: 500, marginTop: 2 }}>{kycData.address}</div>
                            </div>
                          )}
                          {(kycData.panDoc || kycData.aadhaarDoc) && (
                            <div style={{ gridColumn: '1 / -1', display: 'flex', gap: 12, flexWrap: 'wrap', marginTop: 4 }}>
                              {kycData.panDoc && (
                                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, background: 'var(--bg-surface-hover, #f1f5f9)', padding: '4px 10px', borderRadius: 6 }}>
                                  <FileText size={13} color="#0284c7" />
                                  <span>PAN Document: {kycData.panDoc.name || 'Uploaded'}</span>
                                </div>
                              )}
                              {kycData.aadhaarDoc && (
                                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, background: 'var(--bg-surface-hover, #f1f5f9)', padding: '4px 10px', borderRadius: 6 }}>
                                  <FileText size={13} color="#0284c7" />
                                  <span>Aadhaar Document: {kycData.aadhaarDoc.name || 'Uploaded'}</span>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* 3. Bank Details */}
                      <div
                        style={{
                          border: '1px solid var(--border-color, #e2e8f0)',
                          borderRadius: 8,
                          padding: '16px',
                          background: 'var(--bg-surface, #ffffff)',
                        }}
                      >
                        <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 12 }}>
                          3. Bank Details
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px 16px', fontSize: 13 }}>
                          <div>
                            <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>Bank Name</div>
                            <div style={{ color: 'var(--text-primary)', fontWeight: 500, marginTop: 2 }}>{kycData.bankName || '—'}</div>
                          </div>
                          <div>
                            <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>Branch Name</div>
                            <div style={{ color: 'var(--text-primary)', fontWeight: 500, marginTop: 2 }}>{kycData.branchName || '—'}</div>
                          </div>
                          <div>
                            <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>Account Number</div>
                            <div style={{ color: 'var(--text-primary)', fontWeight: 600, marginTop: 2, fontFamily: 'monospace' }}>
                              {kycData.accountNumber || kycData.bankAccountNumber || '—'}
                            </div>
                          </div>
                          <div>
                            <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>IFSC Code</div>
                            <div style={{ color: 'var(--text-primary)', fontWeight: 600, marginTop: 2, fontFamily: 'monospace' }}>
                              {kycData.ifscCode || kycData.bankIfsc || '—'}
                            </div>
                          </div>
                          <div>
                            <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>Account Type</div>
                            <div style={{ color: 'var(--text-primary)', fontWeight: 500, marginTop: 2 }}>{kycData.accountType || 'Savings'}</div>
                          </div>
                          <div>
                            <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>Account Holder</div>
                            <div style={{ color: 'var(--text-primary)', fontWeight: 500, marginTop: 2 }}>{kycData.accountHolderName || detailDeal.customerName || '—'}</div>
                          </div>
                          {kycData.bankProofDoc && (
                            <div style={{ gridColumn: '1 / -1', marginTop: 4 }}>
                              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, background: 'var(--bg-surface-hover, #f1f5f9)', padding: '4px 10px', borderRadius: 6 }}>
                                <FileText size={13} color="#0284c7" />
                                <span>Bank Proof: {kycData.bankProofDoc.name || 'Uploaded'}</span>
                              </div>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* 4. Demat Account */}
                      <div
                        style={{
                          border: '1px solid var(--border-color, #e2e8f0)',
                          borderRadius: 8,
                          padding: '16px',
                          background: 'var(--bg-surface, #ffffff)',
                        }}
                      >
                        <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 12 }}>
                          4. Demat Account
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px 16px', fontSize: 13 }}>
                          <div>
                            <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>Demat Status</div>
                            <div style={{ color: 'var(--text-primary)', fontWeight: 500, marginTop: 2 }}>
                              {kycData.hasNoDemat ? 'No Demat Account' : 'Demat Linked'}
                            </div>
                          </div>
                          <div>
                            <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>Account / Client ID</div>
                            <div style={{ color: 'var(--text-primary)', fontWeight: 500, marginTop: 2, fontFamily: 'monospace' }}>
                              {kycData.dematAccountNumber || [kycData.dematDpId, kycData.dematClientId].filter(Boolean).join(' / ') || '—'}
                            </div>
                          </div>
                          <div>
                            <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>Depository</div>
                            <div style={{ color: 'var(--text-primary)', fontWeight: 500, marginTop: 2 }}>{kycData.dematDepository || '—'}</div>
                          </div>
                          {kycData.dematDoc && (
                            <div style={{ gridColumn: '1 / -1', marginTop: 4 }}>
                              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, background: 'var(--bg-surface-hover, #f1f5f9)', padding: '4px 10px', borderRadius: 6 }}>
                                <FileText size={13} color="#0284c7" />
                                <span>Demat Document: {kycData.dematDoc.name || 'Uploaded'}</span>
                              </div>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* 5. Nominee Details */}
                      <div
                        style={{
                          border: '1px solid var(--border-color, #e2e8f0)',
                          borderRadius: 8,
                          padding: '16px',
                          background: 'var(--bg-surface, #ffffff)',
                        }}
                      >
                        <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 12 }}>
                          5. Nominee Details
                        </div>
                        {kycData.nominees && kycData.nominees.length > 0 && kycData.nominees.some((n: any) => n.name?.trim()) ? (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                            {kycData.nominees.map((nom: any, idx: number) => (
                              <div
                                key={nom.id || idx}
                                style={{
                                  display: 'grid',
                                  gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                                  gap: '8px 14px',
                                  fontSize: 13,
                                  padding: '10px 14px',
                                  borderRadius: 6,
                                  background: 'var(--bg-surface-hover, #f8fafc)',
                                }}
                              >
                                <div>
                                  <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>Nominee Name</div>
                                  <div style={{ color: 'var(--text-primary)', fontWeight: 600 }}>{nom.name || '—'}</div>
                                </div>
                                <div>
                                  <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>Relationship</div>
                                  <div style={{ color: 'var(--text-primary)' }}>{nom.relationship || '—'}</div>
                                </div>
                                <div>
                                  <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>Allocation</div>
                                  <div style={{ color: '#10b981', fontWeight: 600 }}>{nom.allocationPercentage ? `${nom.allocationPercentage}%` : '—'}</div>
                                </div>
                                <div>
                                  <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>Date of Birth</div>
                                  <div style={{ color: 'var(--text-primary)' }}>{nom.dob || '—'}</div>
                                </div>
                                {nom.guardianName && (
                                  <div>
                                    <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>Guardian</div>
                                    <div style={{ color: 'var(--text-primary)' }}>{nom.guardianName}</div>
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div style={{ color: 'var(--text-muted)', fontSize: 13 }}>No nominee details recorded.</div>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* ── Fund Details Reference Section ────────────────────────────── */}
                <div
                  style={{
                    border: '1px solid var(--border-color, #e2e8f0)',
                    borderRadius: 10,
                    padding: '20px',
                    background: 'var(--bg-surface, #ffffff)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12, marginBottom: 16 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <FileText size={18} color="var(--primary-600, #3b82f6)" />
                      <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-primary)' }}>
                        Fund & Scheme Reference Details
                      </span>
                    </div>

                    {/* Route Scheme Tabs */}
                    <div style={{ display: 'flex', gap: 6, background: 'var(--bg-surface-hover, #f1f5f9)', padding: 4, borderRadius: 8 }}>
                      <button
                        type="button"
                        onClick={() => setSelectedFundTab('debenture')}
                        style={{
                          padding: '6px 12px',
                          fontSize: 12,
                          fontWeight: selectedFundTab === 'debenture' ? 700 : 500,
                          borderRadius: 6,
                          border: 'none',
                          backgroundColor: selectedFundTab === 'debenture' ? 'var(--bg-surface, #ffffff)' : 'transparent',
                          color: selectedFundTab === 'debenture' ? 'var(--primary-600, #2563eb)' : 'var(--text-secondary, #64748b)',
                          boxShadow: selectedFundTab === 'debenture' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
                          cursor: 'pointer',
                        }}
                      >
                        Debenture Route
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedFundTab('direct_aif')}
                        style={{
                          padding: '6px 12px',
                          fontSize: 12,
                          fontWeight: selectedFundTab === 'direct_aif' ? 700 : 500,
                          borderRadius: 6,
                          border: 'none',
                          backgroundColor: selectedFundTab === 'direct_aif' ? 'var(--bg-surface, #ffffff)' : 'transparent',
                          color: selectedFundTab === 'direct_aif' ? 'var(--primary-600, #2563eb)' : 'var(--text-secondary, #64748b)',
                          boxShadow: selectedFundTab === 'direct_aif' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
                          cursor: 'pointer',
                        }}
                      >
                        Direct AIF Route
                      </button>
                    </div>
                  </div>

                  {(() => {
                    const fund = FUND_DETAILS_DATA[selectedFundTab];
                    return (
                      <div className="opp-fund-details-grid">
                        {/* Left Column: Scheme info & Key Terms */}
                        <div className="opp-fund-left-col">
                          <div className="opp-fund-row">
                            <span className="opp-fund-label">Scheme Title</span>
                            <span className="opp-fund-value" style={{ fontWeight: 600 }}>{fund.title}</span>
                          </div>
                          <div className="opp-fund-row">
                            <span className="opp-fund-label">Fund Classification</span>
                            <span className="opp-fund-value">{fund.fundType}</span>
                          </div>
                          <div className="opp-fund-row">
                            <span className="opp-fund-label">Strategy Focus</span>
                            <span className="opp-fund-value">{fund.focus}</span>
                          </div>

                          <div className="opp-fund-subhead">Key Terms & Economics</div>
                          {fund.keyTerms.map((term, idx) => (
                            <div key={idx} className="opp-fund-row">
                              <span className="opp-fund-label">{term.label}</span>
                              <span className="opp-fund-value" style={{ fontWeight: idx === 0 ? 700 : 500, color: idx === 0 ? '#10b981' : undefined }}>
                                {term.value}
                              </span>
                            </div>
                          ))}
                        </div>

                        {/* Right Column: Strategy, Documents & Security */}
                        <div className="opp-fund-right-col">
                          <div>
                            <div className="opp-fund-group-title">Investment Strategy</div>
                            <ul className="opp-fund-bullets">
                              {fund.investmentStrategy.map((bullet, idx) => (
                                <li key={idx}>{bullet}</li>
                              ))}
                            </ul>
                          </div>

                          <div>
                            <div className="opp-fund-group-title">Documents Provided to Investor</div>
                            <ul className="opp-fund-bullets">
                              {fund.documentsProvided.map((doc, idx) => (
                                <li key={idx}>{doc}</li>
                              ))}
                            </ul>
                          </div>

                          <div>
                            <div className="opp-fund-group-title">Security Structure & Trustee</div>
                            <ul className="opp-fund-bullets">
                              {fund.securityStructure.map((sec, idx) => (
                                <li key={idx}>{sec}</li>
                              ))}
                            </ul>
                          </div>
                        </div>
                      </div>
                    );
                  })()}
                </div>
              </div>
            );
          })()}
        </Modal>
      )}

      {/* ── Confirm Investment Amount Dialog ──────────────────────────────── */}
      <Modal
        isOpen={showConfirmDialog}
        onClose={() => setShowConfirmDialog(false)}
        title="Confirm Investment Amount"
        maxWidth={460}
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setShowConfirmDialog(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleConfirmAmount}
            >
              Confirm
            </button>
          </>
        }
      >
        <div style={{ fontSize: 14, color: 'var(--text-primary)', lineHeight: 1.6 }}>
          Set investment amount to{' '}
          <strong style={{ color: '#10b981' }}>
            {formatCurrency(parseFloat(amountInput) || 0)} ({formatIndianCurrencyWords(parseFloat(amountInput) || 0)})
          </strong>{' '}
          for <strong>{detailDeal?.customerName}</strong> under route{' '}
          <strong>{getDealRouteKey(detailDeal) === 'direct_aif' ? 'Direct AIF Route' : 'Debenture Route'}</strong>? This will be used for conversion.
        </div>
      </Modal>
    </div>
  );
};
