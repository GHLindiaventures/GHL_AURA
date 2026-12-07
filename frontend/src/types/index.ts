export type TenantSlug = string;

export interface Tenant {
  id: string;
  name: string;
  slug: TenantSlug;
  brandColor: string;
  logo?: string;
  tagline: string;
  enabledFeatures: string[];
  timezone: string;
  currency: string;
  businessHours: string;
  legalName?: string;
  companyCode?: string;
  industry?: string;
  businessType?: string;
  email?: string;
  phone?: string;
  website?: string;
  address?: string;
  city?: string;
  state?: string;
  country?: string;
  pincode?: string;
  defaultLanguage?: string;
  status?: 'Active' | 'Inactive' | 'Suspended';
  subscriptionPlan?: string;
  defaultRoutingStrategy?: string;
  leadSla?: number;
  callEnabled?: boolean;
  recordingEnabled?: boolean;
  transcriptionEnabled?: boolean;
  createdAt?: string;
  updatedAt?: string;
  organizationId?: string;
  organizationSlug?: string;
  parentTenantId?: string;
  parentId?: string;
  isOrganization?: boolean;
  companies?: Array<string | Tenant | { id: string; name?: string; slug?: string }>;
}

export type RoleCode = 'super_admin' | 'company_admin' | 'sales_executive' | 'irm' | string;

