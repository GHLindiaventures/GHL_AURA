import React, { useState, useEffect } from 'react';
import { TrendingUp, Phone, ExternalLink, Edit2, Trash2, Download } from 'lucide-react';
import { Investor, CallRecord, Consultation, InvestmentOpportunity, Followup, Deal } from '../../types';
import Papa from 'papaparse';
import { useAuth } from '../../context/AuthContext';
import { useCall } from '../../context/CallContext';
import { getInvestors, saveInvestor as apiSaveInvestor, deleteInvestor as apiDeleteInvestor, getDeals, getCalls, getConsultations, getOpportunities, getFollowups } from '../../services/ghlApiService';
import { DataTable, Column, RowAction } from '../../components/common/DataTable';
import { StatusChip } from '../../components/common/StatusChip';
import { FilterBar } from '../../components/common/FilterBar';
import { Modal } from '../../components/common/Modal';
import { DocumentUploader } from '../../components/common/DocumentUploader';
import { DocumentList } from '../../components/common/DocumentList';
import { ErrorAlertBanner } from '../../components/common/ErrorAlertBanner';
import { Investor360Modal } from './Investor360Modal';
import { canPlaceCalls } from '../../utils/agentRoleUtils';
import { capacityForAmount } from '../../utils/investmentCapacity';
import { markRouteSeen, markSeenIds } from '../../components/layout/Sidebar';
import { toast } from '../../context/ToastContext';
import './InvestorsPage.css';

// ─── Form state shape ────────────────────────────────────────────────────────
interface InvestorForm {
  name: string;
  phone: string;
  email: string;
  status: 'Lead' | 'Active Investor' | 'HNW Investor' | 'Inactive';
  investmentCapacity: string;
  preferredAssetClass: string;
  assignedAgentId: string;
  assignedAgentName: string;
  referralSource: string;
  notes: string;
  committedAUM: string;
  investmentMandate: string;
  riskTolerance: 'Conservative' | 'Moderate' | 'Aggressive' | '';
}

const BLANK_FORM: InvestorForm = {
  name: '',
  phone: '',
  email: '',
  status: 'Active Investor',
  investmentCapacity: '',
  preferredAssetClass: '',
  assignedAgentId: '',
  assignedAgentName: '',
  referralSource: '',
  notes: '',
  committedAUM: '',
  investmentMandate: '',
  riskTolerance: '',
};

// ─── Component ───────────────────────────────────────────────────────────────
// One row per investment: an investor with a second converted deal (reinvestment) appears once for each deal.
type InvestmentRow = Investor & { __deal?: Deal; __rowKey?: string; __investmentNo?: number };

