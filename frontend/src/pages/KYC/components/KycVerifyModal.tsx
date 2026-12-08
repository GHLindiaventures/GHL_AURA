import React, { useState, useCallback, useEffect } from 'react';
import {
  ShieldCheck,
  Check,
  X,
  ChevronDown,
  ChevronUp,
  AlertCircle,
  User,
  Building,
  CreditCard,
  Users,
  Camera,
  Clock,
  Eye,
  EyeOff,
  FileText,
  CheckCircle2,
  Edit3,
  Save,
} from 'lucide-react';
import { Modal } from '../../../components/common/Modal';
import { Deal } from '../../../types';
import { KycChecklist } from '../../../services/kycService';
import { useAuth } from '../../../context/AuthContext';
import { PERMISSIONS } from '../../../constants/permissions';
import { fetchLiveKycForDeal } from '../helpers/fetchLiveKyc';
import { EXTERNAL_VERIFICATION_LINKS } from '../../../constants/externalLinks';
import { maskAadhaar, maskAccount } from '../../../utils/kycValidators';
import { openDocumentPreview } from '../../../utils/documentPreview';
import { saveKycLocal } from '../../../utils/kycStorage';
import './KycVerifyModal.css';
import { apiClient } from '../../../services/apiClient';

// ── Types ──────────────────────────────────────────────────────────────────────

type SectionStatus = 'unchecked' | 'verified' | 'wrong';

interface SectionState {
  status: SectionStatus;
  reason: string;
  expanded: boolean;
  viewedOnce: boolean;
  reviewedBy?: string;
  reviewedAt?: string;
}

export type KycSectionKey = 'pan' | 'aadhaar' | 'bank' | 'demat' | 'nominee' | 'liveness';

interface KycVerifyModalProps {
  isOpen: boolean;
  onClose: () => void;
  deal: Deal;
  profileKycData: Record<string, any>;
  onSaveVerification: (
    status: 'Pending' | 'Wrong' | 'Verified',
    comment?: string,
    flaggedSections?: string[],
    checklist?: KycChecklist,
  ) => Promise<void>;
  onShowToast: (msg: string) => void;
}

// ── Field helpers ──────────────────────────────────────────────────────────────

function NotProvided() {
  return <span className="kvm-not-provided">Not provided</span>;
}

function DetailField({ label, value, extra }: { label: string; value?: string | null; extra?: React.ReactNode }) {
  return (
    <div className="kvm-detail-row">
      <span className="kvm-detail-label">{label}</span>
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        {value ? <span className="kvm-detail-val">{value}</span> : <NotProvided />}
        {extra}
      </div>
    </div>
  );
}

function formatAadhaar(v?: string | null) {
  if (!v) return null;
  const clean = v.replace(/\s/g, '');
  return clean.replace(/(.{4})/g, '$1 ').trim();
}

/**
 * Masked by default for privacy, but verifier can click Show/Hide to compare against documents.
 */
function SensitiveField({
  label,
  full,
  masked,
  extra,
}: {
  label: string;
  full?: string | null;
  masked?: string | null;
  extra?: React.ReactNode;
}) {
  const [revealed, setRevealed] = useState(false);
  if (!full) {
    return <DetailField label={label} value={null} extra={extra} />;
  }
  return (
    <div className="kvm-detail-row">
      <span className="kvm-detail-label">{label}</span>
      <span className="kvm-detail-val" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        {revealed ? full : masked}
        <button
          type="button"
          onClick={() => setRevealed(r => !r)}
          title={revealed ? 'Hide full value' : 'Show full value to verify'}
          aria-label={revealed ? `Hide ${label}` : `Show ${label}`}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            border: '1px solid var(--border-color, #e2e8f0)',
            background: 'var(--bg-surface, #ffffff)',
            borderRadius: 6,
            padding: '2px 8px',
            fontSize: 11,
            fontWeight: 600,
            cursor: 'pointer',
            color: 'var(--text-secondary, #475569)',
          }}
        >
          {revealed ? <EyeOff size={12} /> : <Eye size={12} />}
          {revealed ? 'Hide' : 'Show'}
        </button>
        {extra}
      </span>
    </div>
  );
}

// ── Document Preview Component ────────────────────────────────────────────────

interface DocPreviewProps {
  label: string;
  doc?: { name?: string; url?: string } | null;
  onView: (doc: { name: string; url?: string }) => void;
}

function DocumentPreviewBar({ label, doc, onView }: DocPreviewProps) {
  if (!doc?.url) {
    return (
      <div className="kvm-doc-missing-bar">
        <AlertCircle size={13} />
        <span>No {label} document uploaded</span>
      </div>
    );
  }

  return (
    <div className="kvm-doc-preview-bar">
      <div className="kvm-doc-preview-info">
        <FileText size={16} color="var(--primary-600, #2563eb)" />
        <div className="kvm-doc-text-group">
          <span className="kvm-doc-filename">{doc.name || `${label} (Uploaded)`}</span>
          <span className="kvm-doc-badge">Attached</span>
        </div>
      </div>
      <button
        type="button"
        className="kvm-view-doc-btn"
        onClick={() => onView({ name: doc.name || label, url: doc.url })}
        title={`Inspect ${label} proof`}
      >
        <Eye size={13} /> View Document
      </button>
    </div>
  );
}

// ── Section Detail Renderers ──────────────────────────────────────────────────

function PanDetails({
  data,
  onViewDoc,
  onShowToast,
}: {
  data: Record<string, any>;
  onViewDoc: (doc: { name: string; url?: string }) => void;
  onShowToast?: (msg: string) => void;
}) {
  const doc = data.panDoc?.url ? data.panDoc : data.panDocumentUrl ? { name: 'PAN Card Proof', url: data.panDocumentUrl } : null;

  return (
    <div className="kvm-detail-block">
      <DetailField
        label="PAN Number"
        value={data.panNumber}
        extra={
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            title="Verify PAN on Income Tax portal"
            aria-label="Verify PAN on Income Tax portal"
            onClick={() => {
              const rawPan = data.panNumber ? String(data.panNumber).trim() : '';
              if (rawPan && rawPan !== '—' && rawPan.toLowerCase() !== 'not provided') {
                try {
                  navigator.clipboard.writeText(rawPan);
                  onShowToast?.('PAN copied. Paste it on the Income Tax portal.');
                } catch {}
              }
              window.open(EXTERNAL_VERIFICATION_LINKS.PAN, '_blank', 'noopener,noreferrer');
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '2px 8px',
              fontSize: 11,
              fontWeight: 600,
              cursor: 'pointer',
              borderRadius: 6,
            }}
          >
            <ShieldCheck size={12} /> <span>Verify PAN</span>
          </button>
        }
      />
      <DetailField label="Name as per PAN" value={data.nameAsPerPan || data.investorName} />
      <DetailField label="Father's Name" value={data.fatherName} />
      <DocumentPreviewBar label="PAN Card" doc={doc} onView={onViewDoc} />
    </div>
  );
}

