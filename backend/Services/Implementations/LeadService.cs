using System.Collections.Concurrent;
using System.Text.Json;
using backend.Helpers;
using backend.Authentication.Interfaces;
using backend.Data;
using backend.DTOs.Common;
using backend.DTOs.Leads;
using backend.Models.Entities;
using backend.Models.Enums;
using backend.Services.Interfaces;
using Microsoft.EntityFrameworkCore;

namespace backend.Services.Implementations;

public class LeadService : ILeadService
{
    private readonly ApplicationDbContext _context;
    private readonly ICurrentUserService _currentUser;
    private readonly IIrmOtherService _otherService;
    private static readonly ConcurrentDictionary<string, SemaphoreSlim> _leadCreationLocks = new();
    private static readonly ConcurrentDictionary<int, DateTime> _lastReconciliationTimes = new();

    private readonly backend.Services.Interfaces.ICompanyClock _clock;

    public LeadService(
        ApplicationDbContext context, 
        ICurrentUserService currentUser, 
        backend.Services.Interfaces.ICompanyClock clock,
        IIrmOtherService? otherService = null)
    {
        _context = context;
        _currentUser = currentUser;
        _clock = clock;
        _otherService = otherService ?? new IrmOtherService(context);
    }

    public LeadService(
        ApplicationDbContext context, 
        ICurrentUserService currentUser, 
        IIrmOtherService? otherService = null)
        : this(context, currentUser, new backend.Services.Implementations.CompanyClock(), otherService)
    {
    }

    private static readonly string[] ExcludedStatuses = { "Not Interested", "Junk", "Wrong Number", "Converted" };

    public static string? NormalizePhone(string? phone)
    {
        if (string.IsNullOrWhiteSpace(phone)) return null;
        var digits = new string(phone.Where(char.IsDigit).ToArray());
        if (digits.Length >= 10) return digits[^10..];
        if (digits.Length >= 7) return digits;
        return null;
    }

    public static string? NormalizeEmail(string? email)
    {
        if (string.IsNullOrWhiteSpace(email)) return null;
        var clean = email.Trim().ToLowerInvariant();
        return string.IsNullOrEmpty(clean) ? null : clean;
    }

    private async Task<(string Name, string Email, string RoleTitle)> GetActorInfoAsync(int? userId, CancellationToken ct = default)
    {
        if (!userId.HasValue || userId.Value <= 0)
        {
            var fallbackRole = _currentUser.Role ?? "User";
            var rTitle = fallbackRole == "sales_executive" ? "Sales Executive" : (fallbackRole == "irm" ? "IRM" : (fallbackRole == "company_admin" || fallbackRole == "super_admin" ? "Admin" : fallbackRole));
            return (_currentUser.Email ?? "System User", _currentUser.Email ?? "system@ghl.com", rTitle);
        }

        var user = await _context.Users.Include(u => u.Role).AsNoTracking().FirstOrDefaultAsync(u => u.Id == userId.Value, ct);
        if (user != null)
        {
            var roleCode = user.Role?.Code?.ToLowerInvariant() ?? _currentUser.Role?.ToLowerInvariant() ?? "user";
            var roleTitle = roleCode switch
            {
                "sales_executive" => "Sales Executive",
                "irm" => "IRM",
                "company_admin" => "Company Admin",
                "super_admin" => "Super Admin",
                "admin" or "ghl_admin" => "Admin",
                _ => user.Role?.Name ?? "User"
            };
            return (user.Name, user.Email, roleTitle);
        }

        return (_currentUser.Email ?? $"User #{userId.Value}", _currentUser.Email ?? "user@ghl.com", "User");
    }

    private IQueryable<Lead> GetScopedLeadsQuery(LeadFilterDto? filter = null)
    {
        var role = (_currentUser.Role ?? string.Empty).ToLowerInvariant();
        var agentId = _currentUser.UserId;
        var companyId = _currentUser.CompanyId;

        // Do not trust tenant/company ID supplied by the browser when authenticated claims determine it
        int? effectiveCompanyId = (companyId.HasValue && companyId.Value > 0)
            ? companyId.Value
            : (role == "super_admin" ? (filter?.CompanyId ?? (filter?.CompanySlug == "jamin" || filter?.CompanySlug == "2" ? 2 : 1)) : null);

        var query = _context.Leads.AsNoTracking()
            .Include(l => l.AssignedAgent)
                .ThenInclude(u => u!.Role)
            .Include(l => l.AssignedBy)
            .Include(l => l.OriginalOwner)
            .Include(l => l.Handover)
            .AsQueryable();

        if (role == "super_admin")
        {
            if (effectiveCompanyId.HasValue)
                query = query.Where(l => l.CompanyId == effectiveCompanyId.Value);
            return query;
        }

        if (effectiveCompanyId.HasValue)
        {
            query = query.Where(l => l.CompanyId == effectiveCompanyId.Value);
        }

        if (role == "irm" && agentId.HasValue)
        {
            var irmIdStr = agentId.Value.ToString();
            // In IRM My Leads, show leads assigned to this IRM
            query = query.Where(l => l.AssignedAgentId == agentId.Value ||
                                      (l.CustomFieldsJson != null &&
                                       (l.CustomFieldsJson.Contains($"\"assignedIrmId\":\"{irmIdStr}\"") ||
                                        l.CustomFieldsJson.Contains($"\"assignedIrmId\":{irmIdStr}"))));
        }
        else if (role == "sales_executive" && agentId.HasValue)
        {
            // Jamin: an agent sees only the leads the admin (or they themselves) assigned to them.
            if (backend.Services.Implementations.Jamin.JaminLeadRules.IsJamin(effectiveCompanyId))
                query = query.Where(l => l.AssignedAgentId == agentId.Value);
            else
                query = query.Where(l => l.AssignedAgentId == agentId.Value || l.AssignedById == agentId.Value);
        }

        return query;
    }

    private async Task<Lead?> FindScopedLeadAsync(int id, CancellationToken ct)
    {
        var role = _currentUser.Role;
        var agentId = _currentUser.UserId;
        var companyId = _currentUser.CompanyId;

        var query = _context.Leads.Include(l => l.AssignedAgent).Include(l => l.AssignedBy).Where(l => l.Id == id);

        if (role == "super_admin")
        {
            return await query.FirstOrDefaultAsync(ct);
        }

        if (companyId.HasValue)
        {
            query = query.Where(l => l.CompanyId == companyId.Value);
        }

        // Standard sales executives can access leads assigned to them or assigned/qualified by them.
        // IRMs and admins can access and update leads within their company.
        if (role == "sales_executive" && agentId.HasValue)
        {
            if (backend.Services.Implementations.Jamin.JaminLeadRules.IsJamin(companyId))
                query = query.Where(l => l.AssignedAgentId == agentId.Value);
            else
                query = query.Where(l => l.AssignedAgentId == agentId.Value || l.AssignedById == agentId.Value);
        }

        return await query.FirstOrDefaultAsync(ct);
    }

    private async Task ReconcileLeadsWithProgressedKycsAndDealsAsync(int companyId, CancellationToken ct)
    {
        try
        {
            if (_lastReconciliationTimes.TryGetValue(companyId, out var lastRun) && DateTime.UtcNow - lastRun < TimeSpan.FromSeconds(60))
                return;
            _lastReconciliationTimes[companyId] = DateTime.UtcNow;
            var candidateLeads = await _context.Leads
                .Where(l => l.CompanyId == companyId && l.Status != "Converted")
                .ToListAsync(ct);

            if (candidateLeads.Count == 0) return;

            var kycs = await _context.InvestorKycs
                .AsNoTracking()
                .Where(k => k.CompanyId == companyId)
                .ToListAsync(ct);

            var investors = await _context.Investors
                .AsNoTracking()
                .Where(i => i.CompanyId == companyId)
                .ToListAsync(ct);

            var deals = await _context.GhlDeals
                .AsNoTracking()
                .Where(d => d.CompanyId == companyId)
                .ToListAsync(ct);

            bool changed = false;
            foreach (var l in candidateLeads)
            {
                var pDigits = NormalizePhone(l.Phone);
                var emailNorm = NormalizeEmail(l.Email);

                // A lead only follows a KYC / investor / deal that is the SAME PERSON: same phone or same e-mail.
                // Matching on the name alone moved brand-new leads to "KYC In Progress" just because an unrelated
                // investor happened to have the same name.

                // 1. Match KYC
                var matchKyc = kycs.FirstOrDefault(k =>
                {
                    if (pDigits != null && NormalizePhone(k.Phone) == pDigits) return true;
                    if (emailNorm != null && NormalizeEmail(k.Email) == emailNorm) return true;
                    return false;
                });

                // 2. Match Investor
                var matchInv = investors.FirstOrDefault(i =>
                {
                    if (pDigits != null && NormalizePhone(i.Phone) == pDigits) return true;
                    if (emailNorm != null && NormalizeEmail(i.Email) == emailNorm) return true;
                    return false;
                });

                // 3. Match Deal: through the KYC of this same person (a deal's customer id is a Customer id, not a lead id)
                var matchDeal = matchKyc == null
                    ? null
                    : deals.FirstOrDefault(d => d.KycId.HasValue && d.KycId.Value == matchKyc.Id);

                string? targetStatus = null;

                if (matchDeal != null)
                {
                    var dStage = (matchDeal.Stage ?? string.Empty).Trim().ToLowerInvariant();
                    if (dStage == "converted" || dStage == "won")
                    {
                        targetStatus = "Converted";
                    }
                    else if (dStage == "investment_opportunity" || dStage == "opportunity" || dStage == "term_sheet" || dStage == "committed")
                    {
                        targetStatus = "In Opportunity";
                    }
                    else if (dStage == "qualified_investor" || dStage == "qualified")
                    {
                        targetStatus = "KYC In Progress";
                    }
                }
                else if (matchKyc != null)
                {
                    if (matchKyc.Status == KycStatus.Approved)
                    {
                        targetStatus = "Converted";
                    }
                    else
                    {
                        targetStatus = "KYC In Progress";
                    }
                }
                else if (matchInv != null)
                {
                    if (matchInv.Status == InvestorStatus.ActiveInvestor || matchInv.Status == InvestorStatus.HnwInvestor)
                    {
                        targetStatus = "Converted";
                    }
                    else if (matchKyc != null)
                    {
                        targetStatus = "KYC In Progress";
                    }
                }

                if (!string.IsNullOrWhiteSpace(targetStatus) && l.Status != targetStatus)
                {
                    l.Status = targetStatus;
                    l.UpdatedAt = DateTime.UtcNow;
                    changed = true;
                }
            }

            if (changed)
            {
                await _context.SaveChangesAsync(ct);
            }
        }
        catch (Exception ex)
        {
            Console.WriteLine($"[ReconcileLeadsWithProgressedKycsAndDealsAsync] Error: {ex.Message}");
        }
    }