export const InvestorsPage: React.FC = () => {
  const { tenant, user } = useAuth();
  const { initiateCall } = useCall();

  const roleCode = user?.role?.code;
  const isExec = roleCode === 'sales_executive';
  const isIrm = roleCode === 'irm';
  const isGhlIrm = isIrm && tenant?.slug === 'ghl';
  const isGhlAdmin =
    (tenant?.slug === 'ghl' || tenant?.id === 't-ghl-01' || tenant?.id === '1') &&
    ['company_admin', 'admin', 'super_admin', 'ghl_admin'].includes(roleCode as string);

  // ── Core data ─────────────────────────────────────────────────────────────
  const [investors, setInvestors] = useState<Investor[]>([]);
  const [deals, setDeals] = useState<Deal[]>([]);
  const [allCalls, setAllCalls] = useState<CallRecord[]>([]);
  const [allConsultations, setAllConsultations] = useState<Consultation[]>([]);
  const [allOpportunities, setAllOpportunities] = useState<InvestmentOpportunity[]>([]);
  const [allFollowups, setAllFollowups] = useState<Followup[]>([]);

  // ── Drawer / 360 view ─────────────────────────────────────────────────────
  const [selectedInvestor, setSelectedInvestor] = useState<Investor | null>(null);
  const [drawerTab, setDrawerTab] = useState<
    'overview' | 'calls' | 'consultations' | 'opportunities' | 'followups' | 'documents'
  >('overview');
  const [docsTab, setDocsTab] = useState<'investor' | 'company'>('investor');

  // ── Filters ───────────────────────────────────────────────────────────────
  const [statusFilter, setStatusFilter] = useState('All');
  const [assetClassFilter, setAssetClassFilter] = useState('All');

  // ── Create / Edit modal ───────────────────────────────────────────────────
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingInvestor, setEditingInvestor] = useState<Investor | null>(null);
  const [form, setForm] = useState<InvestorForm>(BLANK_FORM);
  const [formErrors, setFormErrors] = useState<Partial<Record<keyof InvestorForm, string>>>({});

  const [loadError, setLoadError] = useState<string | null>(null);

  // ── Data loading ──────────────────────────────────────────────────────────
  const loadData = async () => {
    try {
      setLoadError(null);
      // allSettled: if a secondary list (e.g. calls) fails, the investors themselves must still load.
      const [resInv, resDeals, resCalls, resConsultations, resOpps, resFollowups] = await Promise.allSettled([
        getInvestors(tenant?.id),
        getDeals(tenant?.id),
        getCalls(tenant?.id),
        getConsultations(tenant?.id),
        getOpportunities(tenant?.id),
        getFollowups(tenant?.id),
      ]);
      const val = <T,>(r: PromiseSettledResult<T>, fb: T): T => (r.status === 'fulfilled' ? r.value : fb);
      if (resInv.status === 'rejected') {
        throw (resInv as PromiseRejectedResult).reason;
      }
      const loadedInvestors = val(resInv, []);
      setInvestors(loadedInvestors);
      const uid = user?.id ? String(user.id) : (user?.email ? user.email.toLowerCase().trim() : '');
      const tenantId = tenant?.id || tenant?.slug || 'ghl';
      markRouteSeen(tenantId, uid, 'investors', loadedInvestors, (inv: any) => String(inv.id || inv.investorId || inv.phone || inv.email));
      setDeals(val(resDeals, []));
      setAllCalls(val(resCalls, []));
      setAllConsultations(val(resConsultations, []));
      setAllOpportunities(val(resOpps, []));
      setAllFollowups(val(resFollowups, []));
    } catch (err: any) {
      console.error('Failed to load investor data:', err);
      setInvestors([]);
      setDeals([]);
      setAllCalls([]);
      setAllConsultations([]);
      setAllOpportunities([]);
      setAllFollowups([]);
      setLoadError(err?.message || 'Failed to load investor records from server.');
    }
  };

  useEffect(() => {
    loadData();
    const handleUpdate = () => loadData();
    window.addEventListener('nexus_storage_updated', handleUpdate);
    return () => window.removeEventListener('nexus_storage_updated', handleUpdate);
  }, [tenant?.id]);

  // Reset drawer tab whenever a different investor is selected
  useEffect(() => {
    setDrawerTab('overview');
  }, [selectedInvestor?.id]);

  // ── Role-based scoping ────────────────────────────────────────────────────
  // sales_executive and IRM see only their own investors; managers/admins see all
  const isScopedUser = isExec || isGhlIrm || isIrm;
  const scopedInvestors = isScopedUser
    ? investors.filter(
        inv =>
          (inv.assignedAgentId && String(inv.assignedAgentId) === String(user?.id)) ||
          (inv.assignedAgentName && inv.assignedAgentName === user?.name)
      )
    : investors;

  // Helper: locate matching deal for an investor record
  const dealMatchesInvestor = (d: Deal, inv: Investor): boolean => {
    const fDigits = (inv.phone || '').replace(/\D/g, '').slice(-10);
    if (d.customerId && String(d.customerId) === String(inv.id)) return true;
    const dDigits = (d.phone || '').replace(/\D/g, '').slice(-10);
    if (fDigits && dDigits && dDigits === fDigits) return true;
    if (d.email && inv.email && d.email.trim().toLowerCase() === inv.email.trim().toLowerCase()) return true;
    if ((!fDigits || !dDigits) && d.customerName && inv.name && d.customerName.trim().toLowerCase() === inv.name.trim().toLowerCase()) return true;
    return false;
  };
  // A row made for one investment carries its own deal (see investmentRows below).
  const getMatchingDeal = (inv: Investor): Deal | undefined =>
    (inv as InvestmentRow).__deal || deals.find(d => dealMatchesInvestor(d, inv));

  // Only converted customers/investors belong in Investor 360
  const isConvertedInvestor = (inv: Investor): boolean => {
    const norm = (inv.status || '').toLowerCase().replace(/[\s_-]/g, '');
    if (norm === 'activeinvestor' || norm === 'hnwinvestor' || norm === 'active' || norm === 'converted') {
      return true;
    }
    const match = getMatchingDeal(inv);
    if (match && (match.stage === 'converted' || match.stage === 'won')) {
      return true;
    }
    return false;
  };

  const convertedInvestors = scopedInvestors.filter(isConvertedInvestor);

  // ── Helper: resolve preferred asset class according to Option A ('Debenture' | 'Direct AIF') ──
  const getResolvedAssetClass = (inv: Investor, matchingDeal?: Deal): string => {
    const raw = (inv.preferredAssetClass || '').trim();
    if (raw) {
      const lower = raw.toLowerCase();
      if (lower.includes('debenture')) return 'Debenture';
      if (lower.includes('direct') || lower === 'aif') return 'Direct AIF';
      return raw;
    }
    const mandate = (inv.investmentMandate || '').toLowerCase();
    if (mandate.includes('debenture')) return 'Debenture';
    if (mandate.includes('direct')) return 'Direct AIF';

    if (matchingDeal) {
      if (matchingDeal.investmentRoute === 'debenture') return 'Debenture';
      if (matchingDeal.investmentRoute === 'direct_aif') return 'Direct AIF';
      const dType = (matchingDeal.investorType || '').toLowerCase();
      if (dType.includes('debenture')) return 'Debenture';
      if (dType.includes('direct')) return 'Direct AIF';
      if (matchingDeal.preferredAssetClass) {
        const dPref = matchingDeal.preferredAssetClass.toLowerCase();
        if (dPref.includes('debenture')) return 'Debenture';
        if (dPref.includes('direct') || dPref === 'aif') return 'Direct AIF';
        return matchingDeal.preferredAssetClass;
      }
    }
    return '';
  };

  // ── Filter options (Option A: Debenture, Direct AIF) ──────────────────────
  const assetClassOptions = [
    { value: 'Debenture', label: 'Debenture' },
    { value: 'Direct AIF', label: 'Direct AIF' },
  ];

  // ── Filtered list ─────────────────────────────────────────────────────────
  const filteredInvestors = convertedInvestors.filter(inv => {
    if (statusFilter !== 'All' && inv.status !== statusFilter) return false;
    if (assetClassFilter !== 'All') {
      const matchingDeal = getMatchingDeal(inv);
      const resolved = getResolvedAssetClass(inv, matchingDeal);
      if (resolved !== assetClassFilter) return false;
    }
    return true;
  });

  // ── One row per investment ────────────────────────────────────────────────
  const dealTime = (d: Deal) => new Date(d.stageEnteredAt || d.createdAt || 0).getTime();
  const investmentRows: InvestmentRow[] = filteredInvestors.flatMap((inv): InvestmentRow[] => {
    const converted = deals
      .filter(d => (d.stage === 'converted' || d.stage === 'won') && dealMatchesInvestor(d, inv))
      .sort((a, b) => dealTime(a) - dealTime(b));
    if (converted.length <= 1) return [inv];
    return converted.map((d, i) => ({ ...inv, __deal: d, __rowKey: `${inv.id}-${d.id}`, __investmentNo: i + 1 }));
  });
  // The row is a copy with extra fields: open / edit / delete always use the real investor record.
  const baseInvestor = (row: Investor): Investor => investors.find(i => i.id === row.id) || row;

  // ── Linked records for selected investor ──────────────────────────────────
  const investorCalls = allCalls.filter(
    c =>
      selectedInvestor &&
      (c.investorId === selectedInvestor.id || c.contactName === selectedInvestor.name),
  );

  const investorConsultations = allConsultations.filter(
    c =>
      selectedInvestor &&
      (c.investorId === selectedInvestor.id || c.investorName === selectedInvestor.name),
  );

  const investorOpportunities = allOpportunities.filter(
    o =>
      selectedInvestor &&
      (o.investorId === selectedInvestor.id || o.investorName === selectedInvestor.name),
  );

  const investorFollowups = allFollowups.filter(
    f =>
      selectedInvestor &&
      (f.contactId === selectedInvestor.id || f.contactName === selectedInvestor.name),
  );

  // ── Modal helpers ─────────────────────────────────────────────────────────
  const openEditModal = (inv: Investor) => {
    setEditingInvestor(inv);
    setForm({
      name: inv.name,
      phone: inv.phone,
      email: inv.email,
      status: inv.status,
      investmentCapacity: inv.investmentCapacity,
      preferredAssetClass: inv.preferredAssetClass,
      assignedAgentId: inv.assignedAgentId,
      assignedAgentName: inv.assignedAgentName,
      referralSource: inv.referralSource ?? '',
      notes: inv.notes,
      committedAUM: inv.committedAUM ?? '',
      investmentMandate: inv.investmentMandate ?? '',
      riskTolerance: inv.riskTolerance ?? '',
    });
    setFormErrors({});
    setIsModalOpen(true);
  };

  const closeModal = () => {
    setIsModalOpen(false);
    setEditingInvestor(null);
    setForm(BLANK_FORM);
    setFormErrors({});
  };

  const setField = <K extends keyof InvestorForm>(key: K, value: InvestorForm[K]) => {
    setForm(prev => ({ ...prev, [key]: value }));
    if (formErrors[key]) setFormErrors(prev => ({ ...prev, [key]: undefined }));
  };

  const handleSaveInvestor = async () => {
    if (!editingInvestor) return;

    const errors: Partial<Record<keyof InvestorForm, string>> = {};
    if (!form.name.trim()) errors.name = 'Name is required.';
    if (!form.phone.trim()) errors.phone = 'Phone is required.';
    if (Object.keys(errors).length > 0) {
      setFormErrors(errors);
      return;
    }

    const investorPayload: Investor = {
      id: editingInvestor.id,
      companyId: tenant?.id ?? '',
      name: form.name.trim(),
      phone: form.phone.trim(),
      email: form.email.trim(),
      status: form.status,
      investmentCapacity: form.investmentCapacity.trim(),
      preferredAssetClass: form.preferredAssetClass.trim(),
      assignedAgentId: form.assignedAgentId.trim() || (user?.id ?? ''),
      assignedAgentName: form.assignedAgentName.trim() || (user?.name ?? ''),
      referralSource: form.referralSource.trim() || undefined,
      createdAt: editingInvestor.createdAt,
      notes: form.notes.trim(),
      ...(form.committedAUM.trim() ? { committedAUM: form.committedAUM.trim() } : {}),
      ...(form.investmentMandate.trim() ? { investmentMandate: form.investmentMandate.trim() } : {}),
      ...(form.riskTolerance ? { riskTolerance: form.riskTolerance as Investor['riskTolerance'] } : {}),
    };

    try {
      const saved = await apiSaveInvestor(investorPayload);
      closeModal();
      setSelectedInvestor(saved);
      loadData();
    } catch (err) {
      console.error('[InvestorsPage] Failed to save investor:', err);
    }
  };

  // ── CSV Export ────────────────────────────────────────────────────────────
  const handleExportCSV = () => {
    const rows = filteredInvestors.map(inv => ({
      Name: inv.name,
      Phone: inv.phone,
      Email: inv.email,
      Status: inv.status,
      'Investment Capacity': inv.investmentCapacity,
      'Preferred Asset Class': inv.preferredAssetClass,
      'Committed AUM': inv.committedAUM ?? '',
      'Investment Mandate': inv.investmentMandate ?? '',
      'Risk Tolerance': inv.riskTolerance ?? '',
      'Assigned Consultant': inv.assignedAgentName,
      'Referral Source': inv.referralSource ?? '',
      'Created At': inv.createdAt,
      Notes: inv.notes,
    }));
    const csv = Papa.unparse(rows);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `investors_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // ── Delete handler ────────────────────────────────────────────────────────
  const handleDeleteInvestor = async (inv: Investor) => {
    if (!window.confirm(`Delete investor "${inv.name}"? This cannot be undone.`)) return;
    try {
      await apiDeleteInvestor(inv.id);
      if (selectedInvestor?.id === inv.id) setSelectedInvestor(null);
      toast.success(`Investor "${inv.name}" deleted.`);
    } catch (err: any) {
      console.error('Failed to delete investor:', err);
      toast.error(err?.message || 'Failed to delete investor.');
    }
  };

  // ── Table columns ─────────────────────────────────────────────────────────
  const columns: Column<Investor>[] = [
    {
      key: 'name',
      header: 'Investor Profile',
      sortable: true,
      render: inv => (
        <div>
          <div className="investor-name-cell">
            {inv.name}
            {(inv as InvestmentRow).__investmentNo ? (
              <span
                style={{ marginLeft: 8, fontSize: 10, fontWeight: 700, padding: '2px 7px', borderRadius: 999, background: 'rgba(245,158,11,0.15)', color: '#b45309' }}
              >
                {(inv as InvestmentRow).__investmentNo === 1 ? 'First investment' : `Reinvestment ${(inv as InvestmentRow).__investmentNo! - 1}`}
              </span>
            ) : null}
          </div>
          <div className="investor-meta-cell">
            {inv.phone} {inv.email && `• ${inv.email}`}
          </div>
        </div>
      ),
    },
    {
      key: 'investmentCapacity',
      header: 'Capital Capacity',
      sortable: true,
      render: inv => {
        const rawCap = inv.investmentCapacity;
        // A plain number (e.g. 100000000) is shown as its capacity band
        const cap = rawCap && /^\d+(\.\d+)?$/.test(String(rawCap).trim()) ? (capacityForAmount(Number(rawCap)) || rawCap) : rawCap;
        const hasCap = cap && cap !== '—' && cap.trim() !== '' && cap.toLowerCase() !== 'not specified';
        return hasCap ? (
          <span className="investor-capacity-badge">{cap}</span>
        ) : (
          <span className="not-specified-badge">Not Specified</span>
        );
      },
    },
    ...(isExec ? [] : [{
      key: 'preferredAssetClass',
      header: 'Preferred Asset Class',
      sortable: true,
      render: (inv: Investor) => {
        const matchingDeal = getMatchingDeal(inv);
        const pref = getResolvedAssetClass(inv, matchingDeal);
        return pref ? (
          <span style={{ fontSize: 12, fontWeight: 600 }}>{pref}</span>
        ) : (
          <span className="not-specified-badge">Not Specified</span>
        );
      },
    } as Column<Investor>]),
    ...(isGhlIrm ? [{
      key: 'investmentAmount' as any,
      header: 'Investment Amount',
      sortable: true,
      render: (inv: Investor) => {
        const matchingDeal = getMatchingDeal(inv);
        const amt = matchingDeal?.value || (inv.committedAUM && !isNaN(Number(inv.committedAUM)) && Number(inv.committedAUM) > 0 ? Number(inv.committedAUM) : null);
        return amt ? (
          <span style={{ fontWeight: 700, color: '#059669', fontSize: 13 }}>
            {`₹${amt.toLocaleString('en-IN')}`}
          </span>
        ) : (
          <span className="not-specified-badge">Not Specified</span>
        );
      },
    } as Column<Investor>] : []),
    {
      key: 'status',
      header: 'KYC / Investor Status',
      sortable: true,
      render: inv => {
        const match = getMatchingDeal(inv);
        const displayStatus = (match && (match.stage === 'converted' || match.stage === 'won') && inv.status === 'Lead')
          ? 'Active Investor'
          : inv.status;
        return <StatusChip status={displayStatus} size="sm" />;
      },
    },
    {
      key: 'assignedAgentName',
      header: 'Wealth Consultant',
      render: inv => <span style={{ fontSize: 12 }}>{inv.assignedAgentName}</span>,
    },
  ];

  const rowActions: RowAction<Investor>[] = [
    {
      label: 'Call Customer',
      icon: <Phone size={14} color="#059669" style={{ marginRight: 6 }} />,
      onClick: inv => initiateCall(inv.name, inv.phone, 'customer', inv.id, undefined, 'investor_360'),
      hidden: () => !canPlaceCalls(user),
    },
    {
      label: 'View Investor 360',
      icon: <ExternalLink size={14} style={{ marginRight: 6 }} />,
      onClick: inv => setSelectedInvestor(baseInvestor(inv)),
    },
    {
      label: 'Edit Investor',
      icon: <Edit2 size={14} color="var(--primary-600)" style={{ marginRight: 6 }} />,
      onClick: inv => openEditModal(baseInvestor(inv)),
      hidden: () => isGhlAdmin,
    },
    {
      label: 'Delete Investor',
      icon: <Trash2 size={14} color="#dc2626" style={{ marginRight: 6 }} />,
      onClick: inv => handleDeleteInvestor(baseInvestor(inv)),
      hidden: () => isIrm || isGhlAdmin,
    },
  ];

  // ── Shared tab button style helper ────────────────────────────────────────
  const tabBtnStyle = (active: boolean): React.CSSProperties => ({
    borderRadius: 0,
    borderBottom: active ? '2px solid var(--primary-600)' : '2px solid transparent',
    color: active ? 'var(--primary-600)' : 'var(--text-secondary)',
    fontWeight: active ? 700 : 500,
    padding: '10px 14px',
    fontSize: 13,
    background: 'none',
    border: 'none',
    borderBottomStyle: 'solid',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  });

  // ─────────────────────────────────────────────────────────────────────────
  return (
    <div className="investors-page-container">
      {selectedInvestor ? (
        <Investor360Modal
          isOpen={true}
          isInline={true}
          onClose={() => setSelectedInvestor(null)}
          investor={selectedInvestor}
          deals={deals}
          calls={allCalls}
          consultations={allConsultations}
          opportunities={allOpportunities}
          followups={allFollowups}
          tenant={tenant}
          isGhlAdmin={isGhlAdmin}
          onEditInvestor={inv => {
            openEditModal(inv);
          }}
          onCallCustomer={
            canPlaceCalls(user)
              ? (name, phone, entityId) => {
                  initiateCall(name, phone, 'customer', entityId, undefined, 'investor_360');
                }
              : undefined
          }
        />
      ) : (
        <>
          {/* Header */}
          <div className="page-header">
            <div>
              <h1 className="page-title">
                <TrendingUp size={24} color={isGhlIrm ? '#10b981' : '#0284c7'} />{' '}
                {isGhlIrm ? 'Converted Investors 360' : 'High Net-Worth Investors 360'}
              </h1>
              <p className="page-subtitle">
                {isGhlIrm
                  ? 'HNIs, family offices, and institutional partners who have completed the full pipeline and committed capital.'
                  : `Private wealth client directory, institutional capital allocation, and mandate tracking for ${tenant?.name}.`}
              </p>
            </div>

            {/* Header actions */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <button
                id="investors-export-csv"
                className="btn btn-secondary"
                style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}
                onClick={handleExportCSV}
              >
                <Download size={15} /> Export CSV
              </button>
            </div>
          </div>

          <ErrorAlertBanner message={loadError} />

          {/* ── Data table ───────────────────────────────────────────────────── */}
          <DataTable
            columns={columns}
            data={investmentRows}
            keyExtractor={inv => (inv as InvestmentRow).__rowKey || inv.id}
            rowActions={rowActions}
            onRowClick={inv => setSelectedInvestor(baseInvestor(inv))}
            searchPlaceholder="Search investors by name, asset class, or capacity..."
            filtersNode={
              <FilterBar
                filters={[
                  {
                    key: 'status',
                    label: 'Status',
                    value: statusFilter,
                    onChange: setStatusFilter,
                    options: [
                      { value: 'Active Investor', label: 'Active Investor' },
                      { value: 'HNW Investor', label: 'HNW Investor' },
                      { value: 'Inactive', label: 'Inactive' },
                    ],
                  },
                  ...(isExec ? [] : [{
                    key: 'assetClass',
                    label: 'Asset Class',
                    value: assetClassFilter,
                    onChange: setAssetClassFilter,
                    options: assetClassOptions,
                  }]),
                ]}
                onClearAll={() => {
                  setStatusFilter('All');
                  setAssetClassFilter('All');
                }}
              />
            }
          />
        </>
      )}

      {/* ── Edit Investor Modal ─────────────────────────────────────────── */}
      <Modal
        isOpen={isModalOpen && !!editingInvestor && !isGhlAdmin}
        onClose={closeModal}
        title="Edit Investor"
        subtitle={
          editingInvestor
            ? `Editing profile for ${editingInvestor.name}.`
            : ''
        }
        maxWidth={620}
        footer={
          <>
            <button className="btn btn-secondary" onClick={closeModal}>
              Cancel
            </button>
            <button
              className="btn btn-primary"
              onClick={handleSaveInvestor}
            >
              Update Investor
            </button>
          </>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* Row: Name + Phone */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div className="form-group">
              <label htmlFor="inv-form-name" className="form-label">Name *</label>
              <input
                id="inv-form-name"
                name="name"
                autoComplete="name"
                className={`form-input${formErrors.name ? ' is-invalid' : ''}`}
                placeholder="e.g. Rajiv Mehta"
                value={form.name}
                onChange={e => setField('name', e.target.value)}
              />
              {formErrors.name && <div className="form-error">{formErrors.name}</div>}
            </div>
            <div className="form-group">
              <label htmlFor="inv-form-phone" className="form-label">Phone *</label>
              <input
                id="inv-form-phone"
                name="phone"
                autoComplete="tel"
                className={`form-input${formErrors.phone ? ' is-invalid' : ''}`}
                placeholder="e.g. +91 98765 43210"
                value={form.phone}
                onChange={e => setField('phone', e.target.value)}
              />
              {formErrors.phone && <div className="form-error">{formErrors.phone}</div>}
            </div>
          </div>

          {/* Row: Email + Status */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div className="form-group">
              <label htmlFor="inv-form-email" className="form-label">Email</label>
              <input
                id="inv-form-email"
                name="email"
                autoComplete="email"
                className="form-input"
                placeholder="e.g. rajiv@example.com"
                value={form.email}
                onChange={e => setField('email', e.target.value)}
              />
            </div>
            <div className="form-group">
              <label htmlFor="inv-form-status" className="form-label">Status</label>
              <select
                id="inv-form-status"
                name="status"
                className="form-select"
                value={form.status}
                onChange={e => setField('status', e.target.value as InvestorForm['status'])}
              >
                <option value="Active Investor">Active Investor</option>
                <option value="HNW Investor">HNW Investor</option>
                <option value="Inactive">Inactive</option>
              </select>
            </div>
          </div>

          {/* Row: Capital Capacity + Preferred Asset Class */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div className="form-group">
              <label htmlFor="inv-form-capacity" className="form-label">Investment Capacity</label>
              <input
                id="inv-form-capacity"
                name="investmentCapacity"
                className="form-input"
                placeholder="e.g. ₹5 Cr"
                value={form.investmentCapacity}
                onChange={e => setField('investmentCapacity', e.target.value)}
              />
            </div>
            {!isExec && (
              <div className="form-group">
                <label htmlFor="inv-form-asset-class" className="form-label">Preferred Asset Class</label>
                <input
                  id="inv-form-asset-class"
                  name="preferredAssetClass"
                  className="form-input"
                  placeholder="e.g. Residential, Commercial"
                  value={form.preferredAssetClass}
                  onChange={e => setField('preferredAssetClass', e.target.value)}
                />
              </div>
            )}
          </div>

          {/* Row: Committed AUM + Risk Tolerance */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div className="form-group">
              <label htmlFor="inv-form-aum" className="form-label">Committed AUM</label>
              <input
                id="inv-form-aum"
                name="committedAUM"
                className="form-input"
                placeholder="e.g. ₹2.5 Cr"
                value={form.committedAUM}
                onChange={e => setField('committedAUM', e.target.value)}
              />
            </div>
            <div className="form-group">
              <label htmlFor="inv-form-risk" className="form-label">Risk Tolerance</label>
              <select
                id="inv-form-risk"
                name="riskTolerance"
                className="form-select"
                value={form.riskTolerance}
                onChange={e =>
                  setField(
                    'riskTolerance',
                    e.target.value as InvestorForm['riskTolerance'],
                  )
                }
              >
                <option value="">— Not specified —</option>
                <option value="Conservative">Conservative</option>
                <option value="Moderate">Moderate</option>
                <option value="Aggressive">Aggressive</option>
              </select>
            </div>
          </div>

          {/* Investment Mandate */}
          <div className="form-group">
            <label htmlFor="inv-form-mandate" className="form-label">Investment Mandate</label>
            <input
              id="inv-form-mandate"
              name="investmentMandate"
              className="form-input"
              placeholder="e.g. Long-term capital appreciation in Tier-1 commercial assets"
              value={form.investmentMandate}
              onChange={e => setField('investmentMandate', e.target.value)}
            />
          </div>

          {/* Row: Referral Source + Assigned Consultant */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div className="form-group">
              <label htmlFor="inv-form-referral" className="form-label">Referral Source</label>
              <input
                id="inv-form-referral"
                name="referralSource"
                className="form-input"
                placeholder="e.g. Private Network, Bank"
                value={form.referralSource}
                onChange={e => setField('referralSource', e.target.value)}
              />
            </div>
            <div className="form-group">
              <label htmlFor="inv-form-consultant" className="form-label">
                Assigned Consultant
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
                  id="inv-form-consultant"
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
                  id="inv-form-consultant"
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
          </div>

          {/* Notes */}
          <div className="form-group">
            <label htmlFor="inv-form-notes" className="form-label">Notes</label>
            <textarea
              id="inv-form-notes"
              name="notes"
              className="form-input"
              rows={3}
              placeholder="Advisory notes, risk profile summary, key investment preferences…"
              value={form.notes}
              onChange={e => setField('notes', e.target.value)}
              style={{ resize: 'vertical' }}
            />
          </div>
        </div>
      </Modal>
    </div>
  );
};