function AadhaarDetails({
  data,
  onViewDoc,
}: {
  data: Record<string, any>;
  onViewDoc: (doc: { name: string; url?: string }) => void;
}) {
  const doc = data.aadhaarDoc?.url ? data.aadhaarDoc : data.aadhaarDocumentUrl ? { name: 'Aadhaar Card Proof', url: data.aadhaarDocumentUrl } : null;

  return (
    <div className="kvm-detail-block">
      <SensitiveField
        label="Aadhaar Number"
        full={formatAadhaar(data.aadhaarNumber)}
        masked={maskAadhaar(data.aadhaarNumber)}
        extra={
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            title="Verify Aadhaar on UIDAI portal"
            aria-label="Verify Aadhaar on UIDAI portal"
            onClick={() => {
              window.open(EXTERNAL_VERIFICATION_LINKS.AADHAAR, '_blank', 'noopener,noreferrer');
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '2px 8px',
              fontSize: 11,
              fontWeight: 600,
              cursor: 'pointer',
              borderRadius: 6,
            }}
          >
            <ShieldCheck size={12} /> <span>Verify Aadhaar</span>
          </button>
        }
      />
      <DetailField label="Name on Document" value={data.nameAsPerPan || data.investorName} />
      <DetailField label="Date of Birth" value={data.dob || data.dateOfBirth} />
      <DetailField
        label="Permanent Address"
        value={
          data.address ||
          [data.addressLine1, data.addressLine2, data.city, data.state, data.pincode].filter(Boolean).join(', ')
        }
      />
      <DetailField label="Pincode" value={data.pincode} />
      <DocumentPreviewBar label="Aadhaar Card" doc={doc} onView={onViewDoc} />
    </div>
  );
}

function BankDetails({
  data,
  onViewDoc,
}: {
  data: Record<string, any>;
  onViewDoc: (doc: { name: string; url?: string }) => void;
}) {
  const doc = data.bankProofDoc?.url ? data.bankProofDoc : data.bankChequeUrl ? { name: 'Cancelled Cheque / Bank Statement', url: data.bankChequeUrl } : null;

  return (
    <div className="kvm-detail-block">
      <DetailField label="Account Holder" value={data.accountHolderName || data.nameAsPerPan || data.investorName} />
      <DetailField label="Bank Name" value={data.bankName} />
      <SensitiveField
        label="Account Number"
        full={data.accountNumber}
        masked={maskAccount(data.accountNumber)}
      />
      <DetailField label="Account Type" value={data.accountType} />
      <DetailField label="IFSC Code" value={data.ifscCode} />
      <DetailField label="Branch" value={data.branchName} />
      <DocumentPreviewBar label="Bank Proof / Cheque" doc={doc} onView={onViewDoc} />
    </div>
  );
}

function DematDetails({
  data,
  onViewDoc,
}: {
  data: Record<string, any>;
  onViewDoc: (doc: { name: string; url?: string }) => void;
}) {
  const doc = data.dematDoc?.url ? data.dematDoc : data.dematDocumentUrl ? { name: 'Client Master Report (CMR)', url: data.dematDocumentUrl } : null;
  const isWaived = false; // a skipped demat is shown as Not provided, never as a waiver

  if (isWaived) {
    return (
      <div className="kvm-detail-block">
        <div style={{ color: 'var(--text-secondary)', fontSize: 13, padding: '4px 0' }}>
          Investor declared: <strong>No Demat Account (Opted Out / Mutual Funds &amp; Direct Only)</strong>.
        </div>
      </div>
    );
  }

  return (
    <div className="kvm-detail-block">
      <DetailField label="Depository" value={data.dematDepository || (data.dpId ? 'NSDL/CDSL' : null)} />
      <DetailField label="DP ID" value={data.dpId || data.dematDpId} />
      <DetailField label="Client ID" value={data.dematClientId} />
      <SensitiveField
        label="Demat A/C No."
        full={data.dematAccountNumber}
        masked={data.dematAccountNumber ? maskAccount(data.dematAccountNumber) : null}
      />
      <DocumentPreviewBar label="Demat Statement / CMR" doc={doc} onView={onViewDoc} />
    </div>
  );
}

function NomineeDetails({ data }: { data: Record<string, any> }) {
  let nomineesList: any[] = [];
  if (Array.isArray(data.nominees) && data.nominees.length > 0) {
    nomineesList = data.nominees;
  } else if (data.nomineesJson) {
    try {
      const parsed = typeof data.nomineesJson === 'string' ? JSON.parse(data.nomineesJson) : data.nomineesJson;
      if (Array.isArray(parsed)) nomineesList = parsed;
    } catch {}
  }

  if (nomineesList.length === 0 || !nomineesList[0]?.name) {
    return (
      <div className="kvm-detail-block">
        <div style={{ color: 'var(--text-secondary)', fontSize: 13, padding: '4px 0' }}>
          No nominee provided (skipped).
        </div>
      </div>
    );
  }

  return (
    <div className="kvm-detail-block">
      <div className="kvm-nominee-list">
        {nomineesList.map((nom, idx) => (
          <div key={idx} className="kvm-nominee-card">
            <div className="kvm-nominee-card-header">
              <span className="kvm-nominee-name">{nom.name || nom.nomineeName || `Nominee ${idx + 1}`}</span>
              <span className="kvm-nominee-share">{nom.allocationPercentage ?? nom.nomineeAllocation ?? 100}% Share</span>
            </div>
            <DetailField label="Relationship" value={nom.relationship || nom.nomineeRelationship} />
            <DetailField label="Date of Birth" value={nom.dob || nom.nomineeDob} />
            {nom.guardianName && <DetailField label="Guardian Name" value={nom.guardianName} />}
            {nom.address && <DetailField label="Address" value={nom.address || nom.nomineeAddress} />}
          </div>
        ))}
      </div>
    </div>
  );
}

interface FaceCompareItem {
  against: string;
  verdict: 'match' | 'mismatch' | 'uncertain' | 'skipped';
  confidence: number;
  reason: string;
}

/** Compares the selfie with the PAN / Aadhaar photo using the local Ollama vision model (an AI suggestion, never automatic approval). */
function FaceMatchPanel({ kycId }: { kycId?: number | string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ available: boolean; model: string; message: string; comparisons: FaceCompareItem[] } | null>(null);

  const run = async () => {
    if (!kycId || !/^\d+$/.test(String(kycId))) {
      setError('This KYC has no saved record yet, so the faces cannot be compared.');
      return;
    }
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const res = await apiClient.fetchRaw(`/irm/kyc/${kycId}/face-match`, { method: 'POST' }, 300000);
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) throw new Error(json?.message || `Face match failed (HTTP ${res.status}).`);
      setResult(json.data);
    } catch (e: any) {
      setError(e?.message || 'Face match failed.');
    } finally {
      setBusy(false);
    }
  };

  const tone = (v: string) =>
    v === 'match' ? { c: '#059669', t: 'Face matches' }
    : v === 'mismatch' ? { c: '#dc2626', t: 'Face does NOT match' }
    : v === 'skipped' ? { c: '#64748b', t: 'Not compared' }
    : { c: '#b45309', t: 'Not sure' };

  return (
    <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px dashed var(--border-color, #e2e8f0)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-secondary btn-sm" onClick={run} disabled={busy} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <Camera size={13} /> {busy ? 'Comparing faces…' : 'Compare faces (AI)'}
        </button>
        <span style={{ fontSize: 11, color: 'var(--text-secondary, #64748b)' }}>
          Compares the selfie / passport photo with the PAN and Aadhaar photos. It is only a suggestion: check the photos yourself.
        </span>
      </div>
      {error && <div style={{ marginTop: 8, color: '#dc2626', fontSize: 12, fontWeight: 600 }}>{error}</div>}
      {result && (
        <div style={{ marginTop: 8, display: 'grid', gap: 6 }}>
          {result.message && <div style={{ color: '#b45309', fontSize: 12, fontWeight: 600 }}>{result.message}</div>}
          {result.comparisons.map(c => {
            const t = tone(c.verdict);
            return (
              <div key={c.against} style={{ fontSize: 12.5 }}>
                <strong style={{ color: t.c }}>
                  {c.against}: {t.t}
                </strong>
                <span style={{ color: 'var(--text-secondary, #64748b)' }}> — {c.reason}</span>
              </div>
            );
          })}
          {result.available && <div style={{ fontSize: 11, color: 'var(--text-secondary, #94a3b8)' }}>Checked by the local model {result.model}.</div>}
        </div>
      )}
    </div>
  );
}

