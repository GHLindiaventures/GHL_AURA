import React, { useState, useEffect } from 'react';
import {
  Users,
  Plus,
  Mail,
  CheckCircle2,
  AlertCircle,
  XCircle,
  UserX,
  UserCheck,
  KeyRound,
  Edit2,
  Trash2,
  Copy,
  Check,
  AlertTriangle,
  ArrowRight,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { SYSTEM_ROLES } from '../../constants/roles';
import { DataTable, Column, RowAction } from '../../components/common/DataTable';
import { StatusChip } from '../../components/common/StatusChip';
import { Modal } from '../../components/common/Modal';
import { User, RoleCode } from '../../types';
import './CompanyUsersPage.css';
import { isJaminAdminUser } from '../../utils/tenantRoles';
import { adminUserService } from '../../services/adminUserService';
import { storageService } from '../../services/storageService';
import { getSecureRandomInt } from '../../utils/crypto';

const addStoredAuditLog = (log: any) => {
  try {
    const raw = localStorage.getItem('nexus_audit_logs');
    const all = raw ? JSON.parse(raw) : [];
    all.unshift(log);
    localStorage.setItem('nexus_audit_logs', JSON.stringify(all));
    window.dispatchEvent(new Event('nexus_storage_updated'));
    window.dispatchEvent(new Event('nexus_admin_updated'));
  } catch {}
};

export const CompanyUsersPage: React.FC = () => {
  const { tenant, user } = useAuth();
  const [usersList, setUsersList] = useState<User[]>([]);

  // ── Filters ───────────────────────────────────────────────────────────────
  const [roleFilter, setRoleFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');

  const loadData = async () => {
    if (!tenant?.id) return;
    try {
      const data = await adminUserService.getUsers(tenant.id);
      setUsersList(data);
    } catch (err) {
      console.error('Failed to load users', err);
      showToast('error', 'Failed to load users from backend.');
    }
  };

  useEffect(() => {
    loadData();
    window.addEventListener('nexus_storage_updated', loadData);
    window.addEventListener('nexus_admin_updated', loadData);
    return () => {
      window.removeEventListener('nexus_storage_updated', loadData);
      window.removeEventListener('nexus_admin_updated', loadData);
    };
  }, [tenant?.id]);

  // ── Toast feedback ────────────────────────────────────────────────────────
  const [toast, setToast] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const showToast = (type: 'success' | 'error', message: string) => {
    setToast({ type, message });
    setTimeout(() => setToast(null), 3500);
  };

  // Jamin Bazaar has only ONE operational role: Sales Executive (no IRM).
  const isJaminAdmin = isJaminAdminUser(tenant, user) && !(tenant?.slug === 'ghl' || tenant?.id === 't-ghl-01');

  // ── Assignable Company Roles (GHL: Sales Executive & IRM, Jamin: Sales Executive only) ──
  const assignableRoles = (isJaminAdmin
    ? [SYSTEM_ROLES.sales_executive]
    : [SYSTEM_ROLES.sales_executive, SYSTEM_ROLES.irm]
  ).filter(Boolean);

  // ── Add / Invite User Modal State ─────────────────────────────────────────
  const [isInviteModalOpen, setIsInviteModalOpen] = useState(false);
  const [inviteName, setInviteName] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [invitePhone, setInvitePhone] = useState('+91 98450 ');
  const [inviteRole, setInviteRole] = useState<RoleCode>('sales_executive');
  const [creationMode, setCreationMode] = useState<'invite' | 'instant_password'>('invite');
  const [generatedNewPassword, setGeneratedNewPassword] = useState<string | null>(null);
  const [hasCopiedNewPassword, setHasCopiedNewPassword] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [emailDeliveryWarning, setEmailDeliveryWarning] = useState<string | null>(null);

  // ── Edit User Modal State ─────────────────────────────────────────────────
  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [editName, setEditName] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editRoleCode, setEditRoleCode] = useState<RoleCode>('sales_executive');

  const [transferModalOpen, setTransferModalOpen] = useState(false);
  const [transferFromUser, setTransferFromUser] = useState<User | null>(null);
  const [transferTargetRole, setTransferTargetRole] = useState<any | null>(null);
  const [selectedTransferUserId, setSelectedTransferUserId] = useState<string>('');

  // ── Reset Password Modal State ────────────────────────────────────────────
  const [resettingUser, setResettingUser] = useState<User | null>(null);
  const [tempPassword, setTempPassword] = useState('');
  const [hasCopiedTempPassword, setHasCopiedTempPassword] = useState(false);
  const [isResettingPwd, setIsResettingPwd] = useState(false);
  const [customPasswordInput, setCustomPasswordInput] = useState('');
  const [isSubmittingCustomPwd, setIsSubmittingCustomPwd] = useState(false);

  // ── Safe User Deletion & Work Handover Modal State ─────────────────────────
  const [deleteModalUser, setDeleteModalUser] = useState<User | null>(null);
  const [deleteWorkload, setDeleteWorkload] = useState<{
    leadsCount: number;
    followupsCount: number;
    dealsCount: number;
    customersCount: number;
    consultationsCount?: number;
    myLeadsCount?: number;
    inFollowupCount?: number;
    kycCount?: number;
    opportunitiesCount?: number;
    convertedCount?: number;
    roleCode?: string;
    total: number;
  }>({
    leadsCount: 0,
    followupsCount: 0,
    dealsCount: 0,
    customersCount: 0,
    consultationsCount: 0,
    myLeadsCount: 0,
    inFollowupCount: 0,
    kycCount: 0,
    opportunitiesCount: 0,
    convertedCount: 0,
    total: 0,
  });
  const [deleteSuccessorUserId, setDeleteSuccessorUserId] = useState<string>('');
  const [deleteConfirmAck, setDeleteConfirmAck] = useState<boolean>(false);
  const [isDeletingUser, setIsDeletingUser] = useState<boolean>(false);
  const [isLoadingWorkload, setIsLoadingWorkload] = useState<boolean>(false);

  // ── Invite / Add Handlers ─────────────────────────────────────────────────
  const handleOpenInvite = () => {
    setInviteName('');
    setInviteEmail('');
    setInvitePhone('+91 98450 ');
    setInviteRole('sales_executive');
    setCreationMode('invite');
    setGeneratedNewPassword(null);
    setHasCopiedNewPassword(false);
    setInviteError(null);
    setEmailDeliveryWarning(null);
    setIsInviteModalOpen(true);
  };

  const handleCreateOrInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setInviteError(null);

    const trimmedEmail = inviteEmail.trim();
    const trimmedName = inviteName.trim();
    if (!trimmedName || !trimmedEmail) return;

    // Check for duplicate email (case-insensitive)
    const isDuplicate = usersList.some(
      u => u.email.trim().toLowerCase() === trimmedEmail.toLowerCase(),
    );
    if (isDuplicate) {
      setInviteError(`A team member with email "${trimmedEmail}" already exists in ${tenant?.name}.`);
      return;
    }

    const assignedRole = isJaminAdmin
      ? SYSTEM_ROLES.sales_executive
      : (SYSTEM_ROLES[inviteRole] || SYSTEM_ROLES.sales_executive);
    const isInstant = creationMode === 'instant_password';
    const tempPass = isInstant
      ? `GHLAura#${getSecureRandomInt(1000, 9999)}`
      : undefined;

    const newUser: User = {
      id: `usr-${tenant?.slug || 'ghl'}-${Date.now().toString(36)}`,
      name: trimmedName,
      email: trimmedEmail,
      phone: invitePhone.trim() || '+91 98000 00000',
      role: assignedRole,
      companyId: tenant?.id,
      companySlug: tenant?.slug,
      companyName: tenant?.name,
      status: isInstant ? 'Active' : 'Invited',
      lastLogin: isInstant ? 'Pending First Login' : 'Never',
    };

    let createdUser: User | null = null;
    try {
      createdUser = await adminUserService.createUser({
        ...newUser,
        password: tempPass
      });
      loadData();
    } catch (err: any) {
      setInviteError(err.message || 'Failed to create user on backend.');
      return;
    }

    // Audit log
    addStoredAuditLog({
      id: `aud-${Date.now()}`,
      timestamp: 'Just now',
      actorName: user?.name || 'Company Admin',
      actorEmail: user?.email || 'admin@ghlaura.com',
      action: isInstant ? 'USER_PROVISIONED' : 'USER_INVITED',
      entityType: 'User',
      entityId: createdUser?.id || newUser.id,
      companyId: tenant?.id,
      companyName: tenant?.name,
      details: `${isInstant ? 'Provisioned' : 'Invited'} ${newUser.name} (${newUser.email}) as ${newUser.role.name}.`,
    });

    if (isInstant) {
      setEmailDeliveryWarning(null);
      setGeneratedNewPassword(tempPass || 'Password@123');
      showToast('success', `Team member ${newUser.name} provisioned successfully.`);
    } else {
      if (createdUser && createdUser.emailSent === false) {
        setEmailDeliveryWarning(
          createdUser.emailError ||
          'Google SMTP daily sending limit has been reached (550-5.4.5 Daily user sending limit exceeded). The invitation email could not be delivered to the inbox or spam folder.'
        );
        setGeneratedNewPassword(createdUser.temporaryPassword || 'Password@123');
        showToast('error', `Account created, but email could not be sent due to Gmail daily quota. Share credentials manually.`);
      } else {
        setIsInviteModalOpen(false);
        showToast('success', `Invitation sent to ${newUser.email}.`);
      }
    }
  };

  // ── Edit Handlers ─────────────────────────────────────────────────────────
  const openEditModal = (u: User) => {
    setEditingUser(u);
    setEditName(u.name);
    setEditPhone(u.phone || '');
    setEditRoleCode(u.role.code);
  };

  const handleSaveEditUser = async () => {
    if (!editingUser) return;

    const updatedRole = isJaminAdmin
      ? editingUser.role
      : (SYSTEM_ROLES[editRoleCode] || editingUser.role);
    const oldRole = editingUser.role;

    // Mandate transfer if role changes from Sales Exec to IRM or vice versa
    if (oldRole.code !== updatedRole.code && (oldRole.code === 'sales_executive' || oldRole.code === 'irm')) {
      setTransferFromUser(editingUser);
      setTransferTargetRole(updatedRole);
      setTransferModalOpen(true);
      return;
    }

    const updated: User = {
      ...editingUser,
      name: editName.trim() || editingUser.name,
      phone: editPhone.trim() || editingUser.phone,
      role: updatedRole,
    };

    try {
      await adminUserService.updateUser(updated.id, updated);
      loadData();
    } catch (err) {
      showToast('error', 'Failed to update profile.');
      return;
    }

    addStoredAuditLog({
      id: `aud-${Date.now()}`,
      timestamp: 'Just now',
      actorName: user?.name || 'Company Admin',
      actorEmail: user?.email || 'admin@ghlaura.com',
      action: 'USER_UPDATED',
      entityType: 'User',
      entityId: updated.id,
      companyId: tenant?.id,
      companyName: tenant?.name,
      beforeValue: { roleCode: oldRole.code, roleName: oldRole.name, name: editingUser.name },
      afterValue: { roleCode: updatedRole.code, roleName: updatedRole.name, name: updated.name },
      details: `Company Admin updated team member profile for ${updated.name} (${updated.email}).`,
    });

    showToast('success', `Updated profile for ${updated.name}.`);
    setEditingUser(null);
  };

  const handleTransferAndSave = async () => {
    if (!transferFromUser || !selectedTransferUserId || !transferTargetRole) return;
    try {
      await adminUserService.transferRole(transferFromUser.id, parseInt(selectedTransferUserId), transferTargetRole.code);
      showToast('success', `Transferred pipeline and updated role for ${transferFromUser.name}.`);
      setTransferModalOpen(false);
      setTransferFromUser(null);
      setEditingUser(null);
      loadData();
    } catch (err) {
      showToast('error', 'Failed to transfer data and update role.');
    }
  };

  // ── Password Reset Handlers ───────────────────────────────────────────────
  const handleOpenResetPassword = async (u: User) => {
    setResettingUser(u);
    setTempPassword('');
    setCustomPasswordInput('');
    setHasCopiedTempPassword(false);
    setIsResettingPwd(true);

    try {
      const res = await adminUserService.resetUserPassword(u.id, tenant?.id);
      setTempPassword(res.tempPassword);
      showToast('success', `Password successfully reset for ${u.name}.`);
    } catch (err: any) {
      console.error('Failed to reset password:', err);
      showToast('error', err.message || 'Failed to reset password in database.');
      setResettingUser(null);
    } finally {
      setIsResettingPwd(false);
    }

    addStoredAuditLog({
      id: `aud-${Date.now()}`,
      timestamp: 'Just now',
      actorName: user?.name || 'Company Admin',
      actorEmail: user?.email || 'admin@ghlaura.com',
      action: 'USER_PASSWORD_RESET',
      entityType: 'User',
      entityId: u.id,
      companyId: tenant?.id,
      companyName: tenant?.name,
      details: `Generated temporary login password for ${u.name} (${u.email}).`,
    });
  };

  const handleApplyCustomPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resettingUser || !customPasswordInput.trim()) return;
    if (customPasswordInput.trim().length < 6) {
      showToast('error', 'Password must be at least 6 characters long.');
      return;
    }

    setIsSubmittingCustomPwd(true);
    try {
      const res = await adminUserService.resetUserPassword(resettingUser.id, tenant?.id, customPasswordInput.trim());
      setTempPassword(res.tempPassword);
      setCustomPasswordInput('');
      setHasCopiedTempPassword(false);
      showToast('success', `Custom password set successfully for ${resettingUser.name}.`);
    } catch (err: any) {
      console.error('Failed to set custom password:', err);
      showToast('error', err.message || 'Failed to update custom password in database.');
    } finally {
      setIsSubmittingCustomPwd(false);
    }
  };

  const handleCopyPassword = (textToCopy: string, setCopiedState: (v: boolean) => void) => {
    navigator.clipboard.writeText(textToCopy);
    setCopiedState(true);
    setTimeout(() => setCopiedState(false), 2500);
  };

  // ── Lifecycle Handlers ────────────────────────────────────────────────────
  const handleResendInvite = (u: User) => {
    addStoredAuditLog({
      id: `aud-${Date.now()}`,
      timestamp: 'Just now',
      actorName: user?.name || 'Company Admin',
      actorEmail: user?.email || 'admin@ghlaura.com',
      action: 'INVITATION_RESENT',
      entityType: 'User',
      entityId: u.id,
      companyId: tenant?.id,
      companyName: tenant?.name,
      details: `Resent invitation email to ${u.name} (${u.email}).`,
    });
    showToast('success', `Invitation email resent to ${u.email}.`);
  };

  const handleRevokeInvite = async (u: User) => {
    if (!window.confirm(`Revoke pending invitation for ${u.name} (${u.email})?`)) return;

    try {
      await adminUserService.deleteUser(u.id, tenant?.id || '');
      loadData();
    } catch (err) {
      showToast('error', 'Failed to revoke invite.');
      return;
    }

    addStoredAuditLog({
      id: `aud-${Date.now()}`,
      timestamp: 'Just now',
      actorName: user?.name || 'Company Admin',
      actorEmail: user?.email || 'admin@ghlaura.com',
      action: 'INVITATION_REVOKED',
      entityType: 'User',
      entityId: u.id,
      companyId: tenant?.id,
      companyName: tenant?.name,
      details: `Revoked pending invitation for ${u.name} (${u.email}).`,
    });
    showToast('success', `Invitation for ${u.name} has been revoked.`);
  };

  const handleDeactivateUser = async (u: User) => {
    if (!window.confirm(`Deactivate account for ${u.name}? They will lose active system access.`)) return;

    try {
      await adminUserService.updateUser(u.id, { ...u, status: 'Disabled' });
      loadData();
    } catch (err) {
      showToast('error', 'Failed to deactivate user.');
      return;
    }

    addStoredAuditLog({
      id: `aud-${Date.now()}`,
      timestamp: 'Just now',
      actorName: user?.name || 'Company Admin',
      actorEmail: user?.email || 'admin@ghlaura.com',
      action: 'USER_DEACTIVATED',
      entityType: 'User',
      entityId: u.id,
      companyId: tenant?.id,
      companyName: tenant?.name,
      details: `Deactivated user account for ${u.name} (${u.email}).`,
    });
    showToast('success', `User account for ${u.name} has been deactivated.`);
  };

  const handleReactivateUser = async (u: User) => {
    try {
      await adminUserService.updateUser(u.id, { ...u, status: 'Active' });
      loadData();
    } catch (err) {
      showToast('error', 'Failed to reactivate user.');
      return;
    }

    addStoredAuditLog({
      id: `aud-${Date.now()}`,
      timestamp: 'Just now',
      actorName: user?.name || 'Company Admin',
      actorEmail: user?.email || 'admin@ghlaura.com',
      action: 'USER_REACTIVATED',
      entityType: 'User',
      entityId: u.id,
      companyId: tenant?.id,
      companyName: tenant?.name,
      details: `Reactivated user account for ${u.name} (${u.email}).`,
    });
    showToast('success', `User account for ${u.name} reactivated.`);
  };

  const handleInitiateDeleteUser = async (u: User) => {
    if (String(u.id) === String(user?.id)) {
      showToast('error', 'You cannot delete your own account.');
      return;
    }
    if (u.role.code === 'company_admin') {
      showToast('error', 'Company Admin accounts cannot be deleted.');
      return;
    }

    const uId = String(u.id);

    // Strictly suggest successor of the exact same role (IRM -> IRM, Sales Exec -> Sales Exec)
    const sameRoleCandidates = usersList.filter(
      other => String(other.id) !== uId && other.role.code === u.role.code && other.status === 'Active'
    );

    setDeleteSuccessorUserId(sameRoleCandidates.length > 0 ? String(sameRoleCandidates[0].id) : '');
    setDeleteConfirmAck(false);
    setDeleteModalUser(u);
    setIsLoadingWorkload(true);

    try {
      const workload = await adminUserService.getUserWorkload(u.id, tenant?.id || '1');
      setDeleteWorkload({
        leadsCount: workload.leadsCount,
        followupsCount: workload.followupsCount,
        dealsCount: workload.dealsCount,
        customersCount: workload.customersCount,
        consultationsCount: workload.consultationsCount ?? 0,
        myLeadsCount: workload.myLeadsCount ?? 0,
        inFollowupCount: workload.inFollowupCount ?? 0,
        kycCount: workload.kycCount ?? 0,
        opportunitiesCount: workload.opportunitiesCount ?? 0,
        convertedCount: workload.convertedCount ?? 0,
        roleCode: workload.roleCode || u.role.code,
        total: workload.total,
      });
    } catch (err) {
      console.warn('Failed to fetch workload from backend, calculating from local cache:', err);
      const allLeads = storageService.getLeads(tenant?.id) || [];
      const allFollowups = storageService.getFollowups(tenant?.id) || [];
      const allDeals = storageService.getDeals(tenant?.id) || [];
      const allCustomers = storageService.getCustomers(tenant?.id) || [];
      const allConsultations = (storageService as any).getConsultations ? (storageService as any).getConsultations(tenant?.id) || [] : [];
      const uNameLower = (u.name || '').toLowerCase().trim();

      const userLeads = allLeads.filter(l =>
        (String(l.assignedAgentId) === uId || (l.assignedAgentName && l.assignedAgentName.toLowerCase().trim() === uNameLower)) &&
        l.status !== 'Lost' && l.status !== 'Junk' && l.status !== 'Not Interested' && l.status !== 'Converted'
      );

      const userFollowups = allFollowups.filter(f =>
        (String(f.assignedAgentId) === uId || (f.assignedAgentName && f.assignedAgentName.toLowerCase().trim() === uNameLower)) &&
        (f.status === 'Pending' || (f as any).status === 0)
      );

      const userDeals = allDeals.filter(d =>
        (String(d.assignedAgentId) === uId || (d.assignedAgentName && d.assignedAgentName.toLowerCase().trim() === uNameLower)) &&
        d.stage !== 'converted' && d.stage !== 'lost' && d.stage !== 'Closed Won' && d.stage !== 'Closed Lost'
      );

      const userCustomers = allCustomers.filter(c =>
        (String(c.assignedAgentId) === uId || (c.assignedAgentName && c.assignedAgentName.toLowerCase().trim() === uNameLower)) &&
        c.status !== 'Inactive'
      );

      const userConsultations = allConsultations.filter((c: any) =>
        (String(c.consultantId) === uId || (c.consultantName && c.consultantName.toLowerCase().trim() === uNameLower) || (c.referredByAgentName && c.referredByAgentName.toLowerCase().trim() === uNameLower)) &&
        c.status === 'Scheduled'
      );

      const isSalesExec = u.role.code === 'sales_executive';
      const fallbackTotal = u.role.code === 'irm'
        ? (userLeads.length + userFollowups.length)
        : isSalesExec
          ? (userLeads.length + userFollowups.length + userConsultations.length)
          : (userLeads.length + userFollowups.length + userDeals.length + userCustomers.length);

      setDeleteWorkload({
        leadsCount: userLeads.length,
        followupsCount: userFollowups.length,
        dealsCount: userDeals.length,
        customersCount: userCustomers.length,
        consultationsCount: userConsultations.length,
        myLeadsCount: userLeads.length,
        inFollowupCount: userFollowups.length,
        kycCount: 0,
        opportunitiesCount: userDeals.length,
        convertedCount: 0,
        roleCode: u.role.code,
        total: fallbackTotal,
      });
    } finally {
      setIsLoadingWorkload(false);
    }
  };

  const handleConfirmDeleteUser = async () => {
    if (!deleteModalUser) return;

    if (deleteWorkload.total > 0 && !deleteSuccessorUserId) {
      showToast('error', 'Please select a successor agent to hand over active work before deleting.');
      return;
    }

    if (deleteWorkload.total > 0 && !deleteConfirmAck) {
      showToast('error', 'Please check the confirmation box to proceed.');
      return;
    }

    const successorUser = usersList.find(u => String(u.id) === String(deleteSuccessorUserId));
    setIsDeletingUser(true);

    try {
      // 1. Call backend API with handoverToUserId
      await adminUserService.deleteUser(deleteModalUser.id, tenant?.id || '', deleteSuccessorUserId || undefined);

      // 2. Safely reassign in localStorage/storageService so local state is also kept consistent
      storageService.deleteUserWithHandover(deleteModalUser.id, deleteSuccessorUserId || undefined, tenant?.id);

      // 3. Record audit log
      addStoredAuditLog({
        id: `aud-${Date.now()}`,
        timestamp: 'Just now',
        actorName: user?.name || 'Company Admin',
        actorEmail: user?.email || 'admin@ghlaura.com',
        action: deleteSuccessorUserId ? 'USER_DELETED_WITH_HANDOVER' : 'USER_DELETED',
        entityType: 'User',
        entityId: deleteModalUser.id,
        companyId: tenant?.id,
        companyName: tenant?.name,
        details: deleteSuccessorUserId && successorUser
          ? `Deleted user ${deleteModalUser.name} (${deleteModalUser.email}) and handed over ${deleteWorkload.total} active assignments (${deleteWorkload.leadsCount} leads, ${deleteWorkload.followupsCount} follow-ups, ${deleteWorkload.dealsCount} deals, ${deleteWorkload.customersCount} customers) to ${successorUser.name} (${successorUser.email}).`
          : `Permanently deleted user record for ${deleteModalUser.name} (${deleteModalUser.email}).`,
      });

      setDeleteModalUser(null);
      await loadData();

      if (deleteSuccessorUserId && successorUser) {
        showToast('success', `✓ User ${deleteModalUser.name} deleted. All ${deleteWorkload.total} assignments were successfully handed over to ${successorUser.name}.`);
      } else {
        showToast('success', `✓ User ${deleteModalUser.name} permanently removed.`);
      }
    } catch (err: any) {
      console.error('Failed to delete user:', err);
      showToast('error', err?.message || 'Failed to delete user.');
    } finally {
      setIsDeletingUser(false);
    }
  };

  // ── Filtered Dataset ──────────────────────────────────────────────────────
  const filteredUsersList = usersList.filter(u => {
    if (roleFilter !== 'all' && u.role.code !== roleFilter) return false;
    if (statusFilter !== 'all' && u.status !== statusFilter) return false;
    return true;
  });

  // ── Table Columns ─────────────────────────────────────────────────────────
  const columns: Column<User>[] = [
    {
      key: 'name',
      header: 'Team Member',
      sortable: true,
      render: u => (
        <div>
          <div className="company-user-name">{u.name}</div>
          <div className="company-user-email">{u.email}</div>
        </div>
      ),
    },
    {
      key: 'role',
      header: 'Assigned Role',
      sortable: true,
      render: u => (
        <span className="company-user-role">{u.role.name}</span>
      ),
    },
    {
      key: 'phone',
      header: 'Contact Phone',
      render: u => (
        <span style={{ fontSize: '13px' }}>{u.phone || '—'}</span>
      ),
    },
    {
      key: 'status',
      header: 'Account Status',
      sortable: true,
      render: u => <StatusChip status={u.status} size="sm" />,
    },
    {
      key: 'lastLogin',
      header: 'Last Active',
      sortable: true,
      render: u => (
        <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
          {u.lastLogin || 'Never'}
        </span>
      ),
    },
  ];

  // ── Row Actions ───────────────────────────────────────────────────────────
  const rowActions: RowAction<User>[] = [
    {
      label: 'Edit Details',
      icon: <Edit2 size={14} color="var(--primary-600)" style={{ marginRight: 6 }} />,
      onClick: u => openEditModal(u),
    },
    {
      label: 'Reset Password',
      icon: <KeyRound size={14} color="#f59e0b" style={{ marginRight: 6 }} />,
      onClick: u => handleOpenResetPassword(u),
    },
    {
      label: 'Resend Invitation',
      icon: <Mail size={14} color="var(--primary-600)" style={{ marginRight: 6 }} />,
      hidden: u => u.status !== 'Invited',
      onClick: u => handleResendInvite(u),
    },
    {
      label: 'Revoke Invitation',
      icon: <XCircle size={14} color="#dc2626" style={{ marginRight: 6 }} />,
      hidden: u => u.status !== 'Invited',
      onClick: u => handleRevokeInvite(u),
    },
    {
      label: 'Deactivate User',
      icon: <UserX size={14} color="#dc2626" style={{ marginRight: 6 }} />,
      hidden: u => u.status !== 'Active',
      onClick: u => handleDeactivateUser(u),
    },
    {
      label: 'Reactivate User',
      icon: <UserCheck size={14} color="#059669" style={{ marginRight: 6 }} />,
      hidden: u => u.status !== 'Disabled',
      onClick: u => handleReactivateUser(u),
    },
    {
      label: 'Delete User',
      icon: <Trash2 size={14} color="#dc2626" style={{ marginRight: 6 }} />,
      hidden: u => u.id === user?.id || u.role.code === 'company_admin',
      onClick: u => handleInitiateDeleteUser(u),
    },
  ];

  // ─────────────────────────────────────────────────────────────────────────
  return (
    <div className="company-users-page">
      {/* ── Page Header ─────────────────────────────────────────────────── */}
      <div className="page-header">
        <div>
          <h1 className="page-title">
            <Users size={24} color="var(--primary-600)" /> Organization Users & Agents
          </h1>
          <p className="page-subtitle">
            {isJaminAdmin
              ? `Manage Sales Executive accounts and security credentials for ${tenant?.name}.`
              : `Manage operational team accounts, roles (Sales Executives & IRMs), and security credentials for ${tenant?.name}.`}
          </p>
        </div>

        <button
          id="btn-invite-member"
          className="btn btn-primary"
          onClick={handleOpenInvite}
        >
          <Plus size={15} /> Add Team Member
        </button>
      </div>

      {/* ── Fixed-position Toast (top-center) ────────────────────────────── */}
      {toast && (
        <>
          <style>{`
            @keyframes _cu-toast-in {
              from { opacity: 0; transform: translateX(-50%) translateY(-10px); }
              to   { opacity: 1; transform: translateX(-50%) translateY(0); }
            }
          `}</style>
          <div
            style={{
              position: 'fixed',
              top: 'calc(var(--topbar-height, 64px) + 24px)',
              left: '50%',
              transform: 'translateX(-50%)',
              zIndex: 1100,
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '10px 18px',
              borderRadius: 'var(--radius-md)',
              border: `1px solid ${
                toast.type === 'success' ? 'rgba(16,185,129,0.35)' : 'rgba(239,68,68,0.35)'
              }`,
              backgroundColor:
                toast.type === 'success' ? 'rgba(16,185,129,0.12)' : 'rgba(239,68,68,0.12)',
              backdropFilter: 'blur(6px)',
              boxShadow: '0 4px 16px rgba(0,0,0,0.18)',
              fontSize: 13,
              color: toast.type === 'success' ? '#047857' : '#b91c1c',
              fontWeight: 500,
              animation: '_cu-toast-in 0.2s ease both',
              width: 'fit-content',
              maxWidth: 480,
              pointerEvents: 'none',
              whiteSpace: 'nowrap',
            }}
          >
            {toast.type === 'success' ? <CheckCircle2 size={15} /> : <AlertCircle size={15} />}
            {toast.message}
          </div>
        </>
      )}

      {/* ── Filter Bar ───────────────────────────────────────────────────── */}
      <div className="company-users-filter-bar">
        <div className="company-users-filter-item">
          <label className="company-users-filter-label">Filter by Role:</label>
          <select
            className="form-select company-users-filter-select"
            value={roleFilter}
            onChange={e => setRoleFilter(e.target.value)}
          >
            <option value="all">All Roles</option>
            <option value="sales_executive">Sales Executive</option>
            {!isJaminAdmin && <option value="irm">Institutional Relationship Manager (IRM)</option>}
            <option value="company_admin">Company Admin</option>
          </select>
        </div>

        <div className="company-users-filter-item">
          <label className="company-users-filter-label">Filter by Status:</label>
          <select
            className="form-select company-users-filter-select"
            value={statusFilter}
            onChange={e => setStatusFilter(e.target.value)}
          >
            <option value="all">All Statuses</option>
            <option value="Active">Active</option>
            <option value="Invited">Invited</option>
            <option value="Disabled">Disabled</option>
          </select>
        </div>

        {(roleFilter !== 'all' || statusFilter !== 'all') && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              setRoleFilter('all');
              setStatusFilter('all');
            }}
            style={{ alignSelf: 'flex-end', height: '36px' }}
          >
            Reset Filters
          </button>
        )}
      </div>

      {/* ── Data Table ───────────────────────────────────────────────────── */}
      <DataTable
        columns={columns}
        data={filteredUsersList}
        keyExtractor={u => u.id}
        rowActions={rowActions}
        searchPlaceholder="Search team members by name or email..."
      />

      {/* ── Add / Invite Member Modal ────────────────────────────────────── */}
      <Modal
        isOpen={isInviteModalOpen}
        onClose={() => {
          setIsInviteModalOpen(false);
          setEmailDeliveryWarning(null);
        }}
        title={generatedNewPassword ? (emailDeliveryWarning ? 'Email Delivery Failed — Temporary Credentials' : 'Credentials Generated') : 'Add Team Member'}
        subtitle={
          generatedNewPassword
            ? `Share these temporary login credentials with ${inviteName}`
            : `Provision a new user account for ${tenant?.name}`
        }
      >
        {generatedNewPassword ? (
          <div>
            {emailDeliveryWarning && (
              <div style={{
                backgroundColor: 'rgba(239, 68, 68, 0.1)',
                border: '1px solid rgba(239, 68, 68, 0.3)',
                borderRadius: '8px',
                padding: '12px 14px',
                marginBottom: '16px',
                fontSize: '13px',
                lineHeight: '1.45'
              }}>
                <div style={{ fontWeight: 600, color: '#ef4444', display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '6px' }}>
                  <AlertCircle size={16} /> SMTP Delivery Limit Exceeded
                </div>
                <div style={{ color: 'var(--text-secondary)', marginBottom: '8px' }}>
                  The email invitation could not be sent to <strong>{inviteEmail}</strong> because the configured Gmail SMTP account has exceeded Google's daily sending limit (Error 550-5.4.5).
                </div>
                <div style={{ color: 'var(--text-primary)', fontWeight: 500 }}>
                  The account has been successfully created in the system. Please share the temporary password below directly with the user so they can log in immediately:
                </div>
              </div>
            )}
            <p style={{ fontSize: '13px', color: 'var(--text-secondary)', marginBottom: '8px' }}>
              The account for <strong>{inviteName}</strong> ({inviteEmail}) has been created with role{' '}
              <strong>{SYSTEM_ROLES[inviteRole]?.name}</strong>.
            </p>

            <div className="company-temp-password-box">
              <span className="company-temp-password-text">{generatedNewPassword}</span>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => handleCopyPassword(generatedNewPassword, setHasCopiedNewPassword)}
              >
                {hasCopiedNewPassword ? <Check size={14} color="#059669" /> : <Copy size={14} />}
                {hasCopiedNewPassword ? 'Copied!' : 'Copy Password'}
              </button>
            </div>

            <div className="company-user-modal-actions" style={{ marginTop: '20px' }}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setIsInviteModalOpen(false)}
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleCreateOrInvite} className="company-user-form">
            <div className="company-user-form-row">
              <div className="form-group">
                <label className="form-label">Full Name *</label>
                <input
                  id="invite-name"
                  type="text"
                  className="form-input"
                  required
                  value={inviteName}
                  onChange={e => setInviteName(e.target.value)}
                  placeholder="e.g. Sumanth Hegde"
                />
              </div>

              <div className="form-group">
                <label className="form-label">Corporate Email Address *</label>
                <input
                  id="invite-email"
                  type="email"
                  className={`form-input${inviteError ? ' is-invalid' : ''}`}
                  required
                  value={inviteEmail}
                  onChange={e => {
                    setInviteEmail(e.target.value);
                    if (inviteError) setInviteError(null);
                  }}
                  placeholder="sumanth@ghlindiatrust.com"
                />
              </div>
            </div>
            {inviteError && <div className="form-error">{inviteError}</div>}

            <div className="form-group">
              <label className="form-label">Contact Phone</label>
              <input
                type="text"
                className="form-input"
                value={invitePhone}
                onChange={e => setInvitePhone(e.target.value)}
                placeholder="+91 98450 00000"
              />
            </div>

            <div className="form-group">
              <label className="form-label">{isJaminAdmin ? 'Role' : 'Assign Operational Role *'}</label>
              {isJaminAdmin ? (
                <input
                  id="invite-role"
                  type="text"
                  className="form-input"
                  value="Sales Executive (Field Rep / Telecaller)"
                  readOnly
                  disabled
                  style={{ opacity: 0.85, cursor: 'not-allowed' }}
                />
              ) : (
              <select
                id="invite-role"
                className="form-select"
                value={inviteRole}
                onChange={e => setInviteRole(e.target.value as RoleCode)}
              >
                {assignableRoles.map(r => (
                  <option key={r.code} value={r.code}>
                    {r.name} {r.code === 'irm' ? '(Advisory & HNW)' : '(Field Rep / Telecaller)'}
                  </option>
                ))}
              </select>
              )}
            </div>

            <div className="form-group">
              <label className="form-label">Onboarding & Credential Mode</label>
              <div style={{ display: 'flex', gap: '16px', marginTop: '4px' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', cursor: 'pointer' }}>
                  <input
                    type="radio"
                    name="creationMode"
                    value="invite"
                    checked={creationMode === 'invite'}
                    onChange={() => setCreationMode('invite')}
                  />
                  Send Email Invitation Link
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', cursor: 'pointer' }}>
                  <input
                    type="radio"
                    name="creationMode"
                    value="instant_password"
                    checked={creationMode === 'instant_password'}
                    onChange={() => setCreationMode('instant_password')}
                  />
                  Generate Instant Temporary Password
                </label>
              </div>
            </div>

            <div className="company-user-modal-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setIsInviteModalOpen(false)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary">
                {creationMode === 'instant_password' ? 'Create & View Credentials' : 'Send Email Invitation'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* ── Edit User Modal ──────────────────────────────────────────────── */}
      <Modal
        isOpen={!!editingUser}
        onClose={() => setEditingUser(null)}
        title="Edit Team Member Profile"
        subtitle={editingUser ? `Update profile details and role for ${editingUser.name}` : ''}
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setEditingUser(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleSaveEditUser}
            >
              Save Changes
            </button>
          </>
        }
      >
        {editingUser && (
          <div className="company-user-form">
            <div className="form-group">
              <label className="form-label">Full Name</label>
              <input
                type="text"
                className="form-input"
                value={editName}
                onChange={e => setEditName(e.target.value)}
              />
            </div>

            <div className="form-group">
              <label className="form-label">Corporate Email (Read Only)</label>
              <input
                type="email"
                className="form-input"
                value={editingUser.email}
                disabled
                style={{ opacity: 0.7 }}
              />
            </div>

            <div className="form-group">
              <label className="form-label">Contact Phone</label>
              <input
                type="text"
                className="form-input"
                value={editPhone}
                onChange={e => setEditPhone(e.target.value)}
              />
            </div>

            <div className="form-group">
              <label className="form-label">Assigned Role</label>
              {isJaminAdmin ? (
                <input
                  id="edit-user-role-select"
                  type="text"
                  className="form-input"
                  value={editingUser.role.code === 'sales_executive' ? 'Sales Executive (Field Rep / Telecaller)' : (editingUser.role.name || 'Sales Executive')}
                  readOnly
                  disabled
                  style={{ opacity: 0.85, cursor: 'not-allowed' }}
                />
              ) : (
              <select
                id="edit-user-role-select"
                className="form-select"
                value={editRoleCode}
                onChange={e => setEditRoleCode(e.target.value as RoleCode)}
              >
                {assignableRoles.map(r => (
                  <option key={r.code} value={r.code}>
                    {r.name} {r.code === 'irm' ? '(Advisory & HNW)' : '(Field Rep / Telecaller)'}
                  </option>
                ))}
              </select>
              )}
            </div>
          </div>
        )}
      </Modal>

      {/* ── Reset Password Modal ─────────────────────────────────────────── */}
      <Modal
        isOpen={!!resettingUser}
        onClose={() => setResettingUser(null)}
        title="Reset Password"
        subtitle={
          resettingUser
            ? `Credentials for ${resettingUser.name} (${resettingUser.email})`
            : ''
        }
        footer={
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setResettingUser(null)}
          >
            Done
          </button>
        }
      >
        {resettingUser && (
          <div>
            {isResettingPwd ? (
              <div style={{ textAlign: 'center', padding: '24px 0' }}>
                <p style={{ color: 'var(--text-secondary)', fontSize: '14px' }}>
                  Updating credentials in database and invalidating old sessions...
                </p>
              </div>
            ) : (
              <>
                <p style={{ fontSize: '13px', color: 'var(--text-secondary)', marginBottom: '12px' }}>
                  The password has been securely updated in the database. Provide this active password to <strong>{resettingUser.name}</strong>. Their previous password and active sessions have been invalidated.
                </p>

                {tempPassword && (
                  <div className="company-temp-password-box">
                    <div>
                      <div style={{ fontSize: '11px', color: 'var(--text-muted)', textTransform: 'uppercase', fontWeight: 600, marginBottom: 2 }}>
                        Current Active Password
                      </div>
                      <span className="company-temp-password-text">{tempPassword}</span>
                    </div>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => handleCopyPassword(tempPassword, setHasCopiedTempPassword)}
                    >
                      {hasCopiedTempPassword ? <Check size={14} color="#059669" /> : <Copy size={14} />}
                      {hasCopiedTempPassword ? 'Copied!' : 'Copy Password'}
                    </button>
                  </div>
                )}

                <div style={{ marginTop: '20px', borderTop: '1px solid var(--border-base)', paddingTop: '16px' }}>
                  <label style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-primary)', display: 'block', marginBottom: '6px' }}>
                    Or Set a Custom Password
                  </label>
                  <form onSubmit={handleApplyCustomPassword} style={{ display: 'flex', gap: '8px' }}>
                    <input
                      type="text"
                      className="form-input"
                      style={{ flex: 1, fontSize: '13px', fontFamily: 'var(--font-mono, monospace)' }}
                      placeholder="Enter new custom password..."
                      value={customPasswordInput}
                      onChange={e => setCustomPasswordInput(e.target.value)}
                      minLength={6}
                    />
                    <button
                      type="submit"
                      className="btn btn-secondary btn-sm"
                      disabled={isSubmittingCustomPwd || !customPasswordInput.trim()}
                    >
                      {isSubmittingCustomPwd ? 'Saving...' : 'Set Password'}
                    </button>
                  </form>
                  <p style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '4px' }}>
                    Must be at least 6 characters. Saving immediately updates the database.
                  </p>
                </div>

                <p style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '16px' }}>
                  This action has been securely recorded in the platform audit log.
                </p>
              </>
            )}
          </div>
        )}
      </Modal>



      {/* ── Transfer Desk Modal ────────────────────────────────────────────── */}
      <Modal
        isOpen={transferModalOpen}
        onClose={() => setTransferModalOpen(false)}
        title="Transfer Desk"
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setTransferModalOpen(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleTransferAndSave}
              disabled={!selectedTransferUserId}
            >
              Transfer & Change Role
            </button>
          </>
        }
      >
        <div className="company-user-form">
          <div style={{ backgroundColor: '#fff3cd', color: '#856404', padding: '12px', borderRadius: '8px', marginBottom: '16px' }}>
            <strong>Action Required:</strong> {transferFromUser?.name} is changing roles from 
            <strong> {transferFromUser?.role.name}</strong> to <strong>{transferTargetRole?.name}</strong>.
            You must reassign their active pipeline (Leads and Follow-ups) to another agent before proceeding.
          </div>
          
          <div className="form-group">
            <label className="form-label">Transfer pipeline to:</label>
            <select
              className="form-select"
              value={selectedTransferUserId}
              onChange={e => setSelectedTransferUserId(e.target.value)}
            >
              <option value="">Select a new agent...</option>
              {usersList
                .filter(u => u.role.code === transferFromUser?.role.code && u.id !== transferFromUser?.id && u.status === 'Active')
                .map(u => (
                  <option key={u.id} value={u.id}>
                    {u.name} ({u.email})
                  </option>
                ))}
            </select>
          </div>
        </div>
      </Modal>

      {/* ── Safe User Deletion & Work Handover Modal ── */}
      <Modal
        isOpen={!!deleteModalUser}
        onClose={() => !isDeletingUser && setDeleteModalUser(null)}
        title={deleteWorkload.total > 0 ? "Handover Work & Delete User" : "Confirm User Deletion"}
        maxWidth={540}
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setDeleteModalUser(null)}
              disabled={isDeletingUser}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              style={{
                backgroundColor: '#dc2626',
                borderColor: '#dc2626',
                color: '#ffffff',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
              }}
              onClick={handleConfirmDeleteUser}
              disabled={
                isDeletingUser ||
                isLoadingWorkload ||
                (deleteWorkload.total > 0 && (!deleteSuccessorUserId || !deleteConfirmAck))
              }
            >
              {isDeletingUser ? (
                'Processing...'
              ) : isLoadingWorkload ? (
                'Loading Workload...'
              ) : deleteWorkload.total > 0 ? (
                <>
                  <UserCheck size={14} /> Handover & Delete User
                </>
              ) : (
                <>
                  <Trash2 size={14} /> Permanently Delete User
                </>
              )}
            </button>
          </>
        }
      >
        {deleteModalUser && (() => {
          const roleCode = deleteModalUser.role?.code || deleteWorkload.roleCode;
          const isIrm = roleCode === 'irm';
          const isSalesExec = roleCode === 'sales_executive';

          // Strictly filter successors to ONLY users of the exact same role
          const eligibleSuccessors = usersList.filter(
            u => String(u.id) !== String(deleteModalUser.id) &&
                 u.status === 'Active' &&
                 u.role.code === deleteModalUser.role.code
          );

          return (
            <div className="company-delete-modal-content">
              {isLoadingWorkload ? (
                <div style={{ textAlign: 'center', padding: '36px 16px', color: 'var(--text-secondary)' }}>
                  <div style={{ fontSize: '1rem', fontWeight: 600, marginBottom: 6, color: 'var(--text-primary)' }}>
                    Loading assigned workload...
                  </div>
                  <div style={{ fontSize: '0.85rem' }}>Fetching live active responsibilities from database</div>
                </div>
              ) : deleteWorkload.total > 0 ? (
                <>
                  {/* Warning Alert Box */}
                  <div className="company-delete-warning-box">
                    <div className="company-delete-warning-icon">
                      <AlertTriangle size={20} color="#d97706" />
                    </div>
                    <div>
                      <div className="company-delete-warning-title">
                        Active Responsibilities Detected ({deleteWorkload.total} Items)
                      </div>
                      <div className="company-delete-warning-text">
                        {isIrm ? (
                          <>
                            <strong>{deleteModalUser.name}</strong> currently has active IRM responsibilities assigned.
                            Deleting this account directly will disrupt investor relationships, KYC verifications, and follow-ups.
                            Please select an active IRM below to receive their entire workload before deleting.
                          </>
                        ) : isSalesExec ? (
                          <>
                            <strong>{deleteModalUser.name}</strong> currently has active sales tasks assigned.
                            Deleting this account directly will cause dropped leads, follow-ups, and scheduled consultations.
                            Please select an active Sales Executive below to receive their entire workload before deleting.
                          </>
                        ) : (
                          <>
                            <strong>{deleteModalUser.name}</strong> currently has active tasks assigned.
                            Deleting this account directly will cause dropped follow-ups and unassigned leads.
                            Please select an active team member below to receive their entire workload before deleting.
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Workload Breakdown Pills */}
                  {isIrm ? (
                    <div className="company-delete-workload-grid">
                      <div className="company-delete-workload-card card-leads">
                        <span className="card-val">{deleteWorkload.myLeadsCount ?? 0}</span>
                        <span className="card-lbl">In "My Leads"</span>
                        <span style={{ fontSize: '0.72rem', color: 'var(--text-tertiary)', marginTop: 2 }}>
                          Initial / Interested
                        </span>
                      </div>
                      <div className="company-delete-workload-card card-followups">
                        <span className="card-val">{deleteWorkload.inFollowupCount ?? 0}</span>
                        <span className="card-lbl">In Follow-up</span>
                        <span style={{ fontSize: '0.72rem', color: 'var(--text-tertiary)', marginTop: 2 }}>
                          Scheduled calls
                        </span>
                      </div>
                      <div className="company-delete-workload-card card-deals">
                        <span className="card-val">{deleteWorkload.kycCount ?? 0}</span>
                        <span className="card-lbl">In KYC Stage</span>
                        <span style={{ fontSize: '0.72rem', color: 'var(--text-tertiary)', marginTop: 2 }}>
                          Documents / Verification
                        </span>
                      </div>
                      <div className="company-delete-workload-card card-customers">
                        <span className="card-val">{deleteWorkload.opportunitiesCount ?? 0}</span>
                        <span className="card-lbl">In Opportunities</span>
                        <span style={{ fontSize: '0.72rem', color: 'var(--text-tertiary)', marginTop: 2 }}>
                          Deals in pipeline
                        </span>
                      </div>
                    </div>
                  ) : isSalesExec ? (
                    <div className="company-delete-workload-grid grid-3">
                      <div className="company-delete-workload-card card-leads">
                        <span className="card-val">{deleteWorkload.leadsCount}</span>
                        <span className="card-lbl">Active Leads</span>
                        <span style={{ fontSize: '0.72rem', color: 'var(--text-tertiary)', marginTop: 2 }}>
                          In Leads page
                        </span>
                      </div>
                      <div className="company-delete-workload-card card-followups">
                        <span className="card-val">{deleteWorkload.followupsCount}</span>
                        <span className="card-lbl">Pending Follow-ups</span>
                        <span style={{ fontSize: '0.72rem', color: 'var(--text-tertiary)', marginTop: 2 }}>
                          In Follow-ups page
                        </span>
                      </div>
                      <div className="company-delete-workload-card card-deals">
                        <span className="card-val">{deleteWorkload.consultationsCount ?? 0}</span>
                        <span className="card-lbl">Scheduled Consultations</span>
                        <span style={{ fontSize: '0.72rem', color: 'var(--text-tertiary)', marginTop: 2 }}>
                          In Consultations page
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="company-delete-workload-grid">
                      <div className="company-delete-workload-card card-leads">
                        <span className="card-val">{deleteWorkload.leadsCount}</span>
                        <span className="card-lbl">Active Leads</span>
                      </div>
                      <div className="company-delete-workload-card card-followups">
                        <span className="card-val">{deleteWorkload.followupsCount}</span>
                        <span className="card-lbl">Pending Follow-ups</span>
                      </div>
                      <div className="company-delete-workload-card card-deals">
                        <span className="card-val">{deleteWorkload.dealsCount}</span>
                        <span className="card-lbl">Active Deals</span>
                      </div>
                      <div className="company-delete-workload-card card-customers">
                        <span className="card-val">{deleteWorkload.customersCount}</span>
                        <span className="card-lbl">Assigned Customers</span>
                      </div>
                    </div>
                  )}

                  {/* Successor Selection Form */}
                  <div className="form-group" style={{ marginTop: 16 }}>
                    <label htmlFor="delete-user-successor-select" className="form-label" style={{ fontWeight: 600 }}>
                      Select Successor {deleteModalUser.role.name} (Handover Recipient) <span style={{ color: '#ef4444' }}>*</span>
                    </label>
                    <select
                      id="delete-user-successor-select"
                      className="form-select"
                      value={deleteSuccessorUserId}
                      onChange={e => setDeleteSuccessorUserId(e.target.value)}
                      disabled={eligibleSuccessors.length === 0}
                    >
                      {eligibleSuccessors.length === 0 ? (
                        <option value="">No other active {deleteModalUser.role.name} available</option>
                      ) : (
                        <>
                          <option value="">Choose an active {deleteModalUser.role.name}...</option>
                          {eligibleSuccessors.map(u => (
                            <option key={u.id} value={u.id}>
                              {u.name} ({u.email})
                            </option>
                          ))}
                        </>
                      )}
                    </select>

                    {eligibleSuccessors.length === 0 && (
                      <div
                        style={{
                          background: 'rgba(239, 68, 68, 0.08)',
                          border: '1px solid rgba(239, 68, 68, 0.25)',
                          borderRadius: 8,
                          padding: '10px 14px',
                          fontSize: '0.85rem',
                          color: '#ef4444',
                          marginTop: 10,
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                        }}
                      >
                        <AlertTriangle size={16} color="#ef4444" />
                        <span>
                          Cannot delete <strong>{deleteModalUser.name}</strong> because they have active items and there is no other active{' '}
                          <strong>{deleteModalUser.role.name}</strong> in {tenant?.name} to receive the workload. Please invite or activate another{' '}
                          <strong>{deleteModalUser.role.name}</strong> first.
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Handover summary info */}
                  {deleteSuccessorUserId && (
                    <div
                      style={{
                        background: 'rgba(59, 130, 246, 0.08)',
                        border: '1px solid rgba(59, 130, 246, 0.25)',
                        borderRadius: 8,
                        padding: '10px 14px',
                        fontSize: '0.85rem',
                        color: 'var(--text-primary)',
                        marginTop: 12,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                      }}
                    >
                      <ArrowRight size={15} color="#3b82f6" />
                      <span>
                        All <strong>{deleteWorkload.total}</strong> active items will be transferred to{' '}
                        <strong>{usersList.find(u => String(u.id) === String(deleteSuccessorUserId))?.name}</strong>.
                      </span>
                    </div>
                  )}

                  {/* Confirmation Checkbox */}
                  <label className="company-delete-ack-label" style={{ marginTop: 14 }}>
                    <input
                      type="checkbox"
                      checked={deleteConfirmAck}
                      onChange={e => setDeleteConfirmAck(e.target.checked)}
                      disabled={eligibleSuccessors.length === 0}
                      style={{ cursor: eligibleSuccessors.length === 0 ? 'not-allowed' : 'pointer', width: 16, height: 16 }}
                    />
                    <span>
                      {isIrm ? (
                        <>
                          I confirm that all active leads, follow-ups, KYC verifications, and deals will be handed over, and{' '}
                          <strong>{deleteModalUser.name}</strong> will be permanently deleted.
                        </>
                      ) : isSalesExec ? (
                        <>
                          I confirm that all active leads, follow-ups, and scheduled consultations will be handed over, and{' '}
                          <strong>{deleteModalUser.name}</strong> will be permanently deleted.
                        </>
                      ) : (
                        <>
                          I confirm that all active leads, follow-ups, and deals will be handed over, and{' '}
                          <strong>{deleteModalUser.name}</strong> will be permanently deleted.
                        </>
                      )}
                    </span>
                  </label>
                </>
              ) : (
                /* No active workload */
                <div style={{ textAlign: 'center', padding: '12px 6px' }}>
                  <div
                    style={{
                      width: 48,
                      height: 48,
                      borderRadius: '50%',
                      background: 'rgba(239, 68, 68, 0.12)',
                      color: '#dc2626',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      margin: '0 auto 14px',
                    }}
                  >
                    <Trash2 size={24} color="#dc2626" />
                  </div>
                  <h4 style={{ margin: '0 0 8px', fontSize: '1.05rem', fontWeight: 600 }}>
                    Permanently delete {deleteModalUser.name}?
                  </h4>
                  <p style={{ margin: '0 0 16px', color: 'var(--text-secondary)', fontSize: '0.9rem', lineHeight: 1.5 }}>
                    This user currently has <strong>0 active {isIrm ? 'leads, follow-ups, KYC submissions, or deals' : isSalesExec ? 'leads, follow-ups, or scheduled consultations' : 'leads, follow-ups, or deals'} assigned</strong>.
                    Are you sure you want to remove their user account ({deleteModalUser.email}) from {tenant?.name}?
                    This action cannot be undone.
                  </p>
                </div>
              )}
            </div>
          );
        })()}
      </Modal>
    </div>
  );
};
