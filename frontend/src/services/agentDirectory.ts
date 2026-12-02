import { Lead } from '../types';
import { apiClient } from './apiClient';
import { adminUserService } from './adminUserService';
import { storageService } from './storageService';

/**
 * An agent an admin can assign leads to.
 *  - id    : string used by the UI (real DB user id, or "mock-<n>" fallback)
 *  - dbId  : numeric DB user id. Only set for REAL users; if missing, the
 *            assignment is kept locally only (we never send fake ids to the DB).
 */
export interface AssignableAgent {
  id: string;
  name: string;
  dbId?: number;
  roleCode?: string;
  disabled?: boolean;
  onLeave?: boolean;
  disabledReason?: string;
}

export interface AgentDirectory {
  agents: AssignableAgent[];
  /** user ids that belong to admins/managers (a lead "owned" by them is still UNASSIGNED) */
  adminIds: Set<string>;
  fromApi: boolean;
}

const NON_AGENT_ROLE = /admin|manager|irm|relationship/i;

export type AssignableRole = 'sales_executive' | 'irm';

/** Loads real sales-executive (default) or IRM users from the backend (no mock fallback). */
export async function loadAgentDirectory(
  companyId?: string,
  currentUserId?: string,
  role: AssignableRole = 'sales_executive',
): Promise<AgentDirectory> {
  const adminIds = new Set<string>();
  if (currentUserId) adminIds.add(String(currentUserId));

  try {
    const res = await apiClient.get<any>('/ghl/agents', role === 'irm' ? { role: 'irm' } : undefined);
    if (res.success && res.data) {
      const agents: AssignableAgent[] = res.data
        // 1.1: Exclude on-leave and covered (disabled) agents from all assignment flows
        .filter((u: any) => !u.disabled && !u.onLeave)
        // An IRM list must contain IRMs only. A server that does not know the role filter yet (older build) answers
        // with sales executives and no roleCode, which must never be shown as IRMs.
        .filter((u: any) => role !== 'irm' || u.roleCode === 'irm')
        .map((u: any) => ({
          id: String(u.userId || u.id),
          name: u.name,
          dbId: Number(u.userId || u.id),
          roleCode: u.roleCode,
          disabled: false,
          onLeave: false,
        }));
      return { agents, adminIds, fromApi: true };
    }
  } catch (err) {
    console.warn('[agentDirectory] Could not load agents from API:', err);
  }

  // The browser cache only knows sales executives, so it is not a fallback for IRMs.
  if (role === 'irm') return { agents: [], adminIds, fromApi: true };

  try {
    const realAgents = storageService.getAgents(companyId).map((a: any) => ({
      id: String(a.id),
      name: a.name,
      dbId: isNaN(Number(a.id)) ? undefined : Number(a.id),
    }));
    if (realAgents.length > 0) {
      return { agents: realAgents, adminIds, fromApi: true };
    }
  } catch {}

  return { agents: [], adminIds, fromApi: true };
}

/**
 * A lead is "assigned" only when it belongs to a sales agent.
 * Leads that are empty, or still owned by the admin who created them, are UNASSIGNED.
 */
export function isLeadAssigned(lead: Lead, adminIds: Set<string>): boolean {
  const agentId = lead.assignedAgentId != null ? String(lead.assignedAgentId).trim() : '';
  if (!agentId || agentId === '0') return false;
  return !adminIds.has(agentId);
}