function LivenessDetails({
  data,
  onViewDoc,
  kycId,
}: {
  data: Record<string, any>;
  onViewDoc: (doc: { name: string; url?: string }) => void;
  kycId?: number | string;
}) {
  const photoUrl = data.photoUrl;

  return (
    <div className="kvm-detail-block">
      <div className="kvm-liveness-container">
        {photoUrl ? (
          <div
            className="kvm-selfie-thumbnail-box"
            onClick={() => onViewDoc({ name: 'Biometric Selfie Photo', url: photoUrl })}
            title="Click to view full photo"
          >
            <img src={photoUrl} alt="Investor Selfie" />
            <span className="kvm-selfie-zoom-hint">View Photo</span>
          </div>
        ) : (
          <div
            className="kvm-selfie-thumbnail-box"
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#94a3b8' }}
          >
            <Camera size={24} />
          </div>
        )}

        <div className="kvm-liveness-info">
          <DetailField
            label="Capture Status"
            value={
              photoUrl
                ? 'Selfie Uploaded (Awaiting IRM Verification)'
                : data.isAssisted || data.customerKycStatus?.includes('Assisted')
                ? 'In-Person Assisted Verification (Identity Confirmed by Advisor)'
                : 'Not submitted'
            }
          />
          <DetailField
            label="Consent Undertaking"
            value={data.customerConsentTimestamp || data.submittedAt ? 'SEBI Digital Undertaking Confirmed' : 'In-Person / Digital Consent Confirmed'}
          />
          <DetailField
            label="Submission Time"
            value={
              data.submittedAt
                ? new Date(data.submittedAt).toLocaleString('en-IN', {
                    day: 'numeric',
                    month: 'short',
                    year: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  })
                : 'Recorded at submission'
            }
          />
        </div>
      </div>
      <FaceMatchPanel kycId={kycId} />
    </div>
  );
}

// ── Constants ─────────────────────────────────────────────────────────────────

const SECTION_LABELS: Record<KycSectionKey, string> = {
  pan: 'PAN Details & Document',
  aadhaar: 'Aadhaar & Address Verification',
  bank: 'Bank Account & Proof',
  demat: 'Demat Account & Depository',
  nominee: 'Nominee Details & Allocation',
  liveness: 'Biometric Selfie & Liveness',
};

const SECTION_KEYS: KycSectionKey[] = ['pan', 'aadhaar', 'bank', 'demat', 'nominee', 'liveness'];

function SectionIcon({ k }: { k: KycSectionKey }) {
  switch (k) {
    case 'pan':
      return <ShieldCheck size={15} color="#2563eb" />;
    case 'aadhaar':
      return <User size={15} color="#059669" />;
    case 'bank':
      return <Building size={15} color="#7c3aed" />;
    case 'demat':
      return <CreditCard size={15} color="#0891b2" />;
    case 'nominee':
      return <Users size={15} color="#d97706" />;
    case 'liveness':
      return <Camera size={15} color="#e11d48" />;
  }
}

// ── Local Storage Draft helper ────────────────────────────────────────────────