    public async Task<ApiResponse<PagedResult<LeadResponseDto>>> GetActiveLeadsAsync(LeadFilterDto filter, CancellationToken ct = default)
    {
        var companyId = _currentUser.RequireCompanyId();
        await ReconcileLeadsWithProgressedKycsAndDealsAsync(companyId, ct);

        var query = GetScopedLeadsQuery(filter);

        if (_currentUser.Role == "company_admin" || _currentUser.Role == "super_admin")
        {
            if (string.Equals(filter.Assignment, "unassigned", StringComparison.OrdinalIgnoreCase))
            {
                query = query.Where(l => 
                    (l.AssignedAgentId == null || l.AssignedAgent!.Role.Code == "company_admin" || l.AssignedAgent!.Role.Code == "super_admin") &&
                    (l.CustomFieldsJson == null || (!l.CustomFieldsJson.Contains("\"assignedIrmId\"") && !l.CustomFieldsJson.Contains("\"assignedIrmName\""))));
            }
            else if (string.Equals(filter.Assignment, "assigned", StringComparison.OrdinalIgnoreCase))
            {
                query = query.Where(l => 
                    (l.AssignedAgentId != null && l.AssignedAgent!.Role.Code != "company_admin" && l.AssignedAgent!.Role.Code != "super_admin") ||
                    (l.CustomFieldsJson != null && (l.CustomFieldsJson.Contains("\"assignedIrmId\"") || l.CustomFieldsJson.Contains("\"assignedIrmName\""))));
            }
        }

        if (string.Equals(filter.Status, "all", StringComparison.OrdinalIgnoreCase))
        {
            // All leads
        }
        else if (!string.IsNullOrWhiteSpace(filter.Status))
        {
            query = query.Where(l => l.Status == filter.Status);
        }
        else
        {
            query = query.Where(l => l.Status != "Not Interested" && l.Status != "Junk" && l.Status != "Wrong Number" && l.Status != "Follow-up Required" && l.Status != "Converted");
        }

        // Search
        if (!string.IsNullOrWhiteSpace(filter.Search))
        {
            var search = filter.Search.Trim().ToLower();
            query = query.Where(l =>
                l.Name.ToLower().Contains(search) ||
                l.Phone.Contains(search) ||
                l.Email.ToLower().Contains(search) ||
                l.Location.ToLower().Contains(search));
        }

        // Priority filter
        if (!string.IsNullOrWhiteSpace(filter.Priority) && !filter.Priority.Equals("All", StringComparison.OrdinalIgnoreCase))
        {
            query = query.Where(l => l.Priority == filter.Priority);
        }

        // companyId is already declared at method start
        var otherMatcher = await _otherService.GetOtherMatcherAsync(companyId, "my_leads", ct);

        // Sorting
        var isAsc = string.Equals(filter.SortOrder, "asc", StringComparison.OrdinalIgnoreCase);
        query = (filter.SortBy?.ToLower()) switch
        {
            "name" => isAsc ? query.OrderBy(l => l.Name) : query.OrderByDescending(l => l.Name),
            "status" => isAsc ? query.OrderBy(l => l.Status) : query.OrderByDescending(l => l.Status),
            "priority" => isAsc ? query.OrderBy(l => l.Priority) : query.OrderByDescending(l => l.Priority),
            _ => isAsc ? query.OrderBy(l => l.CreatedAt) : query.OrderByDescending(l => l.CreatedAt),
        };

        var entities = await query.ToListAsync(ct);

        if (otherMatcher.HasAnyOther)
        {
            entities = entities
                .Where(l => !otherMatcher.IsInOther(l.Phone, null, l.Id, null))
                .ToList();
        }

        var totalCount = entities.Count;
        var page = Math.Max(1, filter.Page);
        var pageSize = Math.Clamp(filter.PageSize, 1, 1000);

        var paged = entities
            .Skip((page - 1) * pageSize)
            .Take(pageSize)
            .ToList();

        var leadIds = paged.Select(l => l.Id).ToList();
        var histories = await _context.LeadAssignmentHistories
            .AsNoTracking()
            .Include(h => h.FromAgent).ThenInclude(u => u!.Role)
            .Include(h => h.ToAgent).ThenInclude(u => u!.Role)
            .Include(h => h.AssignedBy).ThenInclude(u => u!.Role)
            .Where(h => leadIds.Contains(h.LeadId))
            .OrderBy(h => h.AssignedAt)
            .ToListAsync(ct);

        var historiesByLead = histories.GroupBy(h => h.LeadId).ToDictionary(g => g.Key, g => g.ToList());

        var leadCompanyId = paged.FirstOrDefault()?.CompanyId ?? companyId;
        var activeHandovers = await _context.WorkHandovers
            .AsNoTracking()
            .Include(wh => wh.CoveringUser)
            .Where(wh => wh.CompanyId == leadCompanyId && wh.Status == "active")
            .ToListAsync(ct);

        var handoversByOriginalUser = activeHandovers
            .GroupBy(wh => wh.OriginalUserId)
            .ToDictionary(g => g.Key, g => g.First());

        var returnedLeadItems = await _context.WorkHandoverItems
            .AsNoTracking()
            .Include(whi => whi.Handover).ThenInclude(wh => wh!.CoveringUser)
            .Where(whi => whi.EntityType == "Lead" && leadIds.Contains(whi.EntityId) && whi.ReturnOutcome == "returned")
            .OrderByDescending(whi => whi.ReturnedAt)
            .ToListAsync(ct);

        var returnedByLead = returnedLeadItems
            .GroupBy(i => i.EntityId)
            .ToDictionary(g => g.Key, g => g.First());

        var items = paged.Select(lead => MapToDtoEnriched(lead, historiesByLead, handoversByOriginalUser, returnedByLead)).ToList();

        return ApiResponse<PagedResult<LeadResponseDto>>.SuccessResult(
            PagedResult<LeadResponseDto>.Create(items, totalCount, page, pageSize),
            "Active leads retrieved successfully.");
    }

    public async Task<ApiResponse<LeadResponseDto>> GetLeadByIdAsync(int id, CancellationToken ct = default)
    {
        var lead = await FindScopedLeadAsync(id, ct);
        if (lead == null)
            return ApiResponse<LeadResponseDto>.FailureResult("Lead not found or access denied.");

        return ApiResponse<LeadResponseDto>.SuccessResult(MapToDto(lead));
    }

