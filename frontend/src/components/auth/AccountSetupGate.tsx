import React, { useEffect, useState } from 'react';
import { ShieldCheck, KeyRound, LogOut, Copy, Check } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { apiClient, ApiResponse } from '../../services/apiClient';
import { MfaSetupResponseDto } from '../../services/superAdminService';

interface AccountSetupGateProps {
  action: 'change_password' | 'enroll_mfa';
}

export const AccountSetupGate: React.FC<AccountSetupGateProps> = ({ action }) => {
  const { user, logout, revalidateSession } = useAuth();

  // Password change state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  // MFA enrollment state
  const [mfaSetup, setMfaSetup] = useState<MfaSetupResponseDto | null>(null);
  const [mfaCode, setMfaCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);

  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (action !== 'enroll_mfa') return;
    let active = true;
    setError(null);
    setIsLoading(true);
    apiClient
      .post<ApiResponse<MfaSetupResponseDto>>('/auth/mfa/setup', {})
      .then((res) => {
        if (!res?.data) throw new Error(res?.message || 'Failed to initiate MFA setup.');
        if (active) setMfaSetup(res.data);
      })
      .catch((err: any) => {
        if (active) setError(err?.message || 'Could not initialize two-factor authentication setup.');
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [action]);

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!currentPassword) {
      setError('Enter your current password.');
      return;
    }
    if (newPassword.length < 8) {
      setError('New password must be at least 8 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('New password and confirmation do not match.');
      return;
    }

    setIsLoading(true);
    try {
      await apiClient.post('/auth/change-password', {
        currentPassword,
        newPassword,
        confirmPassword,
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      await revalidateSession();
    } catch (err: any) {
      setError(err?.message || 'Failed to update password.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleMfaVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const cleaned = mfaCode.trim();
    if (cleaned.length < 6) {
      setError('Enter the 6-digit code from your authenticator app.');
      return;
    }

    setIsLoading(true);
    try {
      const res = await apiClient.post<ApiResponse<{ recoveryCodes?: string[] }>>('/auth/mfa/verify-setup', { code: cleaned });
      const codes = res?.data?.recoveryCodes || mfaSetup?.recoveryCodes || [];
      if (codes.length > 0) {
        setRecoveryCodes(codes);
      } else {
        await revalidateSession();
      }
    } catch (err: any) {
      setError(err?.message || 'Invalid verification code. Please check your authenticator app.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleContinueAfterRecovery = async () => {
    setIsLoading(true);
    try {
      await revalidateSession();
    } finally {
      setIsLoading(false);
    }
  };

  const handleCopySecret = async () => {
    const text = mfaSetup?.manualEntryKey || mfaSetup?.secret || '';
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedSecret(true);
      setTimeout(() => setCopiedSecret(false), 2000);
    } catch { }
  };

  const inputStyle: React.CSSProperties = {
    width: '100%',
    padding: '10px 12px',
    borderRadius: 8,
    background: '#0f172a',
    color: '#f8fafc',
    border: '1px solid rgba(148, 163, 184, 0.35)',
    fontSize: 14,
    boxSizing: 'border-box',
  };

  const labelStyle: React.CSSProperties = {
    display: 'block',
    fontSize: 13,
    fontWeight: 500,
    color: '#e2e8f0',
    marginBottom: 6,
  };

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
        background: '#0b1120',
        color: '#f8fafc',
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 480,
          padding: 32,
          borderRadius: 16,
          background: '#1e293b',
          color: '#f8fafc',
          border: '1px solid rgba(148, 163, 184, 0.2)',
          boxShadow: '0 20px 50px rgba(0,0,0,0.45)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
          {action === 'change_password' ? (
            <KeyRound size={28} color="#60a5fa" />
          ) : (
            <ShieldCheck size={28} color="#34d399" />
          )}
          <div>
            <h2 style={{ margin: 0, fontSize: 20, color: '#f8fafc', fontWeight: 700 }}>
              {action === 'change_password'
                ? 'Password Update Required'
                : 'Two-Factor Authentication Required'}
            </h2>
            <p style={{ margin: '4px 0 0', fontSize: 13, color: '#94a3b8' }}>
              Signed in as {user?.email}
            </p>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            style={{
              marginBottom: 16,
              padding: '10px 12px',
              borderRadius: 8,
              background: 'rgba(239, 68, 68, 0.14)',
              border: '1px solid rgba(239, 68, 68, 0.35)',
              color: '#fca5a5',
              fontSize: 13,
            }}
          >
            {error}
          </div>
        )}

        {action === 'change_password' ? (
          <form onSubmit={handlePasswordSubmit}>
            <p style={{ fontSize: 14, color: '#cbd5e1', marginBottom: 16 }}>
              Your account requires a new password before you can access the platform.
            </p>
            <div style={{ marginBottom: 12 }}>
              <label style={labelStyle}>Current Password</label>
              <input
                type="password"
                style={inputStyle}
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                autoComplete="current-password"
                required
              />
            </div>
            <div style={{ marginBottom: 12 }}>
              <label style={labelStyle}>New Password (min 8 chars)</label>
              <input
                type="password"
                style={inputStyle}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                autoComplete="new-password"
                required
              />
            </div>
            <div style={{ marginBottom: 20 }}>
              <label style={labelStyle}>Confirm New Password</label>
              <input
                type="password"
                style={inputStyle}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                autoComplete="new-password"
                required
              />
            </div>
            <button type="submit" className="btn btn-primary" style={{ width: '100%' }} disabled={isLoading}>
              {isLoading ? 'Updating Password...' : 'Update Password & Continue'}
            </button>
          </form>
        ) : recoveryCodes ? (
          <div>
            <p style={{ fontSize: 14, color: '#cbd5e1', marginBottom: 12 }}>
              Two-factor authentication is now enabled. Save these recovery codes in a safe place—they will not be shown again.
            </p>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 1fr',
                gap: 8,
                padding: 12,
                borderRadius: 8,
                background: '#0f172a',
                color: '#e2e8f0',
                fontFamily: 'monospace',
                fontSize: 13,
                marginBottom: 16,
              }}
            >
              {recoveryCodes.map((c) => (
                <div key={c}>{c}</div>
              ))}
            </div>
            <button
              type="button"
              className="btn btn-primary"
              style={{ width: '100%' }}
              onClick={handleContinueAfterRecovery}
              disabled={isLoading}
            >
              {isLoading ? 'Loading Workspace...' : 'I Saved My Codes — Continue'}
            </button>
          </div>
        ) : (
          <form onSubmit={handleMfaVerify}>
            <p style={{ fontSize: 14, color: '#cbd5e1', marginBottom: 14 }}>
              Scan the QR code below with Google Authenticator, Authy, or Microsoft Authenticator, then enter the 6-digit code.
            </p>
            {isLoading && !mfaSetup ? (
              <div style={{ padding: 24, textAlign: 'center', color: '#94a3b8' }}>Generating MFA setup...</div>
            ) : (
              mfaSetup && (
                <div style={{ marginBottom: 16 }}>
                  {mfaSetup.qrCodeUri && (
                    <div style={{ textAlign: 'center', marginBottom: 12 }}>
                      <img
                        src={
                          mfaSetup.qrCodeUri.startsWith('data:')
                            ? mfaSetup.qrCodeUri
                            : `https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${encodeURIComponent(mfaSetup.qrCodeUri)}`
                        }
                        alt="Authenticator QR Code"
                        width={180}
                        height={180}
                        style={{ background: '#fff', padding: 8, borderRadius: 8 }}
                      />
                    </div>
                  )}
                  {(mfaSetup.manualEntryKey || mfaSetup.secret) && (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: '8px 10px',
                        borderRadius: 6,
                        background: '#0f172a',
                        color: '#e2e8f0',
                        border: '1px solid rgba(148, 163, 184, 0.25)',
                        fontSize: 12,
                        fontFamily: 'monospace',
                      }}
                    >
                      <span style={{ wordBreak: 'break-all' }}>{mfaSetup.manualEntryKey || mfaSetup.secret}</span>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        style={{ padding: '4px 8px', fontSize: 12 }}
                        onClick={handleCopySecret}
                      >
                        {copiedSecret ? <Check size={14} /> : <Copy size={14} />}
                      </button>
                    </div>
                  )}
                </div>
              )
            )}
            <div style={{ marginBottom: 16 }}>
              <label style={labelStyle}>6-Digit Verification Code</label>
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                style={{ ...inputStyle, letterSpacing: 4, fontSize: 16, textAlign: 'center' }}
                placeholder="000000"
                value={mfaCode}
                onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, ''))}
                required
              />
            </div>
            <button type="submit" className="btn btn-primary" style={{ width: '100%' }} disabled={isLoading || !mfaSetup}>
              {isLoading ? 'Verifying...' : 'Verify & Enable 2FA'}
            </button>
          </form>
        )}

        <div style={{ marginTop: 16, paddingTop: 14, borderTop: '1px solid rgba(255,255,255,0.08)', textAlign: 'center' }}>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
            onClick={() => logout()}
          >
            <LogOut size={14} /> Sign out
          </button>
        </div>
      </div>
    </div>
  );
};
