import React, { useState, useEffect } from 'react';
import {
  Users,
  Shield,
  Search,
  Plus,
  KeyRound,
  Edit2,
  Trash2,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Copy,
  Check,
  Building2,
  Filter,
  UserPlus,
  RefreshCw,
  LogIn,
  ExternalLink,
} from 'lucide-react';
import { User, Tenant, Role } from '../../../types';
import { superAdminService } from '../../../services/superAdminService';
import { Modal } from '../../../components/common/Modal';
import { Drawer } from '../../../components/common/Drawer';
import { useUnsavedChanges } from '../../../context/NavigationGuardContext';
import { useAuth } from '../../../context/AuthContext';
import { getAuthToken } from '../../../utils/authHeaders';
import './PlatformUsersPage.css';

export const PlatformUsersPage: React.FC = () => {
  const { user, isSuperAdmin } = useAuth();
  const isSuperAdminRole = isSuperAdmin || user?.role?.code === 'super_admin';

  const [users, setUsers] = useState<User[]>([]);
  const [tenants, setTenants] = useState<Tenant[]>([]);
  const [roles, setRoles] = useState<Record<string, Role>>({});

  // Filter states
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCompanyFilter, setSelectedCompanyFilter] = useState('all');
  const [selectedRoleFilter, setSelectedRoleFilter] = useState('all');
  const [selectedStatusFilter, setSelectedStatusFilter] = useState('all');
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalUsersCount, setTotalUsersCount] = useState(0);

  // Provision User Modal state (Super Admin can create ONLY Company Admins)
  const [isProvisionModalOpen, setIsProvisionModalOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPhone, setNewPhone] = useState('+91 98450 ');
  const [newCompanyId, setNewCompanyId] = useState('');
  const [newRoleCode] = useState('company_admin');
  const [newDesignation, setNewDesignation] = useState('Company Administrator');
  const [newEmployeeCode, setNewEmployeeCode] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Edit User Drawer state
  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [isEditDrawerOpen, setIsEditDrawerOpen] = useState(false);
  const [editName, setEditName] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editCompanyId, setEditCompanyId] = useState('');
  const [editRoleCode, setEditRoleCode] = useState('');
  const [editDesignation, setEditDesignation] = useState('');
  const [isSubmittingEdit, setIsSubmittingEdit] = useState(false);
  const [isActionInProgress, setIsActionInProgress] = useState<string | null>(null);

  // Password Reset Modal state
  const [resettingUser, setResettingUser] = useState<User | null>(null);
  const [isResetModalOpen, setIsResetModalOpen] = useState(false);
  const [generatedTempPassword, setGeneratedTempPassword] = useState('');
  const [hasCopiedPassword, setHasCopiedPassword] = useState(false);
  const [isResettingPwd, setIsResettingPwd] = useState(false);

  const [isLoading, setIsLoading] = useState(false);

  // Success Feedback
  const [feedbackMsg, setFeedbackMsg] = useState('');

  // User Direct Impersonation State
  const [userToImpersonate, setUserToImpersonate] = useState<User | null>(null);
  const [isImpersonatingLoading, setIsImpersonatingLoading] = useState(false);
  const [impersonateError, setImpersonateError] = useState<string | null>(null);

  const openUserImpersonateModal = (u: User) => {
    setImpersonateError(null);
    setUserToImpersonate(u);
  };

  const handleConfirmUserImpersonate = async () => {
    if (!userToImpersonate || isImpersonatingLoading) return;
    setIsImpersonatingLoading(true);
    setImpersonateError(null);
    try {
      const currentAdminUser = localStorage.getItem('nexus_current_user');
      const currentAdminToken = getAuthToken();
      const res = await superAdminService.impersonateUser(userToImpersonate.id);

      const backup = {
        token: currentAdminToken,
        user: currentAdminUser ? JSON.parse(currentAdminUser) : null,
        tenantId: userToImpersonate.companyId || 'global',
        tenantName: userToImpersonate.companyName || 'Platform Global',
        impersonatedAt: new Date().toISOString()
      };
      localStorage.setItem('nexus_impersonation_backup', JSON.stringify(backup));

      if (res.token) {
        sessionStorage.setItem('nexus_auth_token', res.token);
        localStorage.setItem('nexus_auth_token', res.token);
      }
      if (res.user) {
        sessionStorage.setItem('nexus_current_user', JSON.stringify(res.user));
        localStorage.setItem('nexus_current_user', JSON.stringify(res.user));
      }
      if (res.tenant) {
        sessionStorage.setItem('nexus_current_tenant', JSON.stringify(res.tenant));
        localStorage.setItem('nexus_current_tenant', JSON.stringify(res.tenant));
      }

      window.dispatchEvent(new Event('nexus_impersonation_changed'));
      window.dispatchEvent(new Event('nexus_auth_updated'));
      window.location.href = res.targetRoute || '/dashboard';
    } catch (err: any) {
      setImpersonateError(err.message || 'Failed to establish user impersonation session.');
      setIsImpersonatingLoading(false);
    }
  };

  // Unsaved changes tracking
  const isProvisionDirty = isProvisionModalOpen && (newName.trim().length > 0 || newEmail.trim().length > 0);
  const isEditDirty = isEditDrawerOpen && editingUser !== null && (
    editName !== editingUser.name ||
    editEmail !== editingUser.email ||
    editPhone !== editingUser.phone ||
    editDesignation !== (editingUser.designation || '') ||
    editRoleCode !== editingUser.role.code ||
    (editCompanyId === 'global' ? Boolean(editingUser.companyId) : editCompanyId !== (editingUser.companyId || ''))
  );
  useUnsavedChanges(isProvisionDirty || isEditDirty, 'You have unsaved changes in user details. Are you sure you want to discard them?');

  const loadData = async (pageToLoad: number = currentPage) => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const [tList, rMap, pagedRes] = await Promise.all([
        superAdminService.fetchTenantsFromApi(),
        superAdminService.fetchRolesFromApi(),
        superAdminService.fetchUsersPagedFromApi({
          companyId: selectedCompanyFilter,
          roleCode: selectedRoleFilter,
          status: selectedStatusFilter,
          search: searchQuery,
          page: pageToLoad,
          pageSize: 25,
        }),
      ]);
      setTenants(tList || []);
      setRoles(rMap || {});
      setUsers(pagedRes.items || []);
      setTotalUsersCount(pagedRes.totalCount ?? 0);
      setTotalPages(pagedRes.totalPages ?? 1);
      setCurrentPage(pageToLoad);
    } catch (err: any) {
      console.error('Failed to load user directory from API:', err);
      setLoadError(err.message || 'Failed to load user directory from database.');
    } finally {
      setIsLoading(false);
    }
  };

  const applyFilters = async () => {
    await loadData(1);
  };

  useEffect(() => {
    loadData(1);
    const handleUpdate = () => {
      loadData(currentPage);
    };
    window.addEventListener('nexus_admin_updated', handleUpdate);
    return () => {
      window.removeEventListener('nexus_admin_updated', handleUpdate);
    };
  }, [selectedCompanyFilter, selectedRoleFilter, selectedStatusFilter]);

  const showFeedback = (msg: string) => {
    setFeedbackMsg(msg);
    setTimeout(() => setFeedbackMsg(''), 3000);
  };

  // Handle Provisioning (Super Admin can create ONLY Company Admins)
  const handleProvisionUser = async () => {
    if (!newName.trim() || !newEmail.trim()) {
      alert('Full Name and Work Email are required.');
      return;
    }

    const targetCompanyId = newCompanyId || tenants[0]?.id;
    if (!targetCompanyId) {
      alert('A valid Tenant Organization must be assigned for Company Admin creation.');
      return;
    }

    const companyAdminRole = roles.company_admin || {
      id: '2',
      name: 'Company Admin',
      code: 'company_admin',
      permissions: [],
      isSystemRole: true,
    };

    setIsSubmitting(true);
    try {
      const createdUser = await superAdminService.createUserApi({
        name: newName.trim(),
        email: newEmail.trim(),
        phone: newPhone.trim(),
        role: companyAdminRole,
        companyId: targetCompanyId,
        designation: newDesignation || 'Company Administrator',
        employeeCode: newEmployeeCode.trim() || undefined,
        status: 'Active',
      });

      setIsProvisionModalOpen(false);
      // Reset form
      setNewName('');
      setNewEmail('');
      setNewEmployeeCode('');

      if (createdUser && createdUser.temporaryPassword) {
        setResettingUser(createdUser);
        setGeneratedTempPassword(createdUser.temporaryPassword);
        setHasCopiedPassword(false);
        setIsResetModalOpen(true);
      }

      showFeedback(`Company Admin account "${newName.trim()}" provisioned successfully in database.`);
      await loadData();
    } catch (err: any) {
      alert(err.message || 'Failed to provision Company Admin.');
    } finally {
      setIsSubmitting(false);
    }
  };

  // Handle Editing
  const openEditDrawer = (u: User) => {
    setEditingUser(u);
    setEditName(u.name);
    setEditEmail(u.email);
    setEditPhone(u.phone);
    setEditCompanyId(u.companyId || 'global');
    setEditRoleCode(u.role.code);
    setEditDesignation(u.designation || '');
    setIsEditDrawerOpen(true);
  };

  const handleSaveEditUser = async () => {
    if (!editingUser || isSubmittingEdit) return;

    setIsSubmittingEdit(true);
    try {
      const isGlobal = editCompanyId === 'global';
      const targetRole = roles[editRoleCode] || editingUser.role;
      const tenantObj = isGlobal ? undefined : tenants.find(t => t.id === editCompanyId);

      await superAdminService.updateUserApi(editingUser.id, {
        name: editName.trim(),
        email: editEmail.trim(),
        phone: editPhone.trim(),
        role: targetRole,
        companyId: isGlobal ? undefined : editCompanyId,
        companyName: isGlobal ? 'Platform Console (Global)' : tenantObj?.name,
        companySlug: isGlobal ? undefined : tenantObj?.slug,
        designation: editDesignation.trim(),
      });

      setIsEditDrawerOpen(false);
      showFeedback(`User profile for "${editName}" updated in database.`);
      await applyFilters();
    } catch (err: any) {
      alert(err.message || 'Failed to update user profile in database.');
    } finally {
      setIsSubmittingEdit(false);
    }
  };

  // Handle Password Reset
  const openResetModal = async (u: User) => {
    if (isResettingPwd) return;
    setIsResettingPwd(true);
    try {
      setResettingUser(u);
      const result = await superAdminService.resetUserPasswordApi(u.id);
      setGeneratedTempPassword(result.tempPassword || 'GHLAura#2026!');
      setHasCopiedPassword(false);
      setIsResetModalOpen(true);
    } catch (err: any) {
      alert(err.message || 'Failed to reset password.');
    } finally {
      setIsResettingPwd(false);
    }
  };

  const copyToClipboard = () => {
    navigator.clipboard.writeText(generatedTempPassword);
    setHasCopiedPassword(true);
    setTimeout(() => setHasCopiedPassword(false), 2000);
  };

  // Handle Toggle Status
  const handleToggleStatus = async (u: User) => {
    if (isActionInProgress) return;
    setIsActionInProgress(`status-${u.id}`);
    try {
      const nextStatus = u.status === 'Active' ? 'Disabled' : 'Active';
      await superAdminService.toggleUserStatusApi(u.id, nextStatus);
      if (nextStatus === 'Disabled') {
        const suspensionEvent = { userId: String(u.id), email: u.email, timestamp: Date.now() };
        localStorage.setItem('nexus_account_suspended', JSON.stringify(suspensionEvent));
        try {
          if (typeof BroadcastChannel !== 'undefined') {
            const bc = new BroadcastChannel('nexus_auth_channel');
            bc.postMessage({ type: 'ACCOUNT_SUSPENDED', ...suspensionEvent });
            bc.close();
          }
        } catch { }
      }
      showFeedback(`User status for ${u.name} set to ${nextStatus}.`);
      await applyFilters();
    } catch (err: any) {
      alert(err.message || 'Failed to update user status.');
    } finally {
      setIsActionInProgress(null);
    }
  };

  // Handle Delete
  const handleDeleteUser = async (u: User) => {
    if (isActionInProgress) return;
    // Protection is decided by the backend (User.IsProtected); the API also rejects the delete.
    if (u.isProtected) {
      alert('Protected system accounts cannot be deleted.');
      return;
    }
    if (confirm(`Are you sure you want to permanently delete user "${u.name}" (${u.email})?`)) {
      setIsActionInProgress(`delete-${u.id}`);
      try {
        await superAdminService.deleteUserApi(u.id);
        showFeedback(`User account "${u.name}" removed from database.`);
        await applyFilters();
      } catch (err: any) {
        alert(err.message || 'Failed to delete user account.');
      } finally {
        setIsActionInProgress(null);
      }
    }
  };

  // Filter users by dropdown filters (Organization, Role, Status) and search query
  const filteredUsers = users.filter(u => {
    // 1. Organization filter
    if (selectedCompanyFilter !== 'all') {
      if (selectedCompanyFilter === 'global') {
        if (u.companyId && u.companyId !== 'global') {
          return false;
        }
      } else {
        if (!u.companyId || String(u.companyId) !== String(selectedCompanyFilter)) {
          return false;
        }
      }
    }

    // 2. Role filter
    if (selectedRoleFilter !== 'all') {
      const roleCode = typeof u.role === 'object' && u.role ? u.role.code : String(u.role || '');
      if (!roleCode || roleCode.toLowerCase() !== selectedRoleFilter.toLowerCase()) {
        return false;
      }
    }

    // 3. Status filter
    if (selectedStatusFilter !== 'all') {
      if (!u.status || u.status.toLowerCase() !== selectedStatusFilter.toLowerCase()) {
        return false;
      }
    }

    // 4. Search query (Name, Email, Phone, Organization)
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      const nameMatch = (u.name || '').toLowerCase().includes(q);
      const emailMatch = (u.email || '').toLowerCase().includes(q);
      const phoneMatch = (u.phone || '').toLowerCase().includes(q);
      const tenantObj = u.companyId ? tenants.find(t => String(t.id) === String(u.companyId)) : undefined;
      const orgName = u.companyName || tenantObj?.name || 'Platform Console (Global)';
      const orgMatch =
        orgName.toLowerCase().includes(q) ||
        Boolean(tenantObj?.slug && tenantObj.slug.toLowerCase().includes(q)) ||
        Boolean(u.companySlug && u.companySlug.toLowerCase().includes(q));
      if (!nameMatch && !emailMatch && !phoneMatch && !orgMatch) {
        return false;
      }
    }

    return true;
  });

  return (
    <div className="platform-users-page-container">
      {/* Page Header */}
      <div className="users-page-header">
        <div>
          <div className="header-breadcrumbs">
            <span>PLATFORM CONSOLE</span> &gt; <span className="current">USERS & REPS</span>
          </div>
          <h1 className="page-main-title">Cross-Tenant Identity & Directory</h1>
          <p className="page-main-desc">
            Global directory of platform administrators, company admins, sales executives, and relationship managers.
          </p>
        </div>

        <div style={{ display: 'flex', gap: '8px' }}>
          <button
            className="btn btn-secondary btn-sm"
            onClick={() => loadData()}
            disabled={isLoading}
            title="Reload users directly from development database"
          >
            <RefreshCw size={14} className={isLoading ? 'animate-spin' : ''} />
          </button>
          <button
            className="btn btn-primary btn-sm btn-provision-user"
            onClick={() => {
              setNewCompanyId(tenants[0]?.id || '');
              setNewDesignation('Company Administrator');
              setIsProvisionModalOpen(true);
            }}
          >
            <UserPlus size={14} /> Provision Company Admin
          </button>
        </div>
      </div>

      {loadError && (
        <div className="users-feedback-alert animate-fade-in" style={{ background: 'rgba(239, 68, 68, 0.15)', borderColor: 'rgba(239, 68, 68, 0.35)', color: '#f87171' }}>
          <AlertTriangle size={16} /> {loadError}
        </div>
      )}

      {feedbackMsg && (
        <div className="users-feedback-alert animate-fade-in">
          <CheckCircle2 size={16} /> {feedbackMsg}
        </div>
      )}

      {/* Filter Card */}
      <div className="card users-filter-card">
        <div className="users-search-box">
          <Search size={16} className="search-icon" />
          <input
            id="platform-users-search"
            name="searchQuery"
            type="text"
            className="users-search-input"
            aria-label="Search users by name, email, phone, or organization"
            placeholder="Search by name, email, phone, or organization..."
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
          />
        </div>

        <div className="users-dropdown-filters">
          {/* Organization Filter */}
          <select
            id="platform-users-filter-company"
            name="companyFilter"
            className="filter-select"
            aria-label="Filter by organization"
            value={selectedCompanyFilter}
            onChange={e => setSelectedCompanyFilter(e.target.value)}
          >
            <option value="all">All Organizations ({tenants.length + 1})</option>
            <option value="global">Platform Console (Super Admins)</option>
            {tenants.map(t => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>

          {/* Role Filter */}
          <select
            id="platform-users-filter-role"
            name="roleFilter"
            className="filter-select"
            aria-label="Filter by role"
            value={selectedRoleFilter}
            onChange={e => setSelectedRoleFilter(e.target.value)}
          >
            <option value="all">All Roles</option>
            {Object.values(roles).map(r => (
              <option key={r.code} value={r.code}>
                {r.name}
              </option>
            ))}
          </select>

          {/* Status Filter */}
          <select
            id="platform-users-filter-status"
            name="statusFilter"
            className="filter-select"
            aria-label="Filter by status"
            value={selectedStatusFilter}
            onChange={e => setSelectedStatusFilter(e.target.value)}
          >
            <option value="all">All Statuses</option>
            <option value="Active">Active</option>
            <option value="Invited">Invited</option>
            <option value="Disabled">Disabled</option>
          </select>
        </div>
      </div>

      {/* Users Data Table Card */}
      <div className="card users-table-card">
        <div className="table-responsive">
          <table className="users-data-table">
            <thead>
              <tr>
                <th>User Identity</th>
                <th>Tenant Organization</th>
                <th>Role & Scope</th>
                <th>Status</th>
                <th>Last Active</th>
                <th style={{ textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {isLoading && users.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ textAlign: 'center', padding: '40px 16px', color: '#94a3b8' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
                      <RefreshCw size={16} className="animate-spin" /> Loading cross-tenant directory from database...
                    </div>
                  </td>
                </tr>
              ) : filteredUsers.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ textAlign: 'center', padding: '40px 16px', color: '#94a3b8' }}>
                    No users found matching current filters.
                  </td>
                </tr>
              ) : (
                filteredUsers.map(u => {
                  const isSuperAdminUser = u.role.code === 'super_admin';
                  return (
                    <tr key={u.id} className="user-table-row">
                      <td>
                        <div className="user-identity-cell">
                          <div
                            className="user-avatar-circle"
                            style={{
                              backgroundColor: isSuperAdminUser ? '#8b5cf6' : '#334155',
                            }}
                          >
                            {u.name.slice(0, 2).toUpperCase()}
                          </div>
                          <div>
                            <div className="user-name-title">
                              {u.name}
                              {isSuperAdminUser && <span className="super-crown">⚡</span>}
                            </div>
                            <div className="user-email-subtitle">
                              {u.email} • {u.phone}
                            </div>
                            {u.designation && <div className="user-designation-tag">{u.designation}</div>}
                          </div>
                        </div>
                      </td>

                      <td>
                        <span className="tenant-tag-badge">
                          <Building2 size={12} />
                          {u.companyName || (u.companyId ? (tenants.find(t => String(t.id) === String(u.companyId))?.name || `Tenant #${u.companyId}`) : 'Platform Console (Global)')}
                        </span>
                      </td>

                      <td>
                        <div className="role-cell-wrap">
                          <span className={`role-badge ${u.role.code}`}>{u.role.name}</span>
                          <span className="role-privilege-count">
                            {u.role.permissions.length} Privileges
                          </span>
                        </div>
                      </td>

                      <td>
                        <span className={`user-status-pill ${u.status.toLowerCase()}`}>
                          {u.status}
                        </span>
                      </td>

                      <td>
                        <span className="last-login-text">{u.lastLogin || 'Never'}</span>
                      </td>

                      <td style={{ textAlign: 'right' }}>
                        <div className="user-row-actions">
                          {!isSuperAdminUser && (
                            <>
                              <button
                                className="action-icon-btn text-cyan"
                                title={`Log in as ${u.name} (Direct User Impersonation)`}
                                onClick={() => openUserImpersonateModal(u)}
                              >
                                <LogIn size={14} />
                              </button>
                              <button
                                className="action-icon-btn"
                                title="Reset Password"
                                onClick={() => openResetModal(u)}
                              >
                                <KeyRound size={14} />
                              </button>

                              <button
                                className={`action-icon-btn ${u.status === 'Active' ? 'text-amber' : 'text-green'}`}
                                title={u.status === 'Active' ? 'Suspend Account' : 'Activate Account'}
                                onClick={() => handleToggleStatus(u)}
                              >
                                {u.status === 'Active' ? <AlertTriangle size={14} /> : <CheckCircle2 size={14} />}
                              </button>
                            </>
                          )}
                          <button
                            className="action-icon-btn"
                            title="Edit Profile"
                            onClick={() => openEditDrawer(u)}
                          >
                            <Edit2 size={14} />
                          </button>
                          <button
                            className="action-icon-btn text-danger"
                            title="Delete User"
                            onClick={() => handleDeleteUser(u)}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Server-Side Pagination Bar */}
        <div style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          padding: '12px 18px',
          borderTop: '1px solid rgba(255, 255, 255, 0.08)',
          backgroundColor: 'rgba(255, 255, 255, 0.02)',
          fontSize: '13px',
          color: '#94a3b8'
        }}>
          <div>
            Showing {totalUsersCount === 0 ? 0 : (currentPage - 1) * 25 + 1} to {Math.min(currentPage * 25, totalUsersCount)} of {totalUsersCount} platform users
          </div>
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            <button
              className="btn btn-secondary btn-sm"
              disabled={currentPage <= 1 || isLoading}
              onClick={() => loadData(currentPage - 1)}
            >
              Previous
            </button>
            <span style={{ padding: '0 8px', fontWeight: 600, color: '#f8fafc' }}>
              Page {currentPage} of {Math.max(1, totalPages)}
            </span>
            <button
              className="btn btn-secondary btn-sm"
              disabled={currentPage >= totalPages || isLoading}
              onClick={() => loadData(currentPage + 1)}
            >
              Next
            </button>
          </div>
        </div>
      </div>

      {/* ========================================================================= */}
      {/* PROVISION USER MODAL */}
      {/* ========================================================================= */}
      {/* ========================================================================= */}
      {/* PROVISION COMPANY ADMIN MODAL */}
      {/* ========================================================================= */}
      {isProvisionModalOpen && (
        <Modal
          isOpen={isProvisionModalOpen}
          onClose={() => setIsProvisionModalOpen(false)}
          title="⚡ Provision Company Admin Account"
          size="md"
        >
          <div className="provision-modal-content">
            <div className="form-group">
              <label htmlFor="provision-user-name" className="form-label required">Full Name</label>
              <input
                id="provision-user-name"
                name="name"
                type="text"
                className="form-control"
                placeholder="e.g. Rahul Sen"
                autoComplete="name"
                value={newName}
                onChange={e => setNewName(e.target.value)}
              />
            </div>

            <div className="form-group">
              <label htmlFor="provision-user-email" className="form-label required">Official Work Email</label>
              <input
                id="provision-user-email"
                name="email"
                type="email"
                className="form-control"
                placeholder="rahul@ghlindiatrust.com"
                autoComplete="email"
                value={newEmail}
                onChange={e => setNewEmail(e.target.value)}
              />
            </div>

            <div className="form-grid-two">
              <div className="form-group">
                <label htmlFor="provision-user-phone" className="form-label">Contact Number</label>
                <input
                  id="provision-user-phone"
                  name="phone"
                  type="text"
                  className="form-control"
                  autoComplete="tel"
                  value={newPhone}
                  onChange={e => setNewPhone(e.target.value)}
                />
              </div>

              <div className="form-group">
                <label htmlFor="provision-user-empcode" className="form-label">Employee Code</label>
                <input
                  id="provision-user-empcode"
                  name="employeeCode"
                  type="text"
                  className="form-control"
                  placeholder="EMP-1042"
                  value={newEmployeeCode}
                  onChange={e => setNewEmployeeCode(e.target.value)}
                />
              </div>
            </div>

            <div className="form-group">
              <label htmlFor="provision-user-company" className="form-label required">Assign Tenant Organization</label>
              <select
                id="provision-user-company"
                name="companyId"
                className="form-control"
                value={newCompanyId}
                onChange={e => setNewCompanyId(e.target.value)}
              >
                {tenants.map(t => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.slug})
                  </option>
                ))}
              </select>
            </div>

            <div className="form-grid-two">
              <div className="form-group">
                <label htmlFor="provision-user-role" className="form-label required">Role Scope</label>
                <select
                  id="provision-user-role"
                  name="role"
                  className="form-control"
                  value="company_admin"
                  disabled
                >
                  <option value="company_admin">Company Admin (Tenant Scope)</option>
                </select>
                <span style={{ fontSize: '11px', color: '#94a3b8', marginTop: '4px', display: 'block' }}>
                  Super Admin can provision Company Admins only. Sales Executives, IRMs, and other team members must be invited by their respective Company Admin.
                </span>
              </div>

              <div className="form-group">
                <label htmlFor="provision-user-designation" className="form-label">Designation / Title</label>
                <input
                  id="provision-user-designation"
                  name="designation"
                  type="text"
                  className="form-control"
                  value={newDesignation}
                  onChange={e => setNewDesignation(e.target.value)}
                />
              </div>
            </div>

            <div className="modal-actions-footer">
              <button className="btn btn-ghost" onClick={() => setIsProvisionModalOpen(false)}>
                Cancel
              </button>
              <button
                className="btn btn-primary"
                disabled={!newName || !newEmail || isSubmitting}
                onClick={handleProvisionUser}
              >
                {isSubmitting ? 'Provisioning...' : 'Provision Account'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* ========================================================================= */}
      {/* EDIT USER DRAWER */}
      {/* ========================================================================= */}
      {isEditDrawerOpen && editingUser && (
        <Drawer
          isOpen={isEditDrawerOpen}
          onClose={() => setIsEditDrawerOpen(false)}
          title={`Edit User: ${editingUser.name}`}
          size="md"
        >
          <div className="edit-drawer-content">
            <div className="form-group">
              <label htmlFor="edit-user-name" className="form-label">Full Name</label>
              <input
                id="edit-user-name"
                name="name"
                type="text"
                className="form-control"
                autoComplete="name"
                value={editName}
                onChange={e => setEditName(e.target.value)}
              />
            </div>

            <div className="form-group">
              <label htmlFor="edit-user-email" className="form-label">Work Email</label>
              <input
                id="edit-user-email"
                name="email"
                type="email"
                className="form-control"
                autoComplete="email"
                value={editEmail}
                onChange={e => setEditEmail(e.target.value)}
              />
            </div>

            <div className="form-group">
              <label htmlFor="edit-user-phone" className="form-label">Phone Number</label>
              <input
                id="edit-user-phone"
                name="phone"
                type="text"
                className="form-control"
                autoComplete="tel"
                value={editPhone}
                onChange={e => setEditPhone(e.target.value)}
              />
            </div>

            <div className="form-group">
              <label htmlFor="edit-user-designation" className="form-label">Designation</label>
              <input
                id="edit-user-designation"
                name="designation"
                type="text"
                className="form-control"
                value={editDesignation}
                onChange={e => setEditDesignation(e.target.value)}
              />
            </div>

            <div className="form-group">
              <label htmlFor="edit-user-company" className="form-label">Organization Assignment</label>
              <select
                id="edit-user-company"
                name="companyId"
                className="form-control"
                value={editCompanyId}
                onChange={e => setEditCompanyId(e.target.value)}
              >
                <option value="global">Platform Console (Global)</option>
                {tenants.map(t => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="form-group">
              <label htmlFor="edit-user-role" className="form-label">Assigned Role</label>
              <select
                id="edit-user-role"
                name="roleCode"
                className="form-control"
                value={editRoleCode}
                onChange={e => setEditRoleCode(e.target.value)}
              >
                {Object.values(roles).map(r => (
                  <option key={r.code} value={r.code}>
                    {r.name} {r.isSystemRole ? '(System Role)' : '(Custom Role)'}
                  </option>
                ))}
              </select>
            </div>

            <div className="drawer-actions-row">
              <button className="btn btn-ghost" onClick={() => setIsEditDrawerOpen(false)}>
                Cancel
              </button>
              <button className="btn btn-primary" onClick={handleSaveEditUser}>
                Save Changes
              </button>
            </div>
          </div>
        </Drawer>
      )}

      {/* ========================================================================= */}
      {/* PASSWORD RESET MODAL */}
      {/* ========================================================================= */}
      {isResetModalOpen && resettingUser && (
        <Modal
          isOpen={isResetModalOpen}
          onClose={() => setIsResetModalOpen(false)}
          title={`Temporary Credentials for ${resettingUser.name}`}
          size="sm"
        >
          <div className="reset-modal-content">
            <p className="reset-desc">
              A temporary password has been generated for <strong>{resettingUser.email}</strong>. Share this secure key
              with the user. They can now log in immediately with this credential. Previous credentials and active sessions have been invalidated.
            </p>

            <div className="password-display-card">
              <div className="password-label">TEMPORARY PASSWORD</div>
              <div className="password-val font-mono">{generatedTempPassword}</div>
              <button
                className={`btn btn-secondary btn-sm btn-copy-pwd ${hasCopiedPassword ? 'copied' : ''}`}
                onClick={copyToClipboard}
              >
                {hasCopiedPassword ? (
                  <>
                    <Check size={14} /> Copied!
                  </>
                ) : (
                  <>
                    <Copy size={14} /> Copy Key
                  </>
                )}
              </button>
            </div>

            <div className="modal-actions-footer">
              <button className="btn btn-primary" onClick={() => setIsResetModalOpen(false)}>
                Done
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Direct User Impersonation Confirmation Modal */}
      {userToImpersonate && (
        <Modal
          isOpen={!!userToImpersonate}
          onClose={() => {
            if (!isImpersonatingLoading) {
              setUserToImpersonate(null);
              setImpersonateError(null);
            }
          }}
          title="🕵️ Direct User Impersonation"
          size="md"
        >
          <div className="impersonate-modal-body">
            <div className="impersonate-modal-alert">
              <AlertTriangle size={20} className="text-amber" />
              <div>
                <div style={{ fontWeight: 700, color: '#f8fafc', marginBottom: 4 }}>
                  Audited Operational Access
                </div>
                <div style={{ fontSize: '0.85rem', color: '#cbd5e1', lineHeight: 1.5 }}>
                  You are about to securely log in as <strong>{userToImpersonate.name}</strong> ({userToImpersonate.email}), assigned role <strong>{userToImpersonate.role.name}</strong> at <strong>{userToImpersonate.companyName || 'Platform Global'}</strong>.
                </div>
              </div>
            </div>

            <div style={{ margin: '14px 0', padding: '12px', background: 'rgba(15, 23, 42, 0.6)', borderRadius: '8px', border: '1px solid rgba(148, 163, 184, 0.15)', fontSize: '0.8rem', color: '#94a3b8', lineHeight: 1.6 }}>
              <div>• A temporary authenticated session will be created in your browser.</div>
              <div>• A persistent golden banner will be shown at the top of your screen to return anytime.</div>
              <div>• An immutable record of this session is logged in the <strong>Platform Audit Logs</strong>.</div>
            </div>

            {impersonateError && (
              <div style={{ padding: '10px 14px', background: 'rgba(239, 68, 68, 0.15)', border: '1px solid rgba(239, 68, 68, 0.3)', borderRadius: '6px', color: '#f87171', fontSize: '0.85rem', marginBottom: '14px' }}>
                {impersonateError}
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '16px' }}>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={isImpersonatingLoading}
                onClick={() => {
                  setUserToImpersonate(null);
                  setImpersonateError(null);
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={isImpersonatingLoading}
                onClick={handleConfirmUserImpersonate}
                style={{ background: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)', borderColor: '#0284c7' }}
              >
                {isImpersonatingLoading ? (
                  <>
                    <RefreshCw size={14} className="animate-spin" /> Launching Session...
                  </>
                ) : (
                  <>
                    <ExternalLink size={14} /> Log In as {userToImpersonate.name}
                  </>
                )}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
};