    public async Task<ApiResponse<LeadResponseDto>> CreateLeadAsync(CreateLeadDto dto, CancellationToken ct = default)
    {
        var role = _currentUser.Role;

        int companyId;
        if (role == "super_admin")
        {
            if (dto.CompanyId.HasValue) companyId = dto.CompanyId.Value;
            else if (_currentUser.CompanyId.HasValue) companyId = _currentUser.CompanyId.Value;
            else return ApiResponse<LeadResponseDto>.FailureResult("Company ID is required.");
        }
        else
        {
            if (!_currentUser.CompanyId.HasValue)
                return ApiResponse<LeadResponseDto>.FailureResult("User is not associated with a company.");
            companyId = _currentUser.CompanyId.Value;
        }

        // S3: Validate the caller has a user identity before writing anything.
        var callerId = _currentUser.UserId;
        if (callerId == null)
            return ApiResponse<LeadResponseDto>.FailureResult("User not authenticated.");

        int? targetAgentId = null;
        DateTime? assignedAt = null;

        if (role == "sales_executive" || role == "irm")
        {
            targetAgentId = callerId;
            assignedAt = DateTime.UtcNow;
        }
        else if (role == "company_admin" || role == "super_admin")
        {
            if (dto.AssignedAgentId.HasValue && dto.AssignedAgentId.Value > 0)
            {
                // S3: Use company-aware clock, not DateTime.UtcNow, to avoid
                // midnight-UTC vs IST boundary incorrectly allowing on-leave agents.
                var today = await _clock.GetCompanyTodayAsync(companyId, ct);

                var targetUser = await _context.Users.Include(u => u.Role).FirstOrDefaultAsync(u => u.Id == dto.AssignedAgentId.Value && u.CompanyId == companyId, ct);
                if (targetUser != null && targetUser.Role?.Code == "sales_executive" && targetUser.Status == UserStatus.Active)
                {
                    var isOnLeave = await _context.LeaveRequests.AnyAsync(lr => lr.UserId == targetUser.Id && lr.Status == "Approved" && lr.StartDate <= today && lr.EndDate >= today, ct);
                    // S3: Match GhlLeadAssignmentController's handover check (scoped to same company).
                    var isCovered = await _context.WorkHandovers.AnyAsync(wh => wh.OriginalUserId == targetUser.Id && wh.CompanyId == companyId && wh.Status == "active", ct);

                    if (!isOnLeave && !isCovered)
                    {
                        targetAgentId = targetUser.Id;
                        assignedAt = DateTime.UtcNow;
                    }
                }
            }
        }


        // Build Custom Fields Dictionary for GHL
        var customFields = dto.AdditionalCustomFields ?? new Dictionary<string, string>();
        
        var cap = OptionalFieldNormalizer.Normalize(dto.InvestmentCapacity);
        if (cap != null) customFields["investmentCapacity"] = cap;

        var rawAsset = dto.AssetClass ?? dto.PreferredAssetClass;
        var rawPref = dto.PreferredAssetClass ?? dto.AssetClass;
        var normAsset = OptionalFieldNormalizer.Normalize(rawAsset);
        var normPref = OptionalFieldNormalizer.Normalize(rawPref);
        
        if (normAsset != null) customFields["assetClass"] = normAsset;
        if (normPref != null) customFields["preferredAssetClass"] = normPref;

        if (!string.IsNullOrWhiteSpace(dto.Horizon)) customFields["horizon"] = dto.Horizon;
        if (!string.IsNullOrWhiteSpace(dto.InvestmentAmount)) customFields["investmentAmount"] = dto.InvestmentAmount.Trim();

        if (dto.AssignedIrmId.HasValue) customFields["assignedIrmId"] = dto.AssignedIrmId.Value.ToString();
        if (dto.AssignedIrmName != null) customFields["assignedIrmName"] = dto.AssignedIrmName.Trim();
        if (dto.AssignedIrmAt != null) customFields["assignedIrmAt"] = dto.AssignedIrmAt.Trim();
        else if (dto.AssignedIrmId.HasValue || dto.AssignedIrmName != null)
        {
            if (!customFields.ContainsKey("assignedIrmAt"))
                customFields["assignedIrmAt"] = DateTime.UtcNow.ToString("o");
        }

        // Canonical Customer Duplicate Check: check normalized phone (last 10 digits) and normalized email
        var normPhone = NormalizePhone(dto.Phone);
        var normEmail = NormalizeEmail(dto.Email);
        var hasIdentifier = normPhone != null || normEmail != null;

        // Concurrency lock to prevent race conditions when two simultaneous requests create the same contact
        var lockKey = hasIdentifier ? $"{companyId}:{normPhone ?? normEmail}" : null;
        SemaphoreSlim? semaphore = null;
        if (lockKey != null)
        {
            semaphore = _leadCreationLocks.GetOrAdd(lockKey, _ => new SemaphoreSlim(1, 1));
            await semaphore.WaitAsync(ct);
        }

        try
        {
            Lead? existingLead = null;
            Customer? existingCustomer = null;
            Followup? matchingPendingFollowup = null;
            List<Followup> companyFollowups = new();
            InvestorKyc? matchingKyc = null;
            GhlDeal? matchingKycDeal = null;
            List<GhlDeal> companyDeals = new();

            if (hasIdentifier)
            {
                var companyLeads = await _context.Leads
                    .Include(l => l.AssignedAgent)
                    .Where(l => l.CompanyId == companyId && !l.IsDuplicate)
                    .ToListAsync(ct);

                existingLead = companyLeads.FirstOrDefault(l =>
                {
                    var lPhone = NormalizePhone(l.NormalizedPhone) ?? NormalizePhone(l.Phone);
                    if (normPhone != null && lPhone != null && lPhone == normPhone) return true;

                    var lEmail = NormalizeEmail(l.NormalizedEmail) ?? NormalizeEmail(l.Email);
                    if (normEmail != null && lEmail != null && lEmail == normEmail) return true;

                    return false;
                });

                var companyCustomers = await _context.Customers
                    .Include(c => c.AssignedAgent)
                    .Where(c => c.CompanyId == companyId && !c.IsDuplicate)
                    .ToListAsync(ct);

                existingCustomer = companyCustomers.FirstOrDefault(c =>
                {
                    var cPhone = NormalizePhone(c.NormalizedPhone) ?? NormalizePhone(c.Phone);
                    if (normPhone != null && cPhone != null && cPhone == normPhone) return true;

                    var cEmail = NormalizeEmail(c.NormalizedEmail) ?? NormalizeEmail(c.Email);
                    if (normEmail != null && cEmail != null && cEmail == normEmail) return true;

                    return false;
                });

                companyFollowups = await _context.Followups
                    .Include(f => f.AssignedAgent)
                    .Where(f => f.CompanyId == companyId && f.Status == FollowupStatus.Pending)
                    .ToListAsync(ct);

                matchingPendingFollowup = companyFollowups.FirstOrDefault(f =>
                {
                    var fPhone = NormalizePhone(f.ContactPhone);
                    if (normPhone != null && fPhone != null && fPhone == normPhone) return true;

                    if (existingLead != null && f.ContactType == "lead" && f.ContactId == existingLead.Id.ToString()) return true;
                    if (existingCustomer != null && f.ContactType == "customer" && f.ContactId == existingCustomer.Id.ToString()) return true;

                    return false;
                });

                // Fetch tenant-scoped KYC records
                var companyKycs = await _context.InvestorKycs
                    .Include(k => k.Irm)
                    .Where(k => k.CompanyId == companyId)
                    .ToListAsync(ct);

                matchingKyc = companyKycs.FirstOrDefault(k =>
                {
                    var kPhone = NormalizePhone(k.Phone);
                    if (normPhone != null && kPhone != null && kPhone == normPhone) return true;
                    var kEmail = NormalizeEmail(k.Email);
                    if (normEmail != null && kEmail != null && kEmail == normEmail) return true;
                    return false;
                });

                // Fetch tenant-scoped deals
                companyDeals = await _context.GhlDeals
                    .Include(d => d.AssignedAgent)
                    .Include(d => d.Customer)
                    .Where(d => d.CompanyId == companyId)
                    .ToListAsync(ct);

                matchingKycDeal = companyDeals.FirstOrDefault(d =>
                {
                    var isKycStage = d.Stage == "qualified_investor" || d.KycId != null || !string.IsNullOrWhiteSpace(d.KycStatus);
                    if (!isKycStage) return false;

                    if (existingCustomer != null && d.CustomerId == existingCustomer.Id) return true;
                    if (existingLead != null && d.CustomerId == existingLead.Id) return true;

                    if (d.Customer != null)
                    {
                        if (normPhone != null && d.Customer.NormalizedPhone == normPhone) return true;
                        if (normEmail != null && d.Customer.NormalizedEmail == normEmail) return true;
                    }

                    return false;
                });

                // IRM pipeline cards merged into GhlDeals
            }

            // 1. Authoritative Stage Detection: Check if contact is currently in KYC
            var isLeadInKyc = existingLead != null && (
                existingLead.Status == "Qualified" ||
                (existingLead.CustomFieldsJson != null && existingLead.CustomFieldsJson.Contains("\"movedToKycAt\""))
            );

            var isContactInKyc = matchingKyc != null || matchingKycDeal != null || isLeadInKyc;

            if (isContactInKyc)
            {
                // Synchronize stale lead status if it was previously set to Follow-up Required
                if (existingLead != null && existingLead.Status == "Follow-up Required")
                {
                    existingLead.Status = "Qualified";
                    existingLead.UpdatedAt = DateTime.UtcNow;
                    await _context.SaveChangesAsync(ct);
                }

                var contactName = matchingKyc?.InvestorName
                    ?? matchingKycDeal?.CustomerName
                    ?? existingCustomer?.Name
                    ?? existingLead?.Name
                    ?? dto.Name;

                var assignedAgentName = matchingKyc?.Irm?.Name
                    ?? matchingKycDeal?.AssignedAgent?.Name
                    ?? existingCustomer?.AssignedAgent?.Name
                    ?? existingLead?.AssignedAgent?.Name
                    ?? "an assigned agent";

                var assignedAgentId = matchingKyc?.IrmId
                    ?? matchingKycDeal?.AssignedAgentId
                    ?? existingCustomer?.AssignedAgentId
                    ?? existingLead?.AssignedAgentId
                    ?? 0;

                var contactType = existingCustomer != null ? "customer" : "lead";
                var contactId = existingCustomer != null
                    ? existingCustomer.Id.ToString()
                    : (existingLead?.Id.ToString() ?? matchingKycDeal?.CustomerId?.ToString() ?? matchingKyc?.InvestorId.ToString() ?? "");
                var contactPhone = existingCustomer?.Phone ?? existingLead?.Phone ?? matchingKyc?.Phone ?? matchingKycDeal?.Customer?.Phone ?? dto.Phone;
                var contactEmail = existingCustomer?.Email ?? existingLead?.Email ?? matchingKyc?.Email ?? matchingKycDeal?.Customer?.Email ?? dto.Email ?? string.Empty;

                var kycId = matchingKyc?.Id.ToString() ?? matchingKycDeal?.KycId?.ToString() ?? "";
                var dealId = matchingKycDeal?.Id.ToString() ?? "";

                var failureMsg = $"Customer \"{contactName}\" already exists in KYC Onboarding (assigned to {assignedAgentName}).";
                var failureErrors = new List<string>
                {
                    "DUPLICATE_IN_KYC",
                    "STAGE:KYC",
                    $"CONTACT_ID:{contactId}",
                    $"CONTACT_TYPE:{contactType}",
                    $"CONTACT_NAME:{contactName}",
                    $"CONTACT_PHONE:{contactPhone}",
                    $"CONTACT_EMAIL:{contactEmail}",
                    $"ASSIGNED_AGENT:{assignedAgentName}",
                    $"ASSIGNED_AGENT_ID:{assignedAgentId}",
                    $"KYC_ID:{kycId}",
                    $"DEAL_ID:{dealId}"
                };

                var failResult = ApiResponse<LeadResponseDto>.FailureResult(failureMsg, failureErrors);
                if (existingLead != null)
                {
                    failResult.Data = MapToDto(existingLead);
                }
                return failResult;
            }

            // 2. Authoritative Stage Detection: Check if contact is genuinely in Follow-up
            // (Do not infer stage merely because a follow-up task exists for an investor/customer in another stage)
            var matchingFollowupDeal = companyDeals.FirstOrDefault(d =>
            {
                if (d.Stage != "followup") return false;
                if (existingCustomer != null && d.CustomerId == existingCustomer.Id) return true;
                if (existingLead != null && d.CustomerId == existingLead.Id) return true;
                if (d.Customer != null)
                {
                    if (normPhone != null && d.Customer.NormalizedPhone == normPhone) return true;
                    if (normEmail != null && d.Customer.NormalizedEmail == normEmail) return true;
                }
                return false;
            });

            var isLeadInFollowup = existingLead != null && (
                existingLead.Status == "Follow-up Required" ||
                (matchingPendingFollowup != null && matchingPendingFollowup.ContactType == "lead" && matchingPendingFollowup.ContactId == existingLead.Id.ToString())
            );

            var isCustomerInFollowup = existingCustomer != null && (
                (matchingPendingFollowup != null && matchingPendingFollowup.ContactType == "customer" && matchingPendingFollowup.ContactId == existingCustomer.Id.ToString()) ||
                companyFollowups.Any(f => f.ContactType == "customer" && f.ContactId == existingCustomer.Id.ToString())
            );

            var existsInFollowup = isLeadInFollowup || isCustomerInFollowup || matchingFollowupDeal != null || (existingCustomer == null && matchingPendingFollowup != null);

            if (existsInFollowup)
            {
                var contactName = existingLead?.Name ?? existingCustomer?.Name ?? matchingPendingFollowup?.ContactName ?? dto.Name;
                var assignedAgentName = existingLead?.AssignedAgent?.Name ?? existingCustomer?.AssignedAgent?.Name ?? matchingPendingFollowup?.AssignedAgent?.Name ?? "an assigned agent";
                var assignedAgentId = existingLead?.AssignedAgentId ?? existingCustomer?.AssignedAgentId ?? matchingPendingFollowup?.AssignedAgentId ?? 0;
                var contactType = existingCustomer != null ? "customer" : "lead";
                var contactId = existingCustomer != null ? existingCustomer.Id.ToString() : (existingLead?.Id.ToString() ?? matchingPendingFollowup?.ContactId ?? "");
                var contactPhone = existingLead?.Phone ?? existingCustomer?.Phone ?? matchingPendingFollowup?.ContactPhone ?? dto.Phone;
                var contactEmail = existingLead?.Email ?? existingCustomer?.Email ?? dto.Email ?? string.Empty;

                var failureMsg = $"Customer \"{contactName}\" already exists in Follow-up (assigned to {assignedAgentName}).";
                var failureErrors = new List<string>
                {
                    "DUPLICATE_IN_FOLLOWUP",
                    $"CONTACT_ID:{contactId}",
                    $"CONTACT_TYPE:{contactType}",
                    $"CONTACT_NAME:{contactName}",
                    $"CONTACT_PHONE:{contactPhone}",
                    $"CONTACT_EMAIL:{contactEmail}",
                    $"ASSIGNED_AGENT:{assignedAgentName}",
                    $"ASSIGNED_AGENT_ID:{assignedAgentId}"
                };

                var failResult = ApiResponse<LeadResponseDto>.FailureResult(failureMsg, failureErrors);
                if (existingLead != null)
                {
                    failResult.Data = MapToDto(existingLead);
                }
                return failResult;
            }

            // If matching record is an existing Customer, do not create a duplicate Lead
            if (existingCustomer != null)
            {
                var custAssignedTo = existingCustomer.AssignedAgent?.Name ?? "another agent";
                return ApiResponse<LeadResponseDto>.FailureResult(
                    $"A customer already exists with this contact information: {existingCustomer.Name} ({existingCustomer.Phone} / {existingCustomer.Email}), currently assigned to {custAssignedTo}.",
                    new List<string>
                    {
                        "DUPLICATE_CUSTOMER",
                        $"CONTACT_ID:{existingCustomer.Id}",
                        $"CONTACT_TYPE:customer",
                        $"CONTACT_NAME:{existingCustomer.Name}",
                        $"CONTACT_PHONE:{existingCustomer.Phone}",
                        $"CONTACT_EMAIL:{existingCustomer.Email}",
                        $"ASSIGNED_AGENT:{custAssignedTo}",
                        $"ASSIGNED_AGENT_ID:{existingCustomer.AssignedAgentId}"
                    });
            }

            // If matching record is an existing Lead (not in follow-up)
            if (existingLead != null)
            {
                // If already assigned to the current user (e.g. IRM), update and reuse the canonical record without overwriting follow-up state
                if (targetAgentId.HasValue && existingLead.AssignedAgentId == targetAgentId)
                {
                    if (!string.IsNullOrWhiteSpace(dto.Name)) existingLead.Name = dto.Name.Trim();
                    if (!string.IsNullOrWhiteSpace(dto.Location)) existingLead.Location = dto.Location.Trim();
                    if (!string.IsNullOrWhiteSpace(dto.Notes)) existingLead.Notes = dto.Notes.Trim();
                    if (!string.IsNullOrWhiteSpace(dto.Priority)) existingLead.Priority = dto.Priority.Trim();

                    // Preserve existing status if already in an active workflow
                    if (existingLead.Status == "New" || string.IsNullOrWhiteSpace(existingLead.Status))
                    {
                        if (role == "irm")
                        {
                            existingLead.Status = "Interested";
                        }
                        else if (!string.IsNullOrWhiteSpace(dto.Status))
                        {
                            existingLead.Status = dto.Status.Trim();
                        }
                    }
                    else if (role != "irm" && !string.IsNullOrWhiteSpace(dto.Status) && dto.Status.Trim() != "New")
                    {
                        existingLead.Status = dto.Status.Trim();
                    }

                    if (customFields.Count > 0)
                    {
                        var existingFields = DeserializeCustomFields(existingLead.CustomFieldsJson);
                        foreach (var kvp in customFields) existingFields[kvp.Key] = kvp.Value;
                        existingLead.CustomFieldsJson = JsonSerializer.Serialize(existingFields);
                    }

                    existingLead.UpdatedAt = DateTime.UtcNow;
                    var actorExisting = await GetActorInfoAsync(callerId, ct);
                    _context.AuditLogs.Add(new AuditLog
                    {
                        CompanyId = existingLead.CompanyId,
                        Timestamp = DateTime.UtcNow,
                        ActorName = actorExisting.Name,
                        ActorEmail = actorExisting.Email,
                        Action = "LEAD_UPDATED",
                        EntityType = "Lead",
                        EntityId = existingLead.Id.ToString(),
                        LeadId = existingLead.Id,
                        Module = role == "irm" ? "IRM" : "Leads",
                        Details = $"{actorExisting.RoleTitle} {actorExisting.Name} updated existing lead '{existingLead.Name}' in active queue (Status: {existingLead.Status}, Priority: {existingLead.Priority}).",
                        Status = "success"
                    });
                    await _context.SaveChangesAsync(ct);

                    return ApiResponse<LeadResponseDto>.SuccessResult(MapToDto(existingLead), "Existing lead updated and ready in your active list.");
                }

                var assignedTo = existingLead.AssignedAgent?.Name ?? (existingLead.AssignedAgentId == null ? "nobody yet (unassigned)" : "another agent");
                return ApiResponse<LeadResponseDto>.FailureResult(
                    $"A lead already exists with this contact information: {existingLead.Name} ({existingLead.Phone} / {existingLead.Email}), currently assigned to {assignedTo}.",
                    new List<string> { "Duplicate contact information" });
            }

            var defaultStatus = role == "irm" ? "Interested" : "New";
            var finalStatus = string.IsNullOrWhiteSpace(dto.Status) ? defaultStatus : (role == "irm" && dto.Status.Trim() == "New" ? "Interested" : dto.Status.Trim());

            var lead = new Lead
            {
                CompanyId = companyId,
                AssignedAgentId = targetAgentId,
                Name = dto.Name.Trim(),
                Phone = dto.Phone.Trim(),
                Email = dto.Email?.Trim() ?? string.Empty,
                Location = dto.Location?.Trim() ?? string.Empty,
                Source = string.IsNullOrWhiteSpace(dto.Source) ? "Website Inbound" : dto.Source.Trim(),
                Status = finalStatus,
                Priority = string.IsNullOrWhiteSpace(dto.Priority) ? "Medium" : dto.Priority.Trim(),
                Notes = dto.Notes?.Trim() ?? string.Empty,
                CustomFieldsJson = customFields.Count > 0 ? JsonSerializer.Serialize(customFields) : null,
                AssignedAt = assignedAt,
                AssignedById = targetAgentId.HasValue ? callerId : null,
                CreatedAt = DateTime.UtcNow
            };

            _context.Leads.Add(lead);

            // S3: Add the assignment history row before SaveChangesAsync so both
            // the lead and its history are committed atomically in one round-trip.
            if (targetAgentId.HasValue)
            {
                var history = new LeadAssignmentHistory
                {
                    Lead = lead,           // EF resolves LeadId from the navigation
                    ToAgentId = targetAgentId.Value,
                    AssignedById = callerId!.Value,
                    Method = "manual",
                    AssignedAt = assignedAt ?? DateTime.UtcNow
                };
                _context.LeadAssignmentHistories.Add(history);
            }

            await _context.SaveChangesAsync(ct);

            var actor = await GetActorInfoAsync(callerId, ct);
            var assignedIrmStr = !string.IsNullOrWhiteSpace(dto.AssignedIrmName) ? $", Assigned IRM: {dto.AssignedIrmName}" : "";
            _context.AuditLogs.Add(new AuditLog
            {
                CompanyId = companyId,
                Timestamp = DateTime.UtcNow,
                ActorName = actor.Name,
                ActorEmail = actor.Email,
                Action = "LEAD_CREATED",
                EntityType = "Lead",
                EntityId = lead.Id.ToString(),
                LeadId = lead.Id,
                Module = role == "irm" ? "IRM" : "Leads",
                Details = $"{actor.RoleTitle} {actor.Name} created lead '{lead.Name}' (Phone: {lead.Phone}, Source: {lead.Source}, Status: {lead.Status}, Priority: {lead.Priority}{assignedIrmStr}).",
                Status = "success"
            });
            await _context.SaveChangesAsync(ct);

            // Reload agent navigation for DTO
            if (lead.AssignedAgentId.HasValue)
            {
                await _context.Entry(lead).Reference(l => l.AssignedAgent).LoadAsync(ct);
            }

            return ApiResponse<LeadResponseDto>.SuccessResult(MapToDto(lead), "Lead created successfully.");
        }
        finally
        {
            if (semaphore != null)
            {
                semaphore.Release();
            }
        }
    }