function loadDraft(dealId: string): Record<KycSectionKey, Partial<SectionState>> | null {
  try {
    const raw = localStorage.getItem('nexus_kyc_verify_draft_' + dealId);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function persistDraftLocally(dealId: string, sections: Record<KycSectionKey, SectionState>) {
  const payload: Record<string, any> = {};
  for (const [k, v] of Object.entries(sections)) {
    payload[k] = { status: v.status, reason: v.reason, reviewedBy: v.reviewedBy, reviewedAt: v.reviewedAt };
  }
  localStorage.setItem('nexus_kyc_verify_draft_' + dealId, JSON.stringify(payload));
}

// ── Main Component ────────────────────────────────────────────────────────────

export const KycVerifyModal: React.FC<KycVerifyModalProps> = ({
  isOpen,
  onClose,
  deal,
  profileKycData,
  onSaveVerification,
  onShowToast,
}) => {
  const { user, permissions } = useAuth();
  const canVerify = Boolean(
    (permissions && Array.isArray(permissions) && permissions.includes(PERMISSIONS.KYC_VERIFY)) ||
    user?.role?.code === 'irm' ||
    user?.role?.code === 'company_admin' ||
    user?.role?.code === 'super_admin'
  );

  // Real submitted record fetched live from backend
  const [liveKycData, setLiveKycData] = useState<any | null>(null);

  useEffect(() => {
    if (!isOpen || !deal) {
      setLiveKycData(null);
      return;
    }
    const fetchLiveKyc = async () => {
      const data = await fetchLiveKycForDeal(deal);
      if (data) setLiveKycData(data);
    };
    fetchLiveKyc();
  }, [isOpen, deal]);

  // Combined data prioritizing live backend data with fallback to profile data
  const mergedData: Record<string, any> = {
    ...profileKycData,
    ...(liveKycData || {}),
    panNumber: liveKycData?.panNumber || profileKycData?.panNumber,
    nameAsPerPan: liveKycData?.nameAsPerPan || profileKycData?.nameAsPerPan || deal.customerName,
    fatherName: liveKycData?.fatherName || profileKycData?.fatherName,
    aadhaarNumber: liveKycData?.aadhaarNumber || profileKycData?.aadhaarNumber,
    dob: liveKycData?.dateOfBirth || liveKycData?.dob || profileKycData?.dob,
    address: liveKycData?.addressLine1 || liveKycData?.address || profileKycData?.address,
    pincode: liveKycData?.pincode || profileKycData?.pincode,
    bankName: liveKycData?.bankName || profileKycData?.bankName,
    accountHolderName: liveKycData?.accountHolderName || profileKycData?.accountHolderName || deal.customerName,
    accountNumber: liveKycData?.accountNumber || profileKycData?.accountNumber,
    ifscCode: liveKycData?.ifscCode || profileKycData?.ifscCode,
    accountType: liveKycData?.accountType || profileKycData?.accountType,
    branchName: liveKycData?.branchName || profileKycData?.branchName,
    hasNoDemat: liveKycData?.hasNoDemat !== undefined ? liveKycData.hasNoDemat : profileKycData?.hasNoDemat,
    dematDepository: liveKycData?.dematDepository || profileKycData?.dematDepository,
    dpId: liveKycData?.dpId || liveKycData?.dematDpId || profileKycData?.dpId,
    dematClientId: liveKycData?.dematClientId || profileKycData?.dematClientId,
    dematAccountNumber: liveKycData?.dematAccountNumber || profileKycData?.dematAccountNumber,
    photoUrl: liveKycData?.photoUrl || profileKycData?.photoUrl,
    submittedAt: liveKycData?.submittedAt || profileKycData?.submittedAt,
    panDoc: profileKycData?.panDoc || (liveKycData?.panDocumentUrl ? { name: 'PAN Card Proof', url: liveKycData.panDocumentUrl } : null),
    aadhaarDoc: profileKycData?.aadhaarDoc || (liveKycData?.aadhaarDocumentUrl ? { name: 'Aadhaar Card Proof', url: liveKycData.aadhaarDocumentUrl } : null),
    bankProofDoc: profileKycData?.bankProofDoc || (liveKycData?.bankChequeUrl ? { name: 'Bank Cheque / Proof', url: liveKycData.bankChequeUrl } : null),
    dematDoc: profileKycData?.dematDoc || (liveKycData?.dematDocumentUrl ? { name: 'Demat Proof Statement', url: liveKycData.dematDocumentUrl } : null),
    nominees: liveKycData?.nomineesJson || profileKycData?.nominees,
    isAssisted: (deal as any)?.isAssisted || (deal as any)?.customerKycStatus?.includes('Assisted') || liveKycData?.isAssisted || profileKycData?.isAssisted,
    customerKycStatus: (deal as any)?.customerKycStatus || liveKycData?.status || profileKycData?.status,
  };

  const initSections = (): Record<KycSectionKey, SectionState> => {
    const draft = loadDraft(deal.id);
    const makeOne = (k: KycSectionKey): SectionState => {
      const saved = draft?.[k];
      return {
        status: (saved?.status as SectionStatus) || 'unchecked',
        reason: saved?.reason || '',
        expanded: false,
        viewedOnce: !!(saved?.status && saved.status !== 'unchecked'),
        reviewedBy: saved?.reviewedBy,
        reviewedAt: saved?.reviewedAt,
      };
    };
    return {
      pan: makeOne('pan'),
      aadhaar: makeOne('aadhaar'),
      bank: makeOne('bank'),
      demat: makeOne('demat'),
      nominee: makeOne('nominee'),
      liveness: makeOne('liveness'),
    };
  };

  const [sections, setSections] = useState<Record<KycSectionKey, SectionState>>(initSections);
  const [saving, setSaving] = useState(false);
  const [confirmVerify, setConfirmVerify] = useState(false);
  const [draftSaving, setDraftSaving] = useState(false);
  const [savingSection, setSavingSection] = useState<KycSectionKey | null>(null);
  const [editingSections, setEditingSections] = useState<Record<KycSectionKey, boolean>>({
    pan: false,
    aadhaar: false,
    bank: false,
    demat: false,
    nominee: false,
    liveness: false,
  });
  const [editValues, setEditValues] = useState<Record<string, any>>({});

  useEffect(() => {
    if (isOpen) {
      setSections(initSections());
      setConfirmVerify(false);
      setEditingSections({
        pan: false,
        aadhaar: false,
        bank: false,
        demat: false,
        nominee: false,
        liveness: false,
      });
    }
  }, [isOpen, deal.id]);

  // Marks saved on the server (so a flagged section is still highlighted on another browser / after a reject).
  // A draft kept in this browser takes precedence; otherwise the server marks are shown.
  useEffect(() => {
    if (!isOpen || !liveKycData?.sectionVerifications) return;
    let saved: Record<string, any> | null = null;
    try {
      saved = typeof liveKycData.sectionVerifications === 'string'
        ? JSON.parse(liveKycData.sectionVerifications)
        : liveKycData.sectionVerifications;
    } catch {
      saved = null;
    }
    if (!saved) return;
    setSections(prev => {
      const next = { ...prev };
      let changed = false;
      for (const k of SECTION_KEYS) {
        const m = saved![k];
        const st = String(m?.status ?? m?.Status ?? '').toLowerCase();
        if (prev[k].status !== 'unchecked' || (st !== 'verified' && st !== 'wrong')) continue;
        next[k] = {
          ...prev[k],
          status: st as SectionStatus,
          reason: String(m?.reason ?? m?.Reason ?? ''),
          expanded: st === 'wrong',
          viewedOnce: true,
          reviewedBy: m?.reviewedBy,
          reviewedAt: m?.reviewedAt,
        };
        changed = true;
      }
      return changed ? next : prev;
    });
  }, [isOpen, liveKycData]);

  useEffect(() => {
    if (isOpen) {
      setEditValues({
        panNumber: mergedData.panNumber || '',
        nameAsPerPan: mergedData.nameAsPerPan || '',
        fatherName: mergedData.fatherName || '',
        aadhaarNumber: mergedData.aadhaarNumber || '',
        dob: mergedData.dob || '',
        address: mergedData.address || '',
        city: mergedData.city || '',
        pincode: mergedData.pincode || '',
        bankName: mergedData.bankName || '',
        accountHolderName: mergedData.accountHolderName || '',
        accountNumber: mergedData.accountNumber || '',
        ifscCode: mergedData.ifscCode || '',
        accountType: mergedData.accountType || 'Savings Account',
        branchName: mergedData.branchName || '',
        hasNoDemat: Boolean(mergedData.hasNoDemat),
        dematDepository: mergedData.dematDepository || 'CDSL',
        dpId: mergedData.dpId || '',
        dematClientId: mergedData.dematClientId || '',
        dematAccountNumber: mergedData.dematAccountNumber || '',
        nominees: Array.isArray(mergedData.nominees) ? mergedData.nominees : [],
      });
    }
  }, [isOpen, deal.id, liveKycData]);

  const updateSection = (key: KycSectionKey, patch: Partial<SectionState>) =>
    setSections(prev => ({ ...prev, [key]: { ...prev[key], ...patch } }));

  const handleExpand = (key: KycSectionKey) => {
    updateSection(key, { expanded: !sections[key].expanded, viewedOnce: true });
  };

  const handleMark = (key: KycSectionKey, mark: 'verified' | 'wrong') => {
    const newStatus: SectionStatus = sections[key].status === mark ? 'unchecked' : mark;
    updateSection(key, {
      viewedOnce: true,
      expanded: newStatus === 'wrong' ? true : sections[key].expanded,
      status: newStatus,
      reason: newStatus !== 'wrong' ? '' : sections[key].reason,
      reviewedBy: user?.email || 'IRM Officer',
      reviewedAt: new Date().toISOString(),
    });
    // If marked wrong, automatically open edit mode for this section
    if (newStatus === 'wrong' && key !== 'liveness') {
      setEditingSections(prev => ({ ...prev, [key]: true }));
    }
  };

  const handleQuickVerifyAll = () => {
    const now = new Date().toISOString();
    const updated = { ...sections };
    SECTION_KEYS.forEach(k => {
      updated[k] = {
        ...updated[k],
        status: 'verified',
        reason: '',
        viewedOnce: true,
        reviewedBy: user?.email || 'IRM Officer',
        reviewedAt: now,
      };
    });
    setSections(updated);
    onShowToast('Marked all 6 sections as Verified.');
  };

  const handleViewDoc = (doc: { name: string; url?: string }) => {
    if (!doc?.url) {
      onShowToast(`No preview file available for ${doc.name}.`);
      return;
    }
    const res = openDocumentPreview(doc.url, doc.name, {
        backgroundColor: '#090d16',
        maxWidth: '92%',
        maxHeight: '92vh',
        borderRadius: '10px',
        boxShadow: '0 12px 36px rgba(0,0,0,0.6)',
      });
      if (res === 'invalid-url') {
        onShowToast('Invalid or unsafe document URL.');
      } else if (res === 'blocked') {
        onShowToast('Popup blocked by browser. Please allow popups to preview documents.');
      }
  };

  // Section status counters
  const verifiedCount = SECTION_KEYS.filter(k => sections[k].status === 'verified').length;
  const wrongCount = SECTION_KEYS.filter(k => sections[k].status === 'wrong').length;
  const allMarked = SECTION_KEYS.every(k => sections[k].status !== 'unchecked');
  const allVerified = SECTION_KEYS.every(k => sections[k].status === 'verified');
  const anyWrong = SECTION_KEYS.some(k => sections[k].status === 'wrong');
  const wrongReasonMissing = SECTION_KEYS.some(
    k => sections[k].status === 'wrong' && !sections[k].reason.trim(),
  );
  const canSave = allMarked && (!anyWrong || !wrongReasonMissing);

  // The KYC record that was actually loaded comes first. The deal id is NOT a KYC id, so it is never used as one.
  const resolvedKycId = liveKycData?.id || (deal as any).kycId || (deal as any).kycRecordId;

  const patchDraft = useCallback(async () => {
    persistDraftLocally(deal.id, sections);

    if (typeof resolvedKycId !== 'number' && !/^\d+$/.test(String(resolvedKycId))) return;

    try {
      const res = await apiClient.fetchRaw(`/irm/kyc/${resolvedKycId}/verification`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pan: { status: sections.pan.status, reason: sections.pan.reason || null },
          aadhaar: { status: sections.aadhaar.status, reason: sections.aadhaar.reason || null },
          bank: { status: sections.bank.status, reason: sections.bank.reason || null },
          demat: { status: sections.demat.status, reason: sections.demat.reason || null },
          nominee: { status: sections.nominee.status, reason: sections.nominee.reason || null },
          liveness: { status: sections.liveness.status, reason: sections.liveness.reason || null },
        }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => null);
        throw new Error(j?.message || `The server did not save the marks (HTTP ${res.status}).`);
      }
    } catch (err: any) {
      console.warn('[KycVerifyModal] draft patch failed:', err);
      throw err;
    }
  }, [sections, deal.id, resolvedKycId]);

  const handleSaveDraft = async () => {
    if (wrongReasonMissing) {
      onShowToast('Write what is wrong in each flagged section before saving the draft.');
      return;
    }
    setDraftSaving(true);
    try {
      await patchDraft();
      onShowToast('Draft saved — verification marks preserved.');
    } catch (e: any) {
      onShowToast('Error saving draft: ' + (e?.message || 'Unknown error'));
    } finally {
      setDraftSaving(false);
    }
  };

  const handleSaveVerification = async () => {
    if (!canSave) return;
    if (allVerified && !confirmVerify) {
      setConfirmVerify(true);
      return;
    }
    setSaving(true);
    try {
      await patchDraft();
      if (anyWrong) {
        const wrongKeys = SECTION_KEYS.filter(k => sections[k].status === 'wrong');
        const comment = wrongKeys
          .map(k => SECTION_LABELS[k] + ': ' + sections[k].reason)
          .join(' | ');
        await onSaveVerification('Wrong', comment, wrongKeys.map(k => SECTION_LABELS[k]));
      } else {
        await onSaveVerification('Verified', undefined, undefined, {
          identity: true,
          bank: true,
          documents: true,
          nominee: true,
          demat: true,
        });
      }
      localStorage.removeItem('nexus_kyc_verify_draft_' + deal.id);
      onClose();
    } catch (e: any) {
      onShowToast('Error: ' + (e?.message || 'Unknown error'));
    } finally {
      setSaving(false);
      setConfirmVerify(false);
    }
  };

  const handleSaveSectionDetails = async (key: KycSectionKey) => {
    setSavingSection(key);
    try {
      const payload: Record<string, any> = {
        correctedSection: key,
      };
      if (key === 'pan') {
        payload.panNumber = editValues.panNumber;
        payload.nameAsPerPan = editValues.nameAsPerPan;
        payload.fatherName = editValues.fatherName;
      } else if (key === 'aadhaar') {
        payload.aadhaarNumber = editValues.aadhaarNumber;
        payload.dateOfBirth = editValues.dob;
        payload.addressLine1 = editValues.address;
        payload.city = editValues.city;
        payload.pincode = editValues.pincode;
        payload.nameAsPerPan = editValues.nameAsPerPan;
      } else if (key === 'bank') {
        payload.bankName = editValues.bankName;
        payload.accountNumber = editValues.accountNumber;
        payload.ifscCode = editValues.ifscCode;
        payload.accountType = editValues.accountType;
        payload.accountHolderName = editValues.accountHolderName;
        payload.branchName = editValues.branchName;
      } else if (key === 'demat') {
        payload.hasNoDemat = editValues.hasNoDemat;
        payload.dpId = editValues.dpId;
        payload.dematClientId = editValues.dematClientId;
        payload.dematAccountNumber = editValues.dematAccountNumber;
        payload.dematDepository = editValues.dematDepository;
      } else if (key === 'nominee') {
        payload.nomineesJson = JSON.stringify(editValues.nominees || []);
      }

      // Validate what the server validates, so a bad value is reported instead of silently dropped.
      if (key === 'pan' && payload.panNumber) {
        payload.panNumber = String(payload.panNumber).trim().toUpperCase();
        if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(payload.panNumber)) {
          throw new Error('Invalid PAN format. Use 5 letters, 4 digits, 1 letter (e.g. ABCDE1234F).');
        }
      }

      if (!resolvedKycId) {
        throw new Error('No KYC record was found for this investor, so nothing could be saved. Submit the KYC (assisted or by link) first.');
      }
      if (resolvedKycId && (/^\d+$/.test(String(resolvedKycId)) || typeof resolvedKycId === 'number')) {
        const res = await apiClient.fetchRaw(`/irm/kyc/${resolvedKycId}/details`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const json = await res.json().catch(() => null);
        // A refused or failed save must NOT look like a success.
        if (!res.ok || !json?.success) {
          throw new Error(json?.message || json?.errors?.[0] || `The server did not save the changes (HTTP ${res.status}).`);
        }
        if (json.data) {
          setLiveKycData((prev: any) => ({ ...prev, ...json.data }));
        }
      }

      // Also update local storage safely (stripping sensitive PII) so non-sensitive edits persist in offline/demo modes
      const kycStorageKey = `nexus_kyc_data_${deal.id}`;
      try {
        const raw = localStorage.getItem(kycStorageKey);
        const parsed = raw ? JSON.parse(raw) : {};
        saveKycLocal(deal.id, { ...parsed, ...payload });
      } catch {}

      window.dispatchEvent(new CustomEvent('nexus_storage_updated'));
      onShowToast(`${SECTION_LABELS[key]} details updated and saved successfully!`);
      setEditingSections(prev => ({ ...prev, [key]: false }));
    } catch (err: any) {
      onShowToast(`Failed to update ${SECTION_LABELS[key]}: ${err.message || 'Unknown error'}`);
    } finally {
      setSavingSection(null);
    }
  };

  const renderSectionEditForm = (key: KycSectionKey) => {
    return (
      <div className="kvm-edit-card">
        <div className="kvm-edit-title">
          <Edit3 size={13} /> Edit &amp; Correct {SECTION_LABELS[key]}
        </div>

        {key === 'pan' && (
          <div className="kvm-edit-grid">
            <div className="kvm-edit-group">
              <label className="kvm-edit-label">PAN Number *</label>
              <input
                type="text"
                className="kvm-edit-input"
                maxLength={10}
                placeholder="ABCDE1234F"
                value={editValues.panNumber || ''}
                onChange={e => setEditValues(p => ({ ...p, panNumber: e.target.value.toUpperCase() }))}
              />
            </div>
            <div className="kvm-edit-group">
              <label className="kvm-edit-label">Name as per PAN *</label>
              <input
                type="text"
                className="kvm-edit-input"
                placeholder="Full Name on PAN"
                value={editValues.nameAsPerPan || ''}
                onChange={e => setEditValues(p => ({ ...p, nameAsPerPan: e.target.value }))}
              />
            </div>
            <div className="kvm-edit-group">
              <label className="kvm-edit-label">Father's Name</label>
              <input
                type="text"
                className="kvm-edit-input"
                placeholder="Father's Name"
                value={editValues.fatherName || ''}
                onChange={e => setEditValues(p => ({ ...p, fatherName: e.target.value }))}
              />
            </div>
          </div>
        )}

        {key === 'aadhaar' && (
          <div className="kvm-edit-grid">
            <div className="kvm-edit-group">
              <label className="kvm-edit-label">Aadhaar Number *</label>
              <input
                type="text"
                className="kvm-edit-input"
                maxLength={14}
                placeholder="12 digit Aadhaar"
                value={editValues.aadhaarNumber || ''}
                onChange={e => setEditValues(p => ({ ...p, aadhaarNumber: e.target.value }))}
              />
            </div>
            <div className="kvm-edit-group">
              <label className="kvm-edit-label">Date of Birth</label>
              <input
                type="date"
                className="kvm-edit-input"
                value={editValues.dob || ''}
                onChange={e => setEditValues(p => ({ ...p, dob: e.target.value }))}
              />
            </div>
            <div className="kvm-edit-group" style={{ gridColumn: 'span 2' }}>
              <label className="kvm-edit-label">Permanent Address</label>
              <input
                type="text"
                className="kvm-edit-input"
                placeholder="House / Street / Area"
                value={editValues.address || ''}
                onChange={e => setEditValues(p => ({ ...p, address: e.target.value }))}
              />
            </div>
            <div className="kvm-edit-group">
              <label className="kvm-edit-label">City</label>
              <input
                type="text"
                className="kvm-edit-input"
                placeholder="City"
                value={editValues.city || ''}
                onChange={e => setEditValues(p => ({ ...p, city: e.target.value }))}
              />
            </div>
            <div className="kvm-edit-group">
              <label className="kvm-edit-label">Pincode</label>
              <input
                type="text"
                className="kvm-edit-input"
                maxLength={6}
                placeholder="Pincode"
                value={editValues.pincode || ''}
                onChange={e => setEditValues(p => ({ ...p, pincode: e.target.value }))}
              />
            </div>
          </div>
        )}

        {key === 'bank' && (
          <div className="kvm-edit-grid">
            <div className="kvm-edit-group">
              <label className="kvm-edit-label">Account Holder Name *</label>
              <input
                type="text"
                className="kvm-edit-input"
                placeholder="Account Holder Name"
                value={editValues.accountHolderName || ''}
                onChange={e => setEditValues(p => ({ ...p, accountHolderName: e.target.value }))}
              />
            </div>
            <div className="kvm-edit-group">
              <label className="kvm-edit-label">Bank Name *</label>
              <input
                type="text"
                className="kvm-edit-input"
                placeholder="Bank Name (e.g. HDFC Bank)"
                value={editValues.bankName || ''}
                onChange={e => setEditValues(p => ({ ...p, bankName: e.target.value }))}
              />
            </div>
            <div className="kvm-edit-group">
              <label className="kvm-edit-label">Account Number *</label>
              <input
                type="text"
                className="kvm-edit-input"
                placeholder="Bank Account Number"
                value={editValues.accountNumber || ''}
                onChange={e => setEditValues(p => ({ ...p, accountNumber: e.target.value }))}
              />
            </div>
            <div className="kvm-edit-group">
              <label className="kvm-edit-label">IFSC Code *</label>
              <input
                type="text"
                className="kvm-edit-input"
                maxLength={11}
                placeholder="e.g. HDFC0001234"
                value={editValues.ifscCode || ''}
                onChange={e => setEditValues(p => ({ ...p, ifscCode: e.target.value.toUpperCase() }))}
              />
            </div>
            <div className="kvm-edit-group">
              <label className="kvm-edit-label">Account Type</label>
              <select
                className="kvm-edit-input"
                value={editValues.accountType || 'Savings Account'}
                onChange={e => setEditValues(p => ({ ...p, accountType: e.target.value }))}
              >
                <option value="Savings Account">Savings Account</option>
                <option value="Current Account">Current Account</option>
                <option value="NRE / NRO">NRE / NRO Account</option>
              </select>
            </div>
            <div className="kvm-edit-group">
              <label className="kvm-edit-label">Branch Name</label>
              <input
                type="text"
                className="kvm-edit-input"
                placeholder="Branch / Location"
                value={editValues.branchName || ''}
                onChange={e => setEditValues(p => ({ ...p, branchName: e.target.value }))}
              />
            </div>
          </div>
        )}

        {key === 'demat' && (
          <div>
            <div style={{ marginBottom: 10 }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer', fontWeight: 600 }}>
                <input
                  type="checkbox"
                  checked={Boolean(editValues.hasNoDemat)}
                  onChange={e => setEditValues(p => ({ ...p, hasNoDemat: e.target.checked }))}
                />
                <span>Waive Demat (Investor has no Demat Account — Mutual Funds / Direct Only)</span>
              </label>
            </div>
            {!editValues.hasNoDemat && (
              <div className="kvm-edit-grid">
                <div className="kvm-edit-group">
                  <label className="kvm-edit-label">Depository</label>
                  <select
                    className="kvm-edit-input"
                    value={editValues.dematDepository || 'CDSL'}
                    onChange={e => setEditValues(p => ({ ...p, dematDepository: e.target.value }))}
                  >
                    <option value="CDSL">CDSL</option>
                    <option value="NSDL">NSDL</option>
                  </select>
                </div>
                <div className="kvm-edit-group">
                  <label className="kvm-edit-label">DP ID</label>
                  <input
                    type="text"
                    className="kvm-edit-input"
                    placeholder="DP ID (e.g. 12081600)"
                    value={editValues.dpId || ''}
                    onChange={e => setEditValues(p => ({ ...p, dpId: e.target.value }))}
                  />
                </div>
                <div className="kvm-edit-group">
                  <label className="kvm-edit-label">Client ID / Demat A/C No.</label>
                  <input
                    type="text"
                    className="kvm-edit-input"
                    placeholder="Client ID (8 digits)"
                    value={editValues.dematClientId || editValues.dematAccountNumber || ''}
                    onChange={e => setEditValues(p => ({ ...p, dematClientId: e.target.value, dematAccountNumber: e.target.value }))}
                  />
                </div>
              </div>
            )}
          </div>
        )}

        {key === 'nominee' && (
          <div>
            {(editValues.nominees || []).map((nom: any, nIdx: number) => (
              <div key={nIdx} className="kvm-edit-grid" style={{ marginBottom: 8, paddingBottom: 8, borderBottom: '1px solid #f1f5f9' }}>
                <div className="kvm-edit-group">
                  <label className="kvm-edit-label">Nominee #{nIdx + 1} Name</label>
                  <input
                    type="text"
                    className="kvm-edit-input"
                    value={nom.name || ''}
                    onChange={e => {
                      const updated = [...(editValues.nominees || [])];
                      updated[nIdx] = { ...updated[nIdx], name: e.target.value };
                      setEditValues(p => ({ ...p, nominees: updated }));
                    }}
                  />
                </div>
                <div className="kvm-edit-group">
                  <label className="kvm-edit-label">Relationship</label>
                  <input
                    type="text"
                    className="kvm-edit-input"
                    value={nom.relationship || ''}
                    onChange={e => {
                      const updated = [...(editValues.nominees || [])];
                      updated[nIdx] = { ...updated[nIdx], relationship: e.target.value };
                      setEditValues(p => ({ ...p, nominees: updated }));
                    }}
                  />
                </div>
                <div className="kvm-edit-group">
                  <label className="kvm-edit-label">Date of Birth</label>
                  <input
                    type="date"
                    className="kvm-edit-input"
                    value={nom.dob || ''}
                    onChange={e => {
                      const updated = [...(editValues.nominees || [])];
                      updated[nIdx] = { ...updated[nIdx], dob: e.target.value };
                      setEditValues(p => ({ ...p, nominees: updated }));
                    }}
                  />
                </div>
                <div className="kvm-edit-group">
                  <label className="kvm-edit-label">Share %</label>
                  <input
                    type="number"
                    className="kvm-edit-input"
                    value={nom.allocationPercentage ?? 100}
                    onChange={e => {
                      const updated = [...(editValues.nominees || [])];
                      updated[nIdx] = { ...updated[nIdx], allocationPercentage: Number(e.target.value) };
                      setEditValues(p => ({ ...p, nominees: updated }));
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="kvm-edit-actions">
          <button
            type="button"
            className="btn-cancel"
            onClick={() => setEditingSections(prev => ({ ...prev, [key]: false }))}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn-save"
            disabled={savingSection === key}
            onClick={() => handleSaveSectionDetails(key)}
          >
            <Save size={13} />
            <span>{savingSection === key ? 'Saving...' : 'Save Correction'}</span>
          </button>
        </div>
      </div>
    );
  };

  const renderSection = (key: KycSectionKey) => {
    const s = sections[key];
    const tickActive = s.status === 'verified';
    const crossActive = s.status === 'wrong';

    return (
      <div
        key={key}
        className={
          'kvm-row' +
          (crossActive ? ' kvm-row--wrong' : tickActive ? ' kvm-row--verified' : '')
        }
      >
        {/* Col 1: info */}
        <div className="kvm-col-info">
          <div className="kvm-section-header">
            <SectionIcon k={key} />
            <span className="kvm-section-label">{SECTION_LABELS[key]}</span>
            {tickActive && <span className="kvm-status-chip kvm-status-chip--ok">Correct</span>}
            {crossActive && <span className="kvm-status-chip kvm-status-chip--wrong">Wrong</span>}
            {canVerify && key !== 'liveness' && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  fontSize: 11,
                  padding: '2px 8px',
                  borderRadius: 6,
                  marginLeft: 'auto',
                  marginRight: 6,
                  color: editingSections[key] ? '#dc2626' : 'var(--text-secondary)',
                  border: editingSections[key] ? '1px solid rgba(239, 68, 68, 0.4)' : undefined,
                  backgroundColor: editingSections[key] ? 'rgba(239, 68, 68, 0.08)' : undefined,
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  updateSection(key, { expanded: true });
                  setEditingSections(prev => ({ ...prev, [key]: !prev[key] }));
                }}
                title={editingSections[key] ? 'Close editor' : 'Edit details for this section'}
              >
                <Edit3 size={11} />
                <span>{editingSections[key] ? 'Cancel Edit' : 'Edit Details'}</span>
              </button>
            )}
          </div>

          {!s.expanded && crossActive && (
            <div
              role="alert"
              style={{
                margin: '6px 0 2px',
                padding: '6px 10px',
                borderRadius: 6,
                border: '1px solid rgba(220,38,38,0.45)',
                background: 'rgba(220,38,38,0.08)',
                color: '#dc2626',
                fontSize: 12,
                fontWeight: 600,
                display: 'flex',
                gap: 6,
                alignItems: 'flex-start',
              }}
            >
              <AlertCircle size={13} style={{ marginTop: 2, flexShrink: 0 }} />
              <span>Needs correction: {s.reason.trim() || 'reason not written yet'}</span>
            </div>
          )}

          {!s.expanded && (
            <div className="kvm-preview">
              {key === 'pan' && (mergedData.panNumber || '—')}
              {key === 'aadhaar' && (maskAadhaar(mergedData.aadhaarNumber) || '—')}
              {key === 'bank' &&
                ((mergedData.bankName || '—') +
                  ' · ' +
                  (maskAccount(mergedData.accountNumber) || '—'))}
              {key === 'demat' &&
                (!mergedData.dematAccountNumber && !mergedData.dpId && !mergedData.dematClientId ? 'Not provided (skipped)' : (mergedData.dpId || 'CDSL/NSDL') + ' · ' + (mergedData.dematClientId || '—'))}
              {key === 'nominee' &&
                (Array.isArray(mergedData.nominees) && mergedData.nominees.length > 0
                  ? `${mergedData.nominees[0]?.name || 'Nominee declared'} (${mergedData.nominees.length} nominee)`
                  : 'Not provided (skipped)')}
              {key === 'liveness' &&
                (mergedData.photoUrl
                  ? 'Biometric Selfie Uploaded'
                  : mergedData.isAssisted
                  ? 'In-Person Assisted Verification (Identity Confirmed)'
                  : 'Selfie Pending')}
            </div>
          )}

          {s.expanded && (
            <>
              {key === 'pan' && <PanDetails data={mergedData} onViewDoc={handleViewDoc} onShowToast={onShowToast} />}
              {key === 'aadhaar' && <AadhaarDetails data={mergedData} onViewDoc={handleViewDoc} />}
              {key === 'bank' && <BankDetails data={mergedData} onViewDoc={handleViewDoc} />}
              {key === 'demat' && <DematDetails data={mergedData} onViewDoc={handleViewDoc} />}
              {key === 'nominee' && <NomineeDetails data={mergedData} />}
              {key === 'liveness' && <LivenessDetails data={mergedData} onViewDoc={handleViewDoc} kycId={resolvedKycId} />}

              {/* Editable form when editing is toggled or marked wrong */}
              {editingSections[key] && key !== 'liveness' && renderSectionEditForm(key)}
            </>
          )}

          {crossActive && canVerify && (
            <div className="kvm-reason-row">
              <label htmlFor={`kvm-reason-${deal.id}-${key}`} className="kvm-reason-label">
                Correction Instructions / What is Wrong *
              </label>
              <textarea
                id={`kvm-reason-${deal.id}-${key}`}
                name={`reason_${key}`}
                className={'kvm-reason-input' + (!s.reason.trim() ? ' kvm-reason-input--error' : '')}
                placeholder="Specify what is incorrect (e.g. document blurry, name mismatch with Aadhaar)..."
                value={s.reason}
                onChange={e => updateSection(key, { reason: e.target.value })}
                rows={2}
              />
              {!s.reason.trim() && (
                <span className="kvm-reason-error">
                  <AlertCircle size={11} /> Required: specify what needs correction before saving
                </span>
              )}
            </div>
          )}

          {s.reviewedBy && s.status !== 'unchecked' && (
            <div className="kvm-attribution">
              <Clock size={11} />
              <span>
                {s.reviewedBy} ·{' '}
                {s.reviewedAt
                  ? new Date(s.reviewedAt).toLocaleString('en-IN', {
                      day: 'numeric',
                      month: 'short',
                      hour: '2-digit',
                      minute: '2-digit',
                    })
                  : ''}
              </span>
            </div>
          )}
        </div>

        {/* Col 2: Inspect / expand */}
        <div className="kvm-col-verify">
          <button
            type="button"
            className={'kvm-expand-btn' + (s.expanded ? ' kvm-expand-btn--active' : '')}
            onClick={() => handleExpand(key)}
            aria-expanded={s.expanded}
            aria-label={(s.expanded ? 'Collapse ' : 'Expand ') + SECTION_LABELS[key] + ' details'}
            title={s.expanded ? 'Collapse details' : 'Inspect documents and data'}
          >
            {s.expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            <span>{s.expanded ? 'Collapse' : 'Inspect'}</span>
          </button>
        </div>

        {/* Col 3: ✗ Wrong */}
        <div className="kvm-col-mark">
          <button
            type="button"
            className={'kvm-mark-btn kvm-mark-wrong' + (crossActive ? ' kvm-mark-active-wrong' : '')}
            disabled={!canVerify}
            onClick={() => handleMark(key, 'wrong')}
            aria-label={'Mark ' + SECTION_LABELS[key] + ' wrong'}
            aria-pressed={crossActive}
            title={
              !canVerify
                ? 'You lack permission to verify'
                : 'Mark as Wrong (Request Correction)'
            }
          >
            <X size={20} />
          </button>
        </div>

        {/* Col 4: ✓ Correct */}
        <div className="kvm-col-mark">
          <button
            type="button"
            className={'kvm-mark-btn kvm-mark-ok' + (tickActive ? ' kvm-mark-active-ok' : '')}
            disabled={!canVerify}
            onClick={() => handleMark(key, 'verified')}
            aria-label={'Mark ' + SECTION_LABELS[key] + ' correct'}
            aria-pressed={tickActive}
            title={
              !canVerify
                ? 'You lack permission to verify'
                : 'Mark as Correct'
            }
          >
            <Check size={20} />
          </button>
        </div>
      </div>
    );
  };

  const footer = (
    <div className="kvm-footer">
      <div className="kvm-footer-left">
        <span>{verifiedCount} Verified • {wrongCount} Flagged • {6 - (verifiedCount + wrongCount)} Remaining</span>
      </div>

      <button type="button" className="btn btn-secondary btn-sm" onClick={onClose} disabled={saving}>
        Close
      </button>

      {canVerify && (
        <>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={handleSaveDraft}
            disabled={saving || draftSaving}
          >
            {draftSaving ? 'Saving…' : 'Save Draft'}
          </button>

          {anyWrong && (
            <button
              type="button"
              className="btn btn-sm kvm-btn-reject"
              onClick={handleSaveVerification}
              disabled={!canSave || saving}
              title={wrongReasonMissing ? 'Enter reasons for flagged sections' : 'Flag for correction and reject'}
            >
              {saving ? 'Updating…' : 'Flag for Correction & Reject'}
            </button>
          )}

          <button
            type="button"
            className={
              'btn btn-sm kvm-save-btn' +
              (confirmVerify ? ' kvm-save-btn--confirm' : ' btn-primary')
            }
            onClick={handleSaveVerification}
            disabled={!canSave || saving}
            title={
              !canSave
                ? wrongReasonMissing
                  ? 'Enter reasons for flagged sections'
                  : 'Inspect and mark all 6 sections before approving'
                : ''
            }
          >
            {saving
              ? 'Saving…'
              : confirmVerify
                ? '✓ Confirm — Approve & Mark Verified'
                : anyWrong
                  ? 'Save Verification'
                  : 'Approve & Mark Verified'}
          </button>
        </>
      )}
    </div>
  );

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="KYC Verification & Document Review"
      subtitle={`${deal.customerName} • ${deal.email || 'No email'} • Ref: ${(deal as any).ghlId || deal.id}`}
      size="xl"
      footer={footer}
    >
      <div className="kvm-body">
        {!canVerify && (
          <div className="kvm-readonly-banner">
            <AlertCircle size={14} />
            Read-only access — only authorized IRM personnel can approve KYC submissions.
          </div>
        )}

        {/* Top Header Summary & Quick Actions Toolbar */}
        <div className="kvm-top-toolbar">
          <div className="kvm-progress-summary">
            <span>Verification Progress:</span>
            <span
              className={
                'kvm-badge-counter ' +
                (allVerified
                  ? 'kvm-badge-counter--all-ok'
                  : anyWrong
                    ? 'kvm-badge-counter--wrong'
                    : 'kvm-badge-counter--pending')
              }
            >
              {verifiedCount} of 6 Sections Verified
            </span>
          </div>

          {canVerify && (
            <div className="kvm-quick-actions">
              <button
                type="button"
                className="kvm-btn-quick-verify"
                onClick={handleQuickVerifyAll}
                title="Mark all 6 sections as correct at once"
              >
                <CheckCircle2 size={13} /> Verify All Sections
              </button>
            </div>
          )}
        </div>

        {/* Master Table Header */}
        <div className="kvm-table-header">
          <div className="kvm-col-info">Section &amp; Submitted Information</div>
          <div className="kvm-col-verify">Inspect</div>
          <div className="kvm-col-mark kvm-col-mark--header" aria-label="Mark wrong">✗</div>
          <div className="kvm-col-mark kvm-col-mark--header" aria-label="Mark correct">✓</div>
        </div>

        {/* Master Rows */}
        <div className="kvm-rows">{SECTION_KEYS.map(renderSection)}</div>

        {confirmVerify && (
          <div className="kvm-confirm-banner">
            <ShieldCheck size={16} />
            All 6 sections verified with attached proof documents. Clicking <strong>Confirm — Approve &amp; Mark Verified</strong> will officially approve this investor's KYC in the system.
          </div>
        )}

        {anyWrong && wrongReasonMissing && (
          <div className="kvm-warn-banner">
            <AlertCircle size={14} />
            Please enter a specific reason for each section marked as wrong so the customer can be notified accurately.
          </div>
        )}
      </div>
    </Modal>
  );
};