export interface Role {
  id: string;
  name: string;
  code: RoleCode;
  permissions: string[];
  description?: string;
  isSystemRole?: boolean;
  isActive?: boolean;
  usersCount?: number;
  permissionsCount?: number;
  createdBy?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface PermissionItem {
  key: string;
  label: string;
  description?: string;
}

export interface PermissionGroup {
  group: string;
  items: PermissionItem[];
}

export interface User {
  id: string;
  name: string;
  email: string;
  phone: string;
  role: Role;
  companyId?: string;
  companySlug?: TenantSlug;
  companyName?: string;
  organizationId?: string;
  organizationSlug?: string;
  organizationName?: string;
  status: 'Active' | 'Invited' | 'Disabled';
  lastLogin?: string;
  /** Set by the backend for root / system accounts that cannot be deleted or disabled. */
  isProtected?: boolean;
  mustChangePassword?: boolean;
  mustEnrollTwoFactor?: boolean;
  avatar?: string;
  employeeCode?: string;
  designation?: string;
  managerId?: string;
  departmentId?: string;
  teamId?: string;
  skills?: string[];
  languages?: string[];
  specializations?: string[];
  maxActiveLeads?: number;
  currentActiveLeads?: number;
  routingPriority?: number;
  availabilityStatus?: 'available' | 'busy' | 'offline' | 'break';
  workingHours?: { start: string; end: string; days: string[] };
  targetAum?: number;
  targetKyc?: number;
  extension?: string;
  certifications?: string[];
  maxActiveInvestors?: number;
  joinedAt?: string;
  createdAt?: string;
  updatedAt?: string;
  emailSent?: boolean;
  emailError?: string;
  temporaryPassword?: string;
  isCovered?: boolean;
}



export interface Lead {
  id: string;
  companyId: string;
  name: string;
  phone: string;
  email: string;
  location: string;
  source: string;
  status: 'New' | 'Contacted' | 'Qualified' | 'Proposal' | 'Negotiation' | 'Converted' | 'Lost' | 'Not Interested' | 'Junk' | 'Wrong Number' | 'Callback' | 'No Response' | 'Follow-up Required' | 'Interested' | 'Other' | 'Site Visit Scheduled' | 'Site Visit Completed' | 'Booking In Progress' | 'Follow-up Completed';
  priority: 'Low' | 'Medium' | 'High' | 'Urgent';
  assignedAgentId: string;
  assignedAgentName: string;
  assignedAgentRole?: string;
  assignedById?: string | number;
  assignedByName?: string;
  assignedSalesExecutiveId?: string;
  assignedSalesExecutiveName?: string;
  assignedSalesExecutiveAt?: string;
  transferredBySalesExecutiveName?: string;
  activeOwnerName?: string;
  activeOwnerRole?: string;
  isCovered?: boolean;
  coveredByName?: string;
  assignedIrmId?: string;
  assignedIrmName?: string;
  assignedIrmAt?: string;
  nextFollowupDate?: string;
  createdAt: string;
  notes: string;
  customFields: Record<string, any>;
  departmentId?: string;
  teamId?: string;
  queueId?: string;
  intent?: string;
  subIntent?: string;
  productId?: string;
  sourceType?: string;
  campaignId?: string;
  customerType?: string;
  assignmentStatus?: 'assigned' | 'unassigned' | 'queued' | 'escalated';
  assignmentReason?: string;
  assignedAt?: string;
  routingPriority?: number;
  preferredLanguage?: string;
  preferredContactTime?: string;
  lastContactedAt?: string;
  lastCallAt?: string;
  leadScore?: number;
  isDuplicate?: boolean;
  duplicateOf?: string;
  slaDueAt?: string;
  slaStatus?: 'on_track' | 'at_risk' | 'breached';
  createdBy?: string;
  updatedBy?: string;
  handoverId?: number;
  handedOverFromName?: string;
  handoverPlannedEnd?: string;
  originalOwnerId?: number;
  isReturnedFromHandover?: boolean;
  returnedFromCoveringUserName?: string;
  returnedAt?: string;
  updatedAt?: string;
  normalizedEmail?: string;
  targetDevelopment?: string;
  preferredVisitDate?: string;
  preferredTimeSlot?: string;
  anythingWeShouldKnow?: string;
  whatAreYouLookingFor?: string;
  budgetRange?: string;
  investmentCapacity?: string;
  assetClass?: string;
  horizon?: string;
  investorType?: string;
  readyToRegister?: string | boolean;
}

export interface Customer {
  id: string;
  companyId: string;
  name: string;
  phone: string;
  email: string;
  status: 'Active' | 'VIP' | 'Inactive' | 'Interested';
  assignedAgentId: string;
  assignedAgentName: string;
  location: string;
  lastContacted: string;
  openDealsCount: number;
  totalValue: number;
  createdAt: string;
  notes: string;
  customFields: Record<string, any>;
  departmentId?: string;
  teamId?: string;
  customerType?: string;
  intent?: string;
  preferredLanguage?: string;
  lastCallAt?: string;
  lastContactedAt?: string;
  createdBy?: string;
  updatedBy?: string;
  assignedIrmId?: string;
  assignedIrmName?: string;
  assignedIrmAt?: string;
  handoverId?: number;
  handedOverFromName?: string;
  handoverPlannedEnd?: string;
  originalOwnerId?: number;
  isReturnedFromHandover?: boolean;
  returnedFromCoveringUserName?: string;
  returnedAt?: string;
  assignedById?: string | number;
  assignedByName?: string;
  assignedSalesExecutiveId?: string;
  assignedSalesExecutiveName?: string;
  /** Set only for virtual Customer 360 entries built from an 'Interested' lead (not a row in the Customers table). */
  isLeadRecord?: boolean;
  sourceLeadId?: string;
}

export interface IrmProfile {
  id: string;
  name: string;
  experience: string;
  experienceYears: number;
  experienceLevel: 'Experienced' | 'Mid-Level' | 'Fresher';
  performance: number;
  status: 'Available' | 'Busy';
  email: string;
  phone: string;
}

export interface Deal {
  id: string;
  companyId: string;
  title: string;
  customerId: string;
  customerName: string;
  stage: string;
  value: number;
  expectedCloseDate: string;
  assignedAgentId: string;
  assignedAgentName: string;
  notes: string;
  lostReason?: string;
  createdAt: string;
  stageEnteredAt?: string;
  phone?: string;
  email?: string;
  priority?: 'High' | 'Medium' | 'Low';
  location?: string;
  preferredAssetClass?: string;
  investmentRange?: string; // e.g. "₹15 Cr – ₹25 Cr", display string shown in green
  investorType?: string;
  investmentRoute?: 'direct_aif' | 'debenture' | string;
  investmentAmountConfirmed?: boolean;
  customFields?: Record<string, any>;
  kycStatus?: string;
  kycId?: number;
  customerKycStatus?: string;
  verifiedBy?: string;
  verifiedAt?: string;
  remarks?: string;
  flaggedSections?: string[];
  handoverId?: number;
  handedOverFromName?: string;
  handoverPlannedEnd?: string;
  originalOwnerId?: number;
  nextFollowupDate?: string;
  isReturnedFromHandover?: boolean;
  returnedFromCoveringUserName?: string;
  returnedAt?: string;
}

export interface DealActivity {
  id: string;
  dealId: string;
  companyId: string;
  type: 'note' | 'call' | 'whatsapp' | 'meeting' | 'stage_change';
  text: string;
  fromStage?: string; // for stage_change entries
  toStage?: string;   // for stage_change entries
  loggedByName: string;
  loggedByRole: string; // e.g. "IRM"
  timestamp: string;
}

export type CallDisposition =
  | 'Interested'
  | 'Not Interested'
  | 'Follow-up Required'
  | 'Call Back'
  | 'Wrong Number'
  | 'Converted'
  | 'No Response'
  | 'Contacted'
  | 'Other'
  | 'Ready for KYC'
  | 'Skipped'
  | (string & {});

export interface CallRecord {
  id: string;
  companyId: string;
  contactName: string;
  contactPhone: string;
  direction: 'inbound' | 'outbound';
  duration: number; // in seconds
  agentId: string;
  agentName: string;
  agentRole?: string;
  callerType?: 'Agent' | 'IRM';
  connectVia?: 'Connect via Agent' | 'Connect via IRM';
  disposition: CallDisposition;
  leadStatusAtCall?: string;
  timestamp: string;
  recordingUrl?: string;
  transcription?: string;
  notes?: string;
  reason?: string;
  callModule?: string;
  module?: string;
  isFromOther?: boolean;
  providerCallId?: string;
  twilioCallSid?: string;
  contactId?: string;
  leadId?: string;
  customerId?: string;
  investorId?: string;
  departmentId?: string;
  teamId?: string;
  queueId?: string;
  routingAttemptId?: string;
  answeredAt?: string;
  endedAt?: string;
  ringDuration?: number;
  hangupReason?: string;
  transferCount?: number;
  transferredFrom?: string;
  transferredTo?: string;
  recordingConsent?: boolean;
  recordingStatus?: 'pending' | 'completed' | 'failed';
  callStatus?: 'completed' | 'missed' | 'abandoned' | 'transferred';
  source?: string;
}

export interface IrmOtherRecord {
  callId: number;
  customerId?: number;
  leadId?: number;
  contactName: string;
  contactPhone: string;
  contactEmail?: string;
  callModule: string;
  moduleDisplayName: string;
  disposition: string;
  reason: string;
  agentId: number;
  agentName: string;
  companyId: number;
  companyName: string;
  lastCallAt: string;
  duration: number;
}

export interface Followup {
  id: string;
  companyId: string;
  contactId: string;
  contactName: string;
  contactPhone: string;
  contactEmail?: string;
  email?: string;
  contactType: 'lead' | 'customer' | 'investor';
  scheduledAt: string;
  /** When the follow-up was created (set by the server). */
  createdAt?: string;
  priority: 'Low' | 'Medium' | 'High';
  status: 'Pending' | 'Completed' | 'Cancelled';
  notes: string;
  assignedAgentId: string;
  assignedAgentName: string;
  assignedToName?: string;
  assignedRole?: string;
  assignedById?: string | number;
  assignedByName?: string;
  followupType?: 'call' | 'meeting' | 'email' | 'whatsapp';
  scheduledDate?: string;
  scheduledTime?: string;
  createdBy?: string;
  completedAt?: string;
  relatedCallId?: string;
  statusReason?: string;
  handoverId?: number;
  handedOverFromName?: string;
  handoverPlannedEnd?: string;
  originalOwnerId?: number;
  isReturnedFromHandover?: boolean;
  returnedFromCoveringUserName?: string;
  returnedAt?: string;
  leadId?: string;
  customerId?: string;
  investorId?: string;
  customFields?: Record<string, any>;
}

export interface PropertyProject {
  id: string;
  name: string;
  location: string;
  status: 'Upcoming' | 'Active' | 'Sold Out';
  totalPlots: number;
  availablePlots: number;
  holdPlots: number;
  soldPlots: number;
  description: string;
  priceRange: string;
}

export interface Plot {
  id: string;
  projectId: string;
  projectName: string;
  plotNumber: string;
  sizeSqft: number;
  pricePerSqft: number;
  totalPrice: number;
  status: 'Available' | 'Hold' | 'Sold';
  dimension?: string;
  facing?: string;
  heldByCustomerId?: string | number;
  holdByCustomer?: string;
  holdByAgent?: string;
  holdExpiry?: string;
}

export * from '../constants/siteVisit';

export interface SiteVisit {
  id: string;
  companyId: string;
  customerId?: string;
  customerName?: string;
  customerPhone?: string;
  projectId?: string;
  projectName?: string;
  developmentName?: string;
  plotId?: string;
  plotNumber?: string;
  /** Every plot on the visit (a customer can see several); plotId/plotNumber describe the first. */
  plots?: Array<{ plotId: string; plotNumber: string }>;
  scheduledAt?: string;
  scheduledDate?: string;
  scheduledTimeSlot?: string;
  assignedAgentId?: string;
  assignedAgentName?: string;
  /** Who assigned the follow-up to the agent above (same user when they took it themselves). */
  assignedById?: string;
  assignedByName?: string;
  customerEmail?: string;
  /** Who last set the status / remarks (shown to the agent who assigned the follow-up). */
  statusUpdatedById?: string;
  statusUpdatedByName?: string;
  statusUpdatedAt?: string;
  /** The agent who attended the visit (defaults to the assigned agent until a different one is recorded). */
  attendedById?: string;
  attendedByName?: string;
  attendedByRecorded?: boolean;
  /** Whether the signed-in user may change this visit's status, remarks and attendance (assigned agent or admin). */
  canUpdateStatus?: boolean;
  status: 'Requested' | 'Pending' | 'Scheduled' | 'Confirmed' | 'Completed' | 'Rescheduled' | 'Cancelled' | 'No-show' | string;
  outcomeNotes?: string;
  visitorNote?: string;
  contactType?: 'lead' | 'customer';
  leadId?: string;
  leadName?: string;
  leadPhone?: string;
  notes?: string;
  createdAt?: string;
}

/** One entry of a site visit's timeline (assignment, reassignment, status change, attendance, reschedule). */
export interface SiteVisitHistoryEntry {
  id: number;
  siteVisitId: number;
  eventType: 'Created' | 'Assigned' | 'Reassigned' | 'StatusChanged' | 'AttendedBy' | 'Rescheduled' | string;
  description: string;
  fromAgentName?: string;
  toAgentName?: string;
  fromStatus?: string;
  toStatus?: string;
  actorName?: string;
  createdAt: string;
}

export interface PlotHoldEvent {
  id: number;
  eventType: string;
  description: string;
  oldExpiresAt?: string;
  newExpiresAt?: string;
  actorName?: string;
  createdAt: string;
}

/** One hold a plot has had, with its payment and timeline. */
export interface PlotHold {
  id: number;
  plotId: number;
  leadId?: number;
  customerId?: number;
  customerName: string;
  customerPhone: string;
  agentId?: number;
  agentName?: string;
  holdStartAt: string;
  expiresAt: string;
  extensionCount: number;
  reason?: string;
  amount: number;
  paymentMode?: string;
  paymentReference?: string;
  paymentDate?: string;
  paymentProofUrl?: string;
  paymentStatus: 'None' | 'Pending Verification' | 'Verified' | 'Rejected' | string;
  confirmed: boolean;
  verifiedByName?: string;
  verifiedAt?: string;
  verificationNotes?: string;
  status: 'Active' | 'Released' | 'Expired' | 'Converted' | string;
  closedAt?: string;
  closedByName?: string;
  events: PlotHoldEvent[];
}

export interface PlaceHoldPayload {
  customerName: string;
  customerPhone: string;
  heldByLeadId?: number | string;
  heldByCustomerId?: number | string;
  /** Exact expiry (ISO, UTC). */
  expiresAt: string;
  amountPaid?: number;
  paymentMode?: string;
  paymentReference?: string;
  paymentDate?: string;
  notes?: string;
  /** Admin only: the agent responsible for the hold. */
  holdByAgentId?: number | string;
}

export interface Booking {
  id: string;
  bookingId?: string;
  companyId: string;
  customerId?: string;
  leadId?: string;
  customerName: string;
  customerPhone: string;
  projectId?: string;
  projectName: string;
  plotId?: string;
  plotNumber?: string;
  plotArea?: string | number;
  bookingDate?: string;
  bookingAmount?: number;
  tokenAmount?: number;
  tokenAmountPaid?: number;
  totalAmount: number;
  balanceAmount?: number;
  tokenPaidDate?: string;
  paymentMode?: string;
  paymentStatus?: string;
  status: 'Pending' | 'Confirmed' | 'Cancelled' | 'Token Paid' | 'Agreement Signed' | 'Registration Completed' | string;
  agentId?: string;
  agentName?: string;
  assignedAgentId?: string;
  assignedAgentName?: string;
  paymentTerms?: string;
  notes?: string;
  createdAt?: string;
  verifiedReceipts?: number;
}

export interface Investor {
  id: string;
  companyId: string;
  name: string;
  phone: string;
  email: string;
  status: 'Lead' | 'Active Investor' | 'HNW Investor' | 'Inactive';
  investmentCapacity: string;
  preferredAssetClass: string;
  assignedAgentId: string;
  assignedAgentName: string;
  referralSource?: string;
  createdAt: string;
  notes: string;
  committedAUM?: string;
  investmentMandate?: string;
  riskTolerance?: 'Conservative' | 'Moderate' | 'Aggressive';
  handoverId?: number;
  handedOverFromName?: string;
  handoverPlannedEnd?: string;
  originalOwnerId?: number;
  assignedIrmId?: string;
  assignedIrmName?: string;
  assignedIrmAt?: string;
}

export interface Consultation {
  id: string;
  companyId: string;
  investorId: string;
  investorName: string;
  investorPhone: string;
  scheduledAt: string;
  consultantId: string;
  consultantName: string;
  status: 'Scheduled' | 'Completed' | 'Rescheduled' | 'Cancelled' | 'No-show';
  agenda: string;
  outcomeNotes?: string;
  referredByAgentName?: string;
  handoverId?: number;
  handedOverFromName?: string;
  handoverPlannedEnd?: string;
  originalOwnerId?: number;
}

export interface InvestmentOpportunity {
  id: string;
  companyId: string;
  title: string;
  investorId: string;
  investorName: string;
  stage: 'Enquiry' | 'Contacted' | 'Consultation' | 'Qualified' | 'Opportunity' | 'Committed' | 'Closed Won' | 'Closed Lost';
  targetAmount: number;
  committedAmount: number;
  assignedAgentName: string;
  assignedAgentId?: string | number;
  expectedCloseDate: string;
  notes: string;
  handoverId?: number;
  handedOverFromName?: string;
  handoverPlannedEnd?: string;
  originalOwnerId?: number;
}

export interface AuditLog {
  id: string;
  timestamp: string;
  actorName: string;
  actorEmail: string;
  action: string;
  entityType: string;
  entityId: string;
  entityName?: string;
  companyId?: string;
  companyName?: string;
  details: string;
  ipAddress?: string;
  userAgent?: string;
  beforeValue?: Record<string, any>;
  afterValue?: Record<string, any>;
  module?: string;
  status?: 'success' | 'failure';
}

export interface NotificationItem {
  id: string;
  type: 'lead' | 'call' | 'followup' | 'site_visit' | 'visit' | 'booking' | 'system' | 'alert' | 'broadcast';
  title: string;
  message: string;
  timestamp: string;
  read: boolean;
  link?: string;
  companyId?: string;
  companySlug?: string;
  targetUserId?: string; // 'all' or specific user ID
  targetUserName?: string;
  targetRole?: string; // 'all' | 'sales_executive' | 'irm' | etc.
  createdById?: string;
  createdByName?: string;
  priority?: 'normal' | 'important' | 'urgent';
  createdAt?: string;
}

export interface DocumentItem {
  id: string;
  name: string;
  size: string;
  type: string;
  uploadedBy: string;
  uploadedAt: string;
  category: string;
  entityType?: 'lead' | 'customer' | 'investor' | 'booking' | 'consultation' | 'company' | 'platform';
  entityId?: string;
  fileUrl?: string;
  targetAudience?: 'all_users' | 'admin_only' | string;
  isPlatformShared?: boolean;
  description?: string;
  targetTenantName?: string;
}

export interface Department {
  id: string;
  companyId: string;
  name?: string;
  code?: string;
  description?: string;
  headUserId?: string;
  status?: 'active' | 'inactive' | string;
  createdAt?: string;
  updatedAt?: string;
}

export interface Team {
  id: string;
  companyId: string;
  departmentId?: string;
  name?: string;
  teamLeadId?: string;
  memberIds?: string[];
  skills?: string[];
  languages?: string[];
  queueId?: string;
  maxCapacity?: number;
  status?: 'active' | 'inactive' | string;
}

export interface Queue {
  id: string;
  companyId: string;
  departmentId?: string;
  teamId?: string;
  name?: string;
  routingStrategy?: string;
  priority?: number;
  maxWaitSeconds?: number;
  fallbackTeamId?: string;
  fallbackUserId?: string;
  status?: 'active' | 'inactive' | string;
}

export interface RoutingRule {
  id: string;
  companyId: string;
  name?: string;
  priority?: number;
  enabled?: boolean;
  source?: string;
  intent?: string;
  subIntent?: string;
  productId?: string;
  customerType?: string;
  leadPriority?: string;
  language?: string;
  departmentId?: string;
  teamId?: string;
  queueId?: string;
  requiredSkills?: string[];
  routingStrategy?: string;
  maxRingSeconds?: number;
  maxAttempts?: number;
  fallbackQueueId?: string;
  fallbackUserId?: string;
  businessHoursOnly?: boolean;
  afterHoursAction?: string;
  slaMinutes?: number;
}

export interface LeadAssignment {
  id: string;
  companyId: string;
  leadId?: string;
  fromAgentId?: string;
  toAgentId?: string;
  routingRuleId?: string;
  reason?: string;
  assignedBy?: string;
  assignedAt?: string;
  acceptedAt?: string;
  rejectedAt?: string;
  status?: string;
}

export interface AgentPresence {
  id?: string;
  userId?: string;
  companyId: string;
  status?: 'available' | 'busy' | 'offline' | 'break' | string;
  currentCallId?: string;
  lastHeartbeat?: string;
  availableSince?: string;
}

export interface RoutingAttempt {
  id: string;
  companyId: string;
  callId?: string;
  leadId?: string;
  queueId?: string;
  candidateAgentId?: string;
  attemptNumber?: number;
  startedAt?: string;
  endedAt?: string;
  result?: string;
  failureReason?: string;
}

export interface CustomFieldDefinition {
  id: string;
  companyId: string;
  module?: string;
  fieldKey?: string;
  label?: string;
  fieldType?: string;
  required?: boolean;
  options?: string[];
  defaultValue?: any;
  validation?: string | Record<string, any>;
  displayOrder?: number;
  active?: boolean;
}

export interface ProductService {
  id: string;
  companyId: string;
  name?: string;
  code?: string;
  category?: string;
  subcategory?: string;
  description?: string;
  departmentId?: string;
  teamId?: string;
  priceRange?: string;
  requiredSkills?: string[];
  status?: 'active' | 'inactive' | string;
}

// ── Chat Types ─────────────────────────────────────────────────────────────
export interface ChatReaction {
  emoji: string;
  userId: string;
  userName: string;
}

export type FileCategory = 'PDF' | 'Image' | 'Document' | 'Spreadsheet' | 'Other';
export type FilePermission = 'read_only' | 'view_download' | 'view_edit';

export interface ChatAttachment {
  id: string;
  name: string;
  size: number;
  type: string;
  category?: FileCategory;
  permission?: FilePermission;
  dataUrl: string;
}

export interface ChatMessage {
  id: string;
  conversationId: string;
  senderId: string;
  senderName: string;
  content: string;
  isDeleted: boolean;
  isEdited: boolean;
  createdAt: string;
  updatedAt: string;
  reactions: ChatReaction[];
  attachments?: ChatAttachment[];
}

export interface ChatMember {
  id: string;
  name: string;
  email?: string;
  roleCode: string;
  roleName: string;
  companyId: string;
  avatarUrl?: string;
  status: 'online' | 'offline' | 'busy';
}

export interface ChatConversation {
  id: string;
  companyId: string;
  type: 'dm' | 'group';
  name?: string;
  memberIds: string[];
  members: ChatMember[];
  lastMessage?: Pick<ChatMessage, 'content' | 'senderName' | 'isDeleted'>;
  unreadCount: number;
  createdAt: string;
  updatedAt: string;
  isPinned?: boolean;
  isMuted?: boolean;
}

export interface ChatSettings {
  general?: {
    theme: 'default' | 'dark' | 'high_contrast';
    language: string;
    turnOffAnimations: boolean;
    outOfOfficeReply: boolean;
    outOfOfficeMessage: string;
    autoStartApp?: boolean;
    openInBackground?: boolean;
    onCloseKeepRunning?: boolean;
    gpuHardwareAcceleration?: boolean;
    registerAsDefaultChatApp?: boolean;
    keyboardLanguage?: string;
  };
  accounts?: {
    activeTenant?: string;
  };
  privacy: {
    readReceipts: boolean;
    typingIndicator: boolean;
    whoCanDm: 'everyone' | 'team' | 'managers_admins';
    priorityAccess?: string[];
    blockedContacts?: string[];
    participateInSurveys?: boolean;
  };
  notifications: {
    desktopPush: boolean;
    sound: boolean;
    mentionOnly: boolean;
    showPreview?: boolean;
    notificationStyle?: 'teams' | 'windows';
    missedActivityEmails?: 'hourly' | 'daily' | 'asap' | 'off';
    chatsAndChannels?: 'banner_feed' | 'feed_only' | 'off';
    meetingsAndCalls?: 'banner' | 'off';
  };
  captions?: {
    autoIdentifyMe?: boolean;
    spokenLanguage?: string;
    autoStartTranscription?: boolean;
  };
  files?: {
    fileOpenPreference?: 'teams' | 'desktop' | 'browser';
    downloadLocation?: string;
    alwaysAskWhereToSave?: boolean;
  };
  calls?: {
    defaultMic?: string;
    defaultCamera?: string;
    defaultSpeaker?: string;
    noiseSuppression?: 'auto' | 'high' | 'low' | 'off';
    secondaryRinger?: string;
    cameraOffOnJoin?: boolean;
    autoAnswer?: boolean;
    callAnsweringRules?: 'ring_me' | 'forward';
    forwardTo?: 'voicemail' | 'delegates';
    ringDurationBeforeRedirect?: number;
    ringtone?: string;
  };
  appPermissions?: {
    media?: boolean;
    location?: boolean;
    notifications?: boolean;
    externalLinks?: boolean;
    midiDevices?: boolean;
  };
  accessibility?: {
    signLanguageView?: boolean;
    alwaysShowMeetingControls?: boolean;
    highContrast?: boolean;
  };
  adminGovernance?: {
    retentionDays: number; // 0 for forever
    fileRetentionDays?: number;
    whoCanCreateGroups: 'everyone' | 'managers_admins';
  };
}

// ============================================================================
// Super Admin Platform Types
// ============================================================================

export interface SubscriptionPackage {
  id: string;
  name: string;
  code: string;
  description: string;
  tier: 'Starter' | 'Growth' | 'Enterprise';
  priceMonthly: number;
  currency: string;
  maxUsers: number;
  maxStorageGb: number;
  features: string[];
  isPopular?: boolean;
  isActive: boolean;
  enrolledTenantsCount?: number;
  createdAt: string;
  updatedAt?: string;
}

export interface TenantDidMapping {
  id: string;
  phoneNumber: string;
  tenantId: string;
  tenantName: string;
  tenantSlug: string;
  routingStrategy: 'Round-Robin' | 'Skill/Priority' | 'Least-Busy Rep' | 'Direct Extension';
  queueName: string;
  enableRecording: boolean;
  enableAiWhisper: boolean;
  status: 'Online' | 'Offline' | 'Reserved';
  channelsCount: number;
  allocatedAt: string;
  notes?: string;
}

export interface PlatformCarrierSettings {
  primaryCarrier: string;
  secondaryCarrier: string;
  sipRealm: string;
  webrtcGatewayUrl: string;
  recordingRetentionDays: number;
  maxConcurrentChannels: number;
  emergencyRoutingEnabled: boolean;
  whisperAiModel: string;
  accountSid?: string;
  authTokenMasked?: string;
  authToken?: string;
  primaryGatewayHost?: string;
  failoverGatewayHost?: string;
  status?: string;
  lastTestedAt?: string;
  testStatus?: 'Success' | 'Degraded' | 'Offline';
  primaryTrunkHealth?: 'online' | 'degraded' | 'offline';
  failoverTrunkHealth?: 'online' | 'degraded' | 'offline';
  speechToTextHealth?: 'online' | 'degraded' | 'offline';
}


export interface SystemDiagnostics {
  apiStatus: 'Healthy' | 'Degraded' | 'Down';
  apiLatencyMs: number;
  dbPoolActive: number;
  dbPoolMax: number;
  dbLatencyMs: number;
  memoryUsedMb: number;
  memoryLimitMb: number;
  storageUsedGb: number;
  storageLimitGb: number;
  storageFreeGb?: number;
  activeSessions: number;
  activeWebSockets: number;
  telephonyDropRate: number;
  systemUptimePercentage: number;
  lastBackupAt: string;
  trunkStatus?: string;
  trunkTestStatus?: string;
  trunkLastTestedAt?: string;
  databaseConnected?: boolean;
  serverTimeUtc?: string;
  totalUsers?: number;
  activeUsers?: number;
  totalTenants?: number;
  totalCalls?: number;
  failedCalls?: number;
  totalAuditLogs?: number;
  serverHost?: string;
  osDescription?: string;
  frameworkDescription?: string;
  processUptime?: string;
  processStartTimeUtc?: string;
}

export interface SystemHealthCheckItem {
  name: string;
  component: string;
  status: 'Healthy' | 'Degraded' | 'Unhealthy' | 'Not Configured';
  latencyMs: number;
  message: string;
  details: Record<string, any>;
  checkedAt: string;
}

export interface SystemHealthReport {
  overallStatus: 'Healthy' | 'Degraded' | 'Unhealthy';
  healthyCount: number;
  degradedCount: number;
  unhealthyCount: number;
  checks: SystemHealthCheckItem[];
  generatedAt: string;
}

export interface GlobalConfig {
  platformName: string;
  supportEmail: string;
  defaultTimezone: string;
  sessionTimeoutMinutes: number;
  maxUploadSizeMb: number;
  enforceMfa: boolean;
  tokenExpirationMinutes: number;
  passwordMinLength: number;
  recordingRetentionDays: number;
  smtpHost: string;
  smtpPort: number;
  smtpEnableSsl: boolean;
  smtpSenderEmail: string;
  smtpSenderName: string;
  databaseEngine: string;
  lastUpdatedAt?: string;
  lastUpdatedBy?: string;
}



export interface BroadcastAnnouncement {
  id: string;
  title: string;
  message: string;
  priority: 'info' | 'warning' | 'critical';
  targetAudience: 'all' | 'tenant_admins' | 'sales_reps';
  targetTenantId?: string; // null or 'all' for all tenants
  isActive: boolean;
  createdAt: string;
  createdBy: string;
  expiresAt?: string;
}

export interface PlatformMetrics {
  totalTenants: number;
  activeTenants: number;
  onboardingTenants: number;
  suspendedTenants: number;
  totalUsers: number;
  activeUsers: number;
  superAdminCount?: number;
  companyAdminCount?: number;
  salesExecutiveCount?: number;
  irmCount?: number;
  totalCalls?: number;
  callsToday: number;
  callsConnected: number;
  totalLeads: number;
  currentMonthLeads?: number;
  previousMonthLeads?: number;
  totalPipelineValue: number;
  totalCustomers: number;
  systemHealthScore: number;
}

export * from './kanban';

// ── Speech AI Vocabulary Tuning ─────────────────────────────────────────────
export interface SpeechKeywordBoost {
  term: string;
  category: 'Land Metric' | 'Documentation' | 'Financial' | 'Location' | 'Legal' | string;
  boostWeight: number; // 1.0 - 5.0
}

export interface PhoneticSubstitution {
  spokenPattern: string;
  normalizedTarget: string;
}

export interface SpeechVocabulary {
  id: string;
  key: string;
  name: string;
  language: string;
  languageCode: string;
  engine: string;
  description: string;
  isActive: boolean;
  keywords: SpeechKeywordBoost[];
  phoneticSubstitutions: PhoneticSubstitution[];
  createdAt: string;
  updatedAt: string;
}

export interface SimulateSpeechResult {
  rawTranscript: string;
  normalizedTranscript: string;
  boostedTermsMatched: string[];
  substitutionsApplied: string[];
  acousticConfidenceGainPercent: number;
  processingLatencyMs: number;
  engineUsed: string;
}

// ── Platform Instant Database Backups ───────────────────────────────────────
export interface BackupSnapshot {
  id: string;
  filename: string;
  fileName?: string;
  description: string;
  createdBy: string;
  createdAt: string;
  fileSizeBytes: number;
  formattedSize: string;
  totalTables: number;
  totalRecordsCount: number;
  recordCount?: number;
  checksumSha256: string;
  sha256Checksum?: string;
  status: string;
  tableCounts: Record<string, number>;
}

// ── Platform Support & Technical Incident Helpdesk ──────────────────────────
export interface TicketTimelineEvent {
  id: string;
  authorName: string;
  authorEmail: string;
  message: string;
  type: 'note' | 'status_change' | 'priority_change' | 'system_alert' | string;
  createdAt: string;
}

export interface PlatformTicket {
  id: string;
  ticketNumber: string;
  title: string;
  description: string;
  category: string;
  priority: 'low' | 'medium' | 'high' | 'critical';
  status: 'open' | 'in_progress' | 'escalated' | 'resolved' | 'closed';
  tenantId?: number;
  tenantName?: string;
  tenantSlug?: string;
  reportedByName: string;
  reportedByEmail: string;
  assignedToName?: string;
  assignedToEmail?: string;
  resolutionNotes?: string;
  resolvedAt?: string;
  createdAt: string;
  updatedAt: string;
  timeline: TicketTimelineEvent[];
}

// ── Enterprise Super Admin Types ────────────────────────────────────────────
export interface ServerLogEntry {
  id: string;
  timestamp: string;
  level: string;
  method: string;
  path: string;
  requestPath?: string;
  message: string;
  stackTrace?: string;
  source?: string;
  exceptionType?: string;
  ipAddress?: string;
  statusCode?: number;
}

export interface TableSize {
  tableName: string;
  recordCount: number;
  rowCount?: number;
  sizeFormatted: string;
  totalSize?: string;
  dataSize?: string;
  indexSize?: string;
  sizeBytes: number;
}

export interface DatabaseRadar {
  activeConnections: number;
  idleConnections: number;
  totalConnections: number;
  maxPoolSize: number;
  poolUtilizationPercent: number;
  databaseEngine: string;
  databaseName: string;
  status: string;
  blockedQueriesCount: number;
  idleInTransaction?: number;
  totalDatabaseSize?: string;
  tableSizes: TableSize[];
  checkedAt: string;
}

export interface BackgroundJobStatus {
  id: string;
  name: string;
  description: string;
  schedule: string;
  status: 'Running' | 'Idle' | 'Failed' | string;
  lastRunAt?: string;
  nextRunAt?: string;
  lastDurationMs: number;
  durationMs?: number;
  totalRunsCount: number;
  processedItemsCount: number;
  itemsProcessedLastRun?: number;
  lastError?: string;
  canTriggerManually: boolean;
}

export interface EmergencyLockdownStatus {
  isActive: boolean;
  reason?: string;
  initiatedBy?: string;
  initiatedAt?: string;
  revokedSessionsCount?: number;
}

// ── Platform Cross-Tenant Leads ──────────────────────────────────────────
export interface PlatformLead {
  id: number;
  tenantId: number;
  tenantName: string;
  name: string;
  phone?: string;
  email?: string;
  status: string;
  priority: string;
  assignedAgentName?: string;
  source?: string;
  location?: string;
  createdAt?: string;
}

export interface TenantLeadCount {
  tenantId: number;
  tenantName: string;
  count: number;
}

export interface PlatformLeadSummary {
  total: number;
  newLeads: number;
  interestedLeads: number;
  convertedLeads: number;
  notInterestedLeads: number;
  thisMonthLeads: number;
  lastMonthLeads: number;
  byTenant: TenantLeadCount[];
}

export interface PlatformLeadsResponse {
  items: PlatformLead[];
  totalCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
  summary: PlatformLeadSummary;
}