    public async Task<ApiResponse<LeadResponseDto>> UpdateLeadAsync(int id, UpdateLeadDto dto, CancellationToken ct = default)
    {
        var lead = await FindScopedLeadAsync(id, ct);
        if (lead == null)
            return ApiResponse<LeadResponseDto>.FailureResult("Lead not found or access denied.");

        var previousStatus = lead.Status;
        var previousPriority = lead.Priority;
        var previousNotes = lead.Notes;
        var previousAssignedAgentId = lead.AssignedAgentId;
        User? targetUser = null;

        // Validate a reassignment before touching the lead: the target must be an active user of the
        // lead's company, and only admins/managers may hand a lead to someone other than themselves.
        if (dto.AssignedAgentId.HasValue && lead.AssignedAgentId != dto.AssignedAgentId.Value)
        {
            var callerRole = (_currentUser.Role ?? string.Empty).ToLowerInvariant();
            var canReassignToOthers = callerRole is "company_admin" or "super_admin" or "admin" or "sales_manager";
            // A sales executive may hand an Interested lead over to an IRM.
            var isInterestedHandover = callerRole == "sales_executive"
                && (lead.Status == "Interested" || dto.Status == "Interested")
                && await _context.Users.AnyAsync(u => u.Id == dto.AssignedAgentId.Value
                    && u.CompanyId == lead.CompanyId && u.Role != null && u.Role.Code == "irm", ct);
            if (!canReassignToOthers && !isInterestedHandover && dto.AssignedAgentId.Value != _currentUser.UserId)
                return ApiResponse<LeadResponseDto>.FailureResult("Only an admin or manager can assign this lead to another user.");

            var validTarget = await _context.Users.AnyAsync(u =>
                u.Id == dto.AssignedAgentId.Value &&
                u.CompanyId == lead.CompanyId &&
                u.Status == UserStatus.Active, ct);
            if (!validTarget)
                return ApiResponse<LeadResponseDto>.FailureResult("The selected user does not exist, is inactive, or belongs to another company.");
        }

        if (dto.Name != null) lead.Name = dto.Name.Trim();

        // Duplicate protection on update: normalize phone/email and check against customers and other leads in tenant
        if (dto.Phone != null || dto.Email != null)
        {
            var candidatePhone = dto.Phone != null ? dto.Phone.Trim() : lead.Phone;
            var candidateEmail = dto.Email != null ? dto.Email.Trim() : lead.Email;
            var newNormPhone = NormalizePhone(candidatePhone);
            var newNormEmail = NormalizeEmail(candidateEmail);

            if (newNormPhone != null || newNormEmail != null)
            {
                var existingCustomer = await _context.Customers
                    .Include(c => c.AssignedAgent)
                    .FirstOrDefaultAsync(c =>
                        c.CompanyId == lead.CompanyId &&
                        !c.IsDuplicate &&
                        ((newNormPhone != null && c.NormalizedPhone == newNormPhone) ||
                         (newNormEmail != null && c.NormalizedEmail == newNormEmail)), ct);

                if (existingCustomer != null)
                {
                    return ApiResponse<LeadResponseDto>.FailureResult(
                        $"Cannot update lead: A customer already exists with this contact information: {existingCustomer.Name} ({existingCustomer.Phone} / {existingCustomer.Email}).");
                }

                var existingOtherLead = await _context.Leads
                    .Include(l => l.AssignedAgent)
                    .FirstOrDefaultAsync(l =>
                        l.CompanyId == lead.CompanyId &&
                        l.Id != lead.Id &&
                        !l.IsDuplicate &&
                        ((newNormPhone != null && l.NormalizedPhone == newNormPhone) ||
                         (newNormEmail != null && l.NormalizedEmail == newNormEmail)), ct);

                if (existingOtherLead != null)
                {
                    return ApiResponse<LeadResponseDto>.FailureResult(
                        $"Cannot update lead: Another lead already exists with this contact information: {existingOtherLead.Name} ({existingOtherLead.Phone} / {existingOtherLead.Email}).");
                }
            }

            if (dto.Phone != null) lead.Phone = dto.Phone.Trim();
            if (dto.Email != null) lead.Email = dto.Email.Trim();
            lead.NormalizedPhone = newNormPhone;
            lead.NormalizedEmail = newNormEmail;
        }

        if (dto.Location != null) lead.Location = dto.Location.Trim();
        if (dto.Source != null) lead.Source = dto.Source.Trim();
        if (dto.Status != null) lead.Status = dto.Status.Trim();
        // Jamin: "Not Interested" is stored as Junk with the reason "Not Interested".
        var jaminNotInterested = backend.Services.Implementations.Jamin.JaminLeadRules.IsJamin(lead.CompanyId)
            && backend.Services.Implementations.Jamin.JaminLeadRules.IsNotInterested(lead.Status);
        if (jaminNotInterested) lead.Status = backend.Services.Implementations.Jamin.JaminLeadRules.JunkStatus;
        bool isNewCustomer = false;
        Customer? newCustomer = null;

        if (lead.Status == "Interested" && previousStatus != "Interested")
        {
            // Interested leads stay in `leads`; only their open sales follow-ups are removed.
            await InterestedLeadConversion.RemoveSalesFollowupsAsync(_context, lead, ct);
        }

        if (dto.Priority != null) lead.Priority = dto.Priority.Trim();
        if (dto.Notes != null) lead.Notes = dto.Notes.Trim();
        if (dto.NextFollowupDate.HasValue) lead.NextFollowupDate = dto.NextFollowupDate.Value;
        
        if (dto.AssignedAgentId.HasValue && lead.AssignedAgentId != dto.AssignedAgentId.Value)
        {
            var oldAgentId = lead.AssignedAgentId;
            var newAgentId = dto.AssignedAgentId.Value;
            lead.AssignedAgentId = newAgentId;
            lead.AssignedById = _currentUser.UserId;
            lead.AssignedAt = DateTime.UtcNow;


            if (_currentUser.UserId.HasValue)
            {
                _context.LeadAssignmentHistories.Add(new LeadAssignmentHistory
                {
                    LeadId = lead.Id,
                    FromAgentId = oldAgentId,
                    ToAgentId = newAgentId,
                    AssignedById = _currentUser.UserId.Value,
                    Method = "manual",
                    AssignedAt = DateTime.UtcNow
                });
            }

            targetUser = await _context.Users
                .Include(u => u.Role)
                .FirstOrDefaultAsync(u => u.Id == dto.AssignedAgentId.Value && u.CompanyId == lead.CompanyId, ct);

            var pendingFollowups = await _context.Followups
                .Where(f => f.CompanyId == lead.CompanyId &&
                            (f.ContactId == lead.Id.ToString() || (f.ContactPhone != "" && f.ContactPhone == lead.Phone)) &&
                            f.ContactType == "lead" &&
                            f.Status == FollowupStatus.Pending)
                .ToListAsync(ct);

            if (pendingFollowups.Any())
            {
                foreach (var f in pendingFollowups)
                {
                    f.AssignedAgentId = dto.AssignedAgentId.Value;
                    if (targetUser != null)
                    {
                        f.AssignedToName = targetUser.Name;
                        f.AssignedToRole = targetUser.Role?.Code ?? "sales_executive";
                    }
                    f.UpdatedAt = DateTime.UtcNow;
                }
            }
        }
        // Merge custom fields
        var customFields = DeserializeCustomFields(lead.CustomFieldsJson);
        
        if (dto.InvestmentCapacity != null)
        {
            var cap = OptionalFieldNormalizer.Normalize(dto.InvestmentCapacity);
            if (cap == null) customFields.Remove("investmentCapacity");
            else customFields["investmentCapacity"] = cap;
        }

        if (dto.InvestmentAmount != null)
        {
            if (string.IsNullOrWhiteSpace(dto.InvestmentAmount))
                customFields.Remove("investmentAmount");
            else
                customFields["investmentAmount"] = dto.InvestmentAmount.Trim();
        }
        
        if (dto.AssetClass != null || dto.PreferredAssetClass != null)
        {
            var rawAsset = dto.AssetClass ?? dto.PreferredAssetClass;
            var rawPref = dto.PreferredAssetClass ?? dto.AssetClass;
            var normAsset = OptionalFieldNormalizer.Normalize(rawAsset);
            var normPref = OptionalFieldNormalizer.Normalize(rawPref);
            
            if (normAsset == null) customFields.Remove("assetClass"); else customFields["assetClass"] = normAsset;
            if (normPref == null) customFields.Remove("preferredAssetClass"); else customFields["preferredAssetClass"] = normPref;
        }
        
        if (dto.Horizon != null) customFields["horizon"] = dto.Horizon;
        if (dto.DispositionReason != null) customFields["dispositionReason"] = dto.DispositionReason;
        var existingIrmId = customFields.TryGetValue("assignedIrmId", out var prevIrmId) ? prevIrmId : null;
        var existingIrmName = customFields.TryGetValue("assignedIrmName", out var prevIrmName) ? prevIrmName : null;

        bool irmChanged = (dto.AssignedIrmId.HasValue && dto.AssignedIrmId.Value.ToString() != existingIrmId) ||
                          (!string.IsNullOrEmpty(dto.AssignedIrmName) && dto.AssignedIrmName.Trim() != existingIrmName);

        if (dto.AssignedIrmId.HasValue && dto.AssignedIrmId.Value > 0) 
            customFields["assignedIrmId"] = dto.AssignedIrmId.Value.ToString();
        if (dto.AssignedIrmName != null && !string.IsNullOrWhiteSpace(dto.AssignedIrmName)) 
            customFields["assignedIrmName"] = dto.AssignedIrmName.Trim();

        if (dto.AssignedIrmAt != null) 
            customFields["assignedIrmAt"] = dto.AssignedIrmAt.Trim();
        else if (irmChanged || !customFields.ContainsKey("assignedIrmAt"))
        {
            if (dto.AssignedIrmId.HasValue || !string.IsNullOrWhiteSpace(dto.AssignedIrmName))
                customFields["assignedIrmAt"] = DateTime.UtcNow.ToString("o");
        }

        if (dto.AssignedIrmName == string.Empty || (dto.AssignedIrmId.HasValue && dto.AssignedIrmId.Value == 0))
        {
            customFields.Remove("assignedIrmId");
            customFields.Remove("assignedIrmName");
            customFields.Remove("assignedIrmAt");
            // Explicit unassignment: stops MapToDtoEnriched from re-deriving the IRM from assignment history.
            customFields["irmUnassigned"] = "true";
        }
        else if ((dto.AssignedIrmId.HasValue && dto.AssignedIrmId.Value > 0) || !string.IsNullOrWhiteSpace(dto.AssignedIrmName))
        {
            customFields.Remove("irmUnassigned");
        }
        if (dto.AdditionalCustomFields != null)
        {
            foreach (var kvp in dto.AdditionalCustomFields)
                customFields[kvp.Key] = kvp.Value;
        }

        if (jaminNotInterested) customFields[backend.Services.Implementations.Jamin.JaminLeadRules.JunkReasonKey] = backend.Services.Implementations.Jamin.JaminLeadRules.NotInterestedReason;
        lead.CustomFieldsJson = customFields.Count > 0 ? JsonSerializer.Serialize(customFields) : null;
        lead.UpdatedAt = DateTime.UtcNow;

        // Jamin: a lead scheduled for a site visit from the Leads module must appear in the Site Visit module.
        if (!string.Equals(previousStatus, lead.Status, StringComparison.OrdinalIgnoreCase))
            await backend.Services.Implementations.Jamin.JaminSiteVisitSync.EnsureForLeadAsync(_context, lead, ct);
        var changes = new List<string>();
        if (dto.Status != null && dto.Status.Trim() != previousStatus)
        {
            changes.Add($"Status changed from '{previousStatus}' to '{lead.Status}'");
        }
        if (irmChanged && (!string.IsNullOrEmpty(dto.AssignedIrmName) || (dto.AssignedIrmId.HasValue && dto.AssignedIrmId.Value > 0)))
        {
            changes.Add($"Assigned to IRM {dto.AssignedIrmName ?? $"IRM #{dto.AssignedIrmId}"}");
        }
        if (dto.AssignedAgentId.HasValue && dto.AssignedAgentId.Value != previousAssignedAgentId)
        {
            var targetAgentName = targetUser?.Name ?? $"Agent #{dto.AssignedAgentId.Value}";
            changes.Add($"Reassigned to Sales Executive {targetAgentName}");
        }
        if (dto.Priority != null && dto.Priority.Trim() != previousPriority)
        {
            changes.Add($"Priority changed to '{lead.Priority}'");
        }
        if (dto.InvestmentCapacity != null)
        {
            changes.Add($"Investment capacity set to '{dto.InvestmentCapacity}'");
        }
        if (!string.IsNullOrWhiteSpace(dto.InvestmentAmount))
        {
            changes.Add($"Investment amount set to '{dto.InvestmentAmount.Trim()}'");
        }
        if (dto.AssetClass != null || dto.PreferredAssetClass != null)
        {
            changes.Add($"Preferred asset class set to '{dto.PreferredAssetClass ?? dto.AssetClass}'");
        }
        if (dto.NextFollowupDate.HasValue)
        {
            changes.Add($"Follow-up date set to {dto.NextFollowupDate.Value:MMM dd, yyyy hh:mm tt}");
        }
        if (dto.Notes != null && dto.Notes.Trim() != previousNotes && !string.IsNullOrWhiteSpace(dto.Notes))
        {
            changes.Add($"Notes updated: '{dto.Notes.Trim()}'");
        }
        if (dto.Phone != null || dto.Email != null || dto.Location != null)
        {
            changes.Add($"Contact info updated (Phone: {lead.Phone}, Email: {lead.Email}, Location: {lead.Location})");
        }

        string actionVerb = "LEAD_UPDATED";
        if (irmChanged && (!string.IsNullOrEmpty(dto.AssignedIrmName) || (dto.AssignedIrmId.HasValue && dto.AssignedIrmId.Value > 0)))
        {
            actionVerb = "ASSIGN_TO_IRM";
        }
        else if (dto.Status != null && dto.Status.Trim() != previousStatus)
        {
            actionVerb = "STATUS_CHANGE";
        }
        else if (dto.AssignedAgentId.HasValue && dto.AssignedAgentId.Value != previousAssignedAgentId)
        {
            actionVerb = "REASSIGN";
        }

        var actor = await GetActorInfoAsync(_currentUser.UserId, ct);
        var changeText = changes.Count > 0 ? string.Join("; ", changes) : "Lead details updated";

        _context.AuditLogs.Add(new AuditLog
        {
            CompanyId = lead.CompanyId,
            Timestamp = DateTime.UtcNow,
            ActorName = actor.Name,
            ActorEmail = actor.Email,
            Action = actionVerb,
            EntityType = "Lead",
            EntityId = lead.Id.ToString(),
            LeadId = lead.Id,
            Module = (_currentUser.Role?.ToLowerInvariant() == "irm") ? "IRM" : "Leads",
            Details = $"{actor.RoleTitle} {actor.Name} updated lead '{lead.Name}': {changeText}.",
            Status = "success"
        });

        await _context.SaveChangesAsync(ct);

        if (isNewCustomer && newCustomer?.HandoverId.HasValue == true)
        {
            _context.WorkHandoverItems.Add(new WorkHandoverItem
            {
                HandoverId = newCustomer.HandoverId.Value,
                EntityType = "Customer",
                EntityId = newCustomer.Id,
                Origin = "created_during_coverage"
            });
            await _context.SaveChangesAsync(ct);
        }

        return ApiResponse<LeadResponseDto>.SuccessResult(MapToDto(lead), "Lead updated successfully.");
    }

    public async Task<ApiResponse<object>> ConvertLeadAsync(int id, ConvertLeadDto dto, CancellationToken ct = default)
    {
        var lead = await FindScopedLeadAsync(id, ct);
        if (lead == null)
            return ApiResponse<object>.FailureResult("Lead not found or access denied.");

        var agentId = lead.AssignedAgentId;
        var companyId = lead.CompanyId;

        // Check if customer already exists with normalized phone or email in this tenant
        var leadNormPhone = NormalizePhone(lead.Phone);
        var leadNormEmail = NormalizeEmail(lead.Email);

        Customer? customer = null;
        if (leadNormPhone != null || leadNormEmail != null)
        {
            customer = await _context.Customers.FirstOrDefaultAsync(c =>
                c.CompanyId == companyId &&
                !c.IsDuplicate &&
                ((leadNormPhone != null && c.NormalizedPhone == leadNormPhone) ||
                 (leadNormEmail != null && c.NormalizedEmail == leadNormEmail)), ct);
        }

        bool isNewCustomer = false;
        if (customer == null)
        {
            isNewCustomer = true;
            customer = new Customer
            {
                CompanyId = companyId,
                AssignedAgentId = agentId ?? _currentUser.UserId ?? throw new InvalidOperationException("User ID is required"),
                Name = lead.Name,
                Phone = lead.Phone,
                Email = lead.Email,
                NormalizedPhone = leadNormPhone,
                NormalizedEmail = leadNormEmail,
                IsDuplicate = false,
                Location = lead.Location,
                Status = "Active",
                TotalValue = dto.DealValue ?? 0,
                Notes = dto.Notes ?? lead.Notes,
                CustomFieldsJson = lead.CustomFieldsJson,
                LastContactedAt = DateTime.UtcNow,
                CreatedAt = DateTime.UtcNow,
                HandoverId = lead.HandoverId,
                OriginalOwnerId = lead.OriginalOwnerId
            };
            _context.Customers.Add(customer);
        }
        else
        {
            customer.LastContactedAt = DateTime.UtcNow;
            if (dto.DealValue.HasValue)
            {
                customer.TotalValue += dto.DealValue.Value;
            }
        }

        lead.Status = "Converted";
        lead.UpdatedAt = DateTime.UtcNow;

        var actor = await GetActorInfoAsync(_currentUser.UserId, ct);
        _context.AuditLogs.Add(new AuditLog
        {
            CompanyId = companyId,
            Timestamp = DateTime.UtcNow,
            ActorName = actor.Name,
            ActorEmail = actor.Email,
            Action = "CONVERT",
            EntityType = "Lead",
            EntityId = lead.Id.ToString(),
            LeadId = lead.Id,
            CustomerId = customer.Id,
            Module = "Leads",
            Details = $"{actor.RoleTitle} {actor.Name} converted lead '{lead.Name}' to Customer 360 (Customer ID: {customer.Id}, Deal Value: ₹{(dto.DealValue ?? 0):N0}).",
            Status = "success"
        });

        await _context.SaveChangesAsync(ct);

        if (isNewCustomer && customer.HandoverId.HasValue)
        {
            _context.WorkHandoverItems.Add(new WorkHandoverItem
            {
                HandoverId = customer.HandoverId.Value,
                EntityType = "Customer",
                EntityId = customer.Id,
                Origin = "created_during_coverage"
            });
            await _context.SaveChangesAsync(ct);
        }

        return ApiResponse<object>.SuccessResult(new
        {
            customerId = customer.Id,
            leadId = lead.Id,
            status = "Converted"
        }, "Lead converted to Customer 360 successfully.");
    }

    public async Task<ApiResponse<PagedResult<LeadResponseDto>>> GetNotInterestedLeadsAsync(int page, int pageSize, CancellationToken ct = default)
    {
        page = Math.Max(1, page);
        pageSize = Math.Clamp(pageSize, 1, 100);

        var query = GetScopedLeadsQuery()
            .Where(l => l.Status == "Not Interested")
            .OrderByDescending(l => l.UpdatedAt ?? l.CreatedAt);

        var totalCount = await query.CountAsync(ct);
        var entities = await query.Skip((page - 1) * pageSize).Take(pageSize).ToListAsync(ct);
        var items = entities.Select(MapToDto).ToList();

        return ApiResponse<PagedResult<LeadResponseDto>>.SuccessResult(
            PagedResult<LeadResponseDto>.Create(items, totalCount, page, pageSize),
            "Not Interested leads retrieved.");
    }

    public async Task<ApiResponse<PagedResult<LeadResponseDto>>> GetJunkLeadsAsync(int page, int pageSize, CancellationToken ct = default)
    {
        page = Math.Max(1, page);
        pageSize = Math.Clamp(pageSize, 1, 100);

        var query = GetScopedLeadsQuery()
            .Where(l => l.Status == "Junk" || l.Status == "Wrong Number")
            .OrderByDescending(l => l.UpdatedAt ?? l.CreatedAt);

        var totalCount = await query.CountAsync(ct);
        var entities = await query.Skip((page - 1) * pageSize).Take(pageSize).ToListAsync(ct);
        var items = entities.Select(MapToDto).ToList();

        return ApiResponse<PagedResult<LeadResponseDto>>.SuccessResult(
            PagedResult<LeadResponseDto>.Create(items, totalCount, page, pageSize),
            "Junk leads retrieved.");
    }

    public async Task<ApiResponse<LeadResponseDto>> ReengageLeadAsync(int id, CancellationToken ct = default)
    {
        var lead = await FindScopedLeadAsync(id, ct);
        if (lead == null)
            return ApiResponse<LeadResponseDto>.FailureResult("Lead not found or access denied.");

        var oldStatus = lead.Status;
        lead.Status = "Follow-up Required";
        lead.UpdatedAt = DateTime.UtcNow;

        // Clear any stale sales followups for this lead
        await InterestedLeadConversion.RemoveSalesFollowupsAsync(_context, lead, ct);

        // Schedule fresh followup for tomorrow (10:00 AM local tomorrow or next available 30-min slot)
        var today = await _clock.GetTodayAsync(lead.CompanyId, ct);
        var tomorrow10am = DateTime.SpecifyKind(today.AddDays(1).AddHours(10), DateTimeKind.Utc);
        var targetAgentId = lead.AssignedAgentId ?? _currentUser.UserId ?? throw new InvalidOperationException("User ID is required");
        var agentUser = await _context.Users.Include(u => u.Role).FirstOrDefaultAsync(u => u.Id == targetAgentId && u.CompanyId == lead.CompanyId, ct);

        var candidateTime = tomorrow10am;
        var existingAgentBookings = await _context.Followups
            .AsNoTracking()
            .Where(f => f.CompanyId == lead.CompanyId &&
                        f.AssignedAgentId == targetAgentId &&
                        f.Status == FollowupStatus.Pending &&
                        f.ScheduledAt >= tomorrow10am.AddMinutes(-15) &&
                        f.ScheduledAt <= tomorrow10am.AddHours(9))
            .Select(f => f.ScheduledAt)
            .ToListAsync(ct);

        while (existingAgentBookings.Any(booked => Math.Abs((booked - candidateTime).TotalMinutes) < 15))
        {
            candidateTime = candidateTime.AddMinutes(30);
        }

        var freshFollowup = new Followup
        {
            CompanyId = lead.CompanyId,
            AssignedAgentId = targetAgentId,
            AssignedToName = agentUser?.Name ?? string.Empty,
            AssignedToRole = agentUser?.Role?.Code ?? "sales_executive",
            ContactId = lead.Id.ToString(),
            ContactType = "lead",
            ContactName = lead.Name,
            ContactPhone = lead.Phone,
            ContactEmail = lead.Email,
            ScheduledAt = candidateTime,
            Priority = "High",
            Status = FollowupStatus.Pending,
            Notes = "Re-engaged lead follow-up reminder.",
            CreatedAt = DateTime.UtcNow
        };
        _context.Followups.Add(freshFollowup);
        lead.NextFollowupDate = candidateTime;

        var actor = await GetActorInfoAsync(_currentUser.UserId, ct);
        _context.AuditLogs.Add(new AuditLog
        {
            CompanyId = lead.CompanyId,
            Timestamp = DateTime.UtcNow,
            ActorName = actor.Name,
            ActorEmail = actor.Email,
            Action = "REENGAGE",
            EntityType = "Lead",
            EntityId = lead.Id.ToString(),
            LeadId = lead.Id,
            Module = "Leads",
            Details = $"{actor.RoleTitle} {actor.Name} re-engaged lead '{lead.Name}' from '{oldStatus}' to 'Follow-up Required' and scheduled follow-up for {candidateTime:g}.",
            Status = "success"
        });

        await _context.SaveChangesAsync(ct);

        return ApiResponse<LeadResponseDto>.SuccessResult(MapToDto(lead), "Lead re-engaged and moved to Follow-up queue.");
    }

    private static LeadResponseDto MapToDto(Lead lead)
    {
        var customFields = DeserializeCustomFields(lead.CustomFieldsJson);
        int? assignedIrmId = null;
        if (customFields.TryGetValue("assignedIrmId", out var irmIdStr) && int.TryParse(irmIdStr, out var parsedIrmId))
        {
            assignedIrmId = parsedIrmId;
        }

        string? assignedIrmName = customFields.TryGetValue("assignedIrmName", out var iname) ? iname : null;
        string? assignedIrmAt = customFields.TryGetValue("assignedIrmAt", out var iat) ? iat : null;

        var agentRole = lead.AssignedAgent?.Role?.Code;
        int? salesExecId = null;
        string? salesExecName = null;
        DateTime? salesExecAt = null;

        if (agentRole == "sales_executive")
        {
            salesExecId = lead.AssignedAgentId;
            salesExecName = lead.AssignedAgent?.Name;
            salesExecAt = lead.AssignedAt ?? lead.CreatedAt;
        }
        else if (customFields.TryGetValue("qualifiedByAgentName", out var qName) && !string.IsNullOrWhiteSpace(qName))
        {
            salesExecName = qName;
            if (customFields.TryGetValue("qualifiedAt", out var qAtStr) && DateTime.TryParse(qAtStr, out var qAt))
                salesExecAt = qAt;
            else
                salesExecAt = lead.AssignedAt ?? lead.CreatedAt;
        }

        if (agentRole == "irm")
        {
            if (assignedIrmId == null) assignedIrmId = lead.AssignedAgentId;
            if (string.IsNullOrWhiteSpace(assignedIrmName)) assignedIrmName = lead.AssignedAgent?.Name;
            if (string.IsNullOrWhiteSpace(assignedIrmAt)) assignedIrmAt = lead.AssignedAt?.ToString("o");
        }

        string? transferredByName = customFields.TryGetValue("qualifiedByAgentName", out var qb) && !string.IsNullOrWhiteSpace(qb) ? qb : null;

        string? activeOwnerName = (assignedIrmId != null || !string.IsNullOrWhiteSpace(assignedIrmName)) ? assignedIrmName : salesExecName;
        string? activeOwnerRole = (assignedIrmId != null || !string.IsNullOrWhiteSpace(assignedIrmName)) ? "irm" : (salesExecName != null ? "sales_executive" : null);

        bool isCovered = lead.HandoverId.HasValue && lead.Handover?.CoveringUser != null;
        string? coveredByName = isCovered ? lead.Handover?.CoveringUser?.Name : null;

        bool isReturned = customFields.TryGetValue("returnedFromHandover", out var retVal) && retVal == "true";
        string? returnedCoveringName = customFields.TryGetValue("returnedFromCoveringUserName", out var rcn) ? rcn : null;
        DateTime? returnedAt = null;
        if (customFields.TryGetValue("returnedAt", out var retAtStr) && DateTime.TryParse(retAtStr, out var parsedRetAt))
        {
            returnedAt = parsedRetAt;
        }

        return new LeadResponseDto
        {
            Id = lead.Id,
            CompanyId = lead.CompanyId,
            AssignedAgentId = lead.AssignedAgentId,
            AssignedAgentName = lead.AssignedAgent?.Name,
            AssignedAgentRole = agentRole,
            AssignedSalesExecutiveId = salesExecId,
            AssignedSalesExecutiveName = salesExecName,
            AssignedSalesExecutiveAt = salesExecAt,
            AssignedIrmId = assignedIrmId,
            AssignedIrmName = assignedIrmName,
            AssignedIrmAt = assignedIrmAt,
            TransferredBySalesExecutiveName = transferredByName,
            ActiveOwnerName = activeOwnerName,
            ActiveOwnerRole = activeOwnerRole,
            IsCovered = isCovered,
            CoveredByName = coveredByName,
            AssignedAt = lead.AssignedAt,
            AssignedById = lead.AssignedById,
            AssignedByName = (lead.AssignedBy != null && lead.AssignedById != lead.AssignedAgentId)
                ? lead.AssignedBy.Name
                : (lead.CustomFieldsJson != null && lead.CustomFieldsJson.Contains("qualifiedByAgentName")
                    ? DeserializeCustomFields(lead.CustomFieldsJson).GetValueOrDefault("qualifiedByAgentName")
                    : (agentRole == "irm" ? "Created by IRM" : null)),
            Name = lead.Name,
            Phone = lead.Phone,
            Email = lead.Email,
            Location = lead.Location,
            Source = lead.Source,
            Status = lead.Status,
            Priority = lead.Priority,
            Notes = lead.Notes,
            CustomFields = customFields,
            NextFollowupDate = lead.NextFollowupDate,
            CreatedAt = lead.CreatedAt,
            UpdatedAt = lead.UpdatedAt,
            HandoverId = lead.HandoverId,
            HandedOverFromName = lead.OriginalOwner?.Name,
            HandoverPlannedEnd = lead.Handover?.PlannedEndAt,
            OriginalOwnerId = lead.OriginalOwnerId,
            IsReturnedFromHandover = isReturned,
            ReturnedFromCoveringUserName = returnedCoveringName,
            ReturnedAt = returnedAt
        };
    }

    private static LeadResponseDto MapToDtoEnriched(
        Lead lead,
        Dictionary<int, List<LeadAssignmentHistory>> historiesByLead,
        Dictionary<int, WorkHandover> handoversByOriginalUser,
        Dictionary<int, WorkHandoverItem>? returnedByLead = null)
    {
        var dto = MapToDto(lead);
        if (returnedByLead != null && returnedByLead.TryGetValue(lead.Id, out var retItem))
        {
            dto.IsReturnedFromHandover = true;
            dto.ReturnedFromCoveringUserName = retItem.Handover?.CoveringUser?.Name ?? dto.ReturnedFromCoveringUserName;
            dto.ReturnedAt = retItem.ReturnedAt ?? dto.ReturnedAt;
            dto.CustomFields["returnedFromHandover"] = "true";
            if (!string.IsNullOrEmpty(dto.ReturnedFromCoveringUserName))
                dto.CustomFields["returnedFromCoveringUserName"] = dto.ReturnedFromCoveringUserName;
            if (dto.ReturnedAt.HasValue)
                dto.CustomFields["returnedAt"] = dto.ReturnedAt.Value.ToString("o");
        }
        var leadHists = historiesByLead.TryGetValue(lead.Id, out var lh) ? lh : new List<LeadAssignmentHistory>();

        if (string.IsNullOrWhiteSpace(dto.AssignedSalesExecutiveName))
        {
            var seHist = leadHists.LastOrDefault(h => h.ToAgent?.Role?.Code == "sales_executive")
                         ?? leadHists.LastOrDefault(h => h.FromAgent?.Role?.Code == "sales_executive");
            if (seHist != null)
            {
                var agent = seHist.ToAgent?.Role?.Code == "sales_executive" ? seHist.ToAgent : seHist.FromAgent;
                dto.AssignedSalesExecutiveId = agent?.Id;
                dto.AssignedSalesExecutiveName = agent?.Name;
                dto.AssignedSalesExecutiveAt = seHist.AssignedAt;
            }
        }
        else if (!dto.AssignedSalesExecutiveAt.HasValue)
        {
            var seHist = leadHists.LastOrDefault(h => h.ToAgent?.Role?.Code == "sales_executive" || h.FromAgent?.Role?.Code == "sales_executive");
            dto.AssignedSalesExecutiveAt = seHist?.AssignedAt ?? lead.AssignedAt ?? lead.CreatedAt;
        }

        var irmHist = leadHists.LastOrDefault(h => h.ToAgent?.Role?.Code == "irm");
        var irmExplicitlyUnassigned = dto.CustomFields.TryGetValue("irmUnassigned", out var irmUnassignedFlag)
                                      && string.Equals(irmUnassignedFlag, "true", StringComparison.OrdinalIgnoreCase);
        if (irmHist != null && !irmExplicitlyUnassigned)
        {
            if (dto.AssignedIrmId == null) dto.AssignedIrmId = irmHist.ToAgentId;
            if (string.IsNullOrWhiteSpace(dto.AssignedIrmName)) dto.AssignedIrmName = irmHist.ToAgent?.Name;
            if (string.IsNullOrWhiteSpace(dto.AssignedIrmAt)) dto.AssignedIrmAt = irmHist.AssignedAt.ToString("o");

            if (string.IsNullOrWhiteSpace(dto.TransferredBySalesExecutiveName))
            {
                if (irmHist.FromAgent?.Role?.Code == "sales_executive")
                    dto.TransferredBySalesExecutiveName = irmHist.FromAgent.Name;
                else if (irmHist.AssignedBy?.Role?.Code == "sales_executive")
                    dto.TransferredBySalesExecutiveName = irmHist.AssignedBy.Name;
            }
        }

        if (dto.AssignedIrmId.HasValue && handoversByOriginalUser.TryGetValue(dto.AssignedIrmId.Value, out var irmHandover))
        {
            dto.IsCovered = true;
            dto.CoveredByName = irmHandover.CoveringUser?.Name;
            dto.ActiveOwnerName = irmHandover.CoveringUser?.Name ?? dto.AssignedIrmName;
        }
        else if (dto.AssignedSalesExecutiveId.HasValue && handoversByOriginalUser.TryGetValue(dto.AssignedSalesExecutiveId.Value, out var seHandover))
        {
            if (string.IsNullOrWhiteSpace(dto.AssignedIrmName))
            {
                dto.IsCovered = true;
                dto.CoveredByName = seHandover.CoveringUser?.Name;
                dto.ActiveOwnerName = seHandover.CoveringUser?.Name ?? dto.AssignedSalesExecutiveName;
            }
        }

        return dto;
    }

    private static Dictionary<string, string> DeserializeCustomFields(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return new Dictionary<string, string>();
        try
        {
            return JsonSerializer.Deserialize<Dictionary<string, string>>(json) ?? new Dictionary<string, string>();
        }
        catch
        {
            return new Dictionary<string, string>();
        }
    }

    public async Task<ApiResponse<object>> DeleteLeadAsync(int id, CancellationToken ct = default)
    {
        var lead = await FindScopedLeadAsync(id, ct);
        if (lead == null) return ApiResponse<object>.FailureResult("Lead not found or access denied.");

        var actor = await GetActorInfoAsync(_currentUser.UserId, ct);
        _context.AuditLogs.Add(new AuditLog
        {
            CompanyId = lead.CompanyId,
            Timestamp = DateTime.UtcNow,
            ActorName = actor.Name,
            ActorEmail = actor.Email,
            Action = "DELETE",
            EntityType = "Lead",
            EntityId = lead.Id.ToString(),
            LeadId = lead.Id,
            Module = "Leads",
            Details = $"{actor.RoleTitle} {actor.Name} deleted lead '{lead.Name}' (Phone: {lead.Phone}).",
            Status = "success"
        });

        _context.Leads.Remove(lead);
        await _context.SaveChangesAsync(ct);

        return ApiResponse<object>.SuccessResult(new object(), "Lead deleted successfully.");
    }

    public async Task<ApiResponse<BulkImportLeadsResultDto>> BulkImportLeadsAsync(BulkImportLeadsDto dto, CancellationToken ct = default)
    {
        var result = new BulkImportLeadsResultDto
        {
            Total = dto.Leads.Count
        };

        foreach (var item in dto.Leads)
        {
            if (string.IsNullOrWhiteSpace(item.Name) || string.IsNullOrWhiteSpace(item.Phone))
            {
                result.Skipped++;
                result.SkipReasons.Add($"Skipped row: missing name or phone (name='{item.Name}', phone='{item.Phone}')");
                continue;
            }

            var createDto = new CreateLeadDto
            {
                Name        = item.Name.Trim(),
                Phone       = item.Phone.Trim(),
                Email       = item.Email?.Trim(),
                Location    = item.Location?.Trim(),
                Source      = string.IsNullOrWhiteSpace(item.Source) ? "CSV Import" : item.Source.Trim(),
                Status      = item.Status ?? "New",
                Priority    = "Medium",   // priority not collected from CSV – default to Medium
                AssignedAgentId = item.AssignedAgentId,
            };

            var createResult = await CreateLeadAsync(createDto, ct);
            if (createResult.Success)
            {
                result.Created++;
            }
            else
            {
                result.Skipped++;
                // Suppress verbose duplicate messages in the skip-reason list
                var reason = createResult.Message?.Contains("already exists", StringComparison.OrdinalIgnoreCase) == true
                    ? $"Duplicate skipped: {item.Name} ({item.Phone})"
                    : $"Skipped '{item.Name}': {createResult.Message}";
                result.SkipReasons.Add(reason);
            }
        }

        if (result.Created > 0)
        {
            var actor = await GetActorInfoAsync(_currentUser.UserId, ct);
            _context.AuditLogs.Add(new AuditLog
            {
                CompanyId = _currentUser.RequireCompanyId(),
                Timestamp = DateTime.UtcNow,
                ActorName = actor.Name,
                ActorEmail = actor.Email,
                Action = "LEADS_BULK_IMPORTED",
                EntityType = "Lead",
                EntityId = $"Batch-{DateTime.UtcNow:yyyyMMddHHmmss}",
                Details = $"{actor.RoleTitle} {actor.Name} bulk imported {result.Created} leads via CSV ({result.Skipped} skipped).",
                Module = "Leads",
                Status = "success"
            });
            await _context.SaveChangesAsync(ct);
        }

        return ApiResponse<BulkImportLeadsResultDto>.SuccessResult(result,
            $"Bulk import complete: {result.Created} created, {result.Skipped} skipped.");
    }
}



