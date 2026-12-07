using backend.Authentication.Interfaces;
using backend.Data;
using backend.DTOs.Common;
using backend.Models.Entities;
using backend.Models.Enums;
using backend.Services.Implementations;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace backend.Controllers;

/// <summary>
/// Enquiries from people the company already knows (investors, KYC in progress, customers).
/// Phase 2: detection and recording. The admin queue that decides the IRM is built on top of /requests.
/// </summary>
[ApiController]
[Route("api/reinvestment")]
[Authorize(Roles = "company_admin,super_admin,admin,ghl_admin,irm,sales_executive")]
public class ReinvestmentController : ControllerBase
{
    private static readonly string[] AllowedSources = { "Website", "Meta Ads", "Walk-in", "Manual" };

    private readonly ApplicationDbContext _db;
    private readonly ICurrentUserService _user;
    private readonly IExistingInvestorMatcher _matcher;
    private readonly IReinvestmentRequestService _requests;

    public ReinvestmentController(ApplicationDbContext db, ICurrentUserService user, IExistingInvestorMatcher matcher, IReinvestmentRequestService requests)
    {
        _db = db; _user = user; _matcher = matcher; _requests = requests;
    }

    private bool IsAdmin => (_user.Role ?? string.Empty).ToLowerInvariant() is "company_admin" or "super_admin" or "admin" or "ghl_admin";

    /// <summary>Is this phone / e-mail / PAN already known? Used by "Add lead" before a duplicate is created.</summary>
    [HttpGet("check")]
    public async Task<IActionResult> Check([FromQuery] string? phone, [FromQuery] string? email, [FromQuery] string? pan, CancellationToken ct)
    {
        var companyId = _user.CompanyId ?? 0;
        if (companyId <= 0) return Unauthorized();
        var match = await _matcher.FindAsync(companyId, phone, email, pan, ct);
        var result = new ContactCheckResult
        {
            Matched = match.Matched, Kind = match.Kind, Confidence = match.Confidence, MatchedBy = match.MatchedBy,
            Name = match.Name, InvestorId = match.InvestorId, KycId = match.KycId, KycStatus = match.KycStatus,
            CustomerId = match.CustomerId, DealStage = match.DealStage, PreviousIrmId = match.PreviousIrmId,
            PreviousIrmName = match.PreviousIrmName, PreviousIrmUnavailableReason = match.PreviousIrmUnavailableReason,
            Summary = match.Summary,
        };

        // A lead for the same person (same phone / e-mail) that is already in the list
        var normPhone = backend.Helpers.ContactNormalizer.NormalizePhone(phone);
        var normEmail = backend.Helpers.ContactNormalizer.NormalizeEmail(email);
        if (normPhone != null || normEmail != null)
        {
            var lead = await _db.Leads.AsNoTracking()
                .Where(l => l.CompanyId == companyId &&
                            ((normPhone != null && l.NormalizedPhone == normPhone) ||
                             (normEmail != null && l.NormalizedEmail == normEmail)))
                .OrderBy(l => l.Id)
                .Select(l => new ExistingLeadInfo { Id = l.Id, Name = l.Name, Status = l.Status, AssignedAgentName = l.AssignedAgent != null ? l.AssignedAgent.Name : null })
                .FirstOrDefaultAsync(ct);
            result.ExistingLead = lead;
        }
        return Ok(ApiResponse<ContactCheckResult>.SuccessResult(result));
    }

    public class ExistingLeadInfo
    {
        public int Id { get; set; }
        public string Name { get; set; } = string.Empty;
        public string Status { get; set; } = string.Empty;
        public string? AssignedAgentName { get; set; }
    }

    public class ContactCheckResult : ExistingInvestorMatch
    {
        public ExistingLeadInfo? ExistingLead { get; set; }
    }

    public class CreateReinvestmentRequestDto
    {
        public string? Source { get; set; }
        public string? Name { get; set; }
        public string? Phone { get; set; }
        public string? Email { get; set; }
        public string? City { get; set; }
        public string? InvestmentAmount { get; set; }
        public string? Message { get; set; }
    }

    /// <summary>Walk-in / manual entry of an existing investor's enquiry (instead of creating a duplicate lead).</summary>
    [HttpPost("requests")]
    public async Task<IActionResult> Create([FromBody] CreateReinvestmentRequestDto dto, CancellationToken ct)
    {
        var companyId = _user.CompanyId ?? 0;
        if (companyId <= 0) return Unauthorized();
        if (dto == null) return BadRequest(ApiResponse<object>.FailureResult("Request body is required."));

        var name = (dto.Name ?? string.Empty).Trim();
        if (name.Length == 0) return BadRequest(ApiResponse<object>.FailureResult("Name is required."));
        if (name.Length > 150) return BadRequest(ApiResponse<object>.FailureResult("Name must be at most 150 characters."));
        if (string.IsNullOrWhiteSpace(dto.Phone) && string.IsNullOrWhiteSpace(dto.Email))
            return BadRequest(ApiResponse<object>.FailureResult("Phone or Email is required."));
        if ((dto.Message?.Length ?? 0) > 4000) return BadRequest(ApiResponse<object>.FailureResult("Message must be at most 4000 characters."));

        var source = AllowedSources.FirstOrDefault(s => string.Equals(s, dto.Source?.Trim(), StringComparison.OrdinalIgnoreCase)) ?? "Manual";

        var recorded = await _requests.RecordAsync(new ReinvestmentEnquiry
        {
            CompanyId = companyId,
            Source = source,
            Name = name,
            Phone = dto.Phone,
            Email = dto.Email,
            City = dto.City,
            InvestmentAmount = dto.InvestmentAmount,
            Message = dto.Message,
        }, ct);

        if (recorded == null)
            return Conflict(ApiResponse<object>.FailureResult("This contact is not an existing investor, KYC or customer. Add it as a normal lead."));

        var (request, match, isNew) = recorded.Value;
        return Ok(ApiResponse<object>.SuccessResult(new { id = request.Id, isNew, match },
            isNew ? "Sent to the reinvestment requests for the admin." : "Added to the request that is already waiting for this person."));
    }

    /// <summary>Requests for the admin to decide on (newest first).</summary>
    [HttpGet("requests")]
    public async Task<IActionResult> List([FromQuery] string? status, CancellationToken ct)
    {
        if (!IsAdmin) return StatusCode(403, ApiResponse<object>.FailureResult("Only admins can see the reinvestment requests."));
        var companyId = _user.CompanyId ?? 0;
        if (companyId <= 0) return Unauthorized();

        var q = _db.ReinvestmentRequests.AsNoTracking().Where(r => r.CompanyId == companyId);
        if (!string.IsNullOrWhiteSpace(status) && !status.Equals("all", StringComparison.OrdinalIgnoreCase))
            q = q.Where(r => r.Status == status);

        var rows = await q.OrderByDescending(r => r.LastEnquiryAt).Take(500).ToListAsync(ct);
        var irmIds = rows.Where(r => r.PreviousIrmId.HasValue).Select(r => r.PreviousIrmId!.Value).Distinct().ToList();
        var irmNames = await _db.Users.AsNoTracking()
            .Where(u => u.CompanyId == companyId && irmIds.Contains(u.Id))
            .ToDictionaryAsync(u => u.Id, u => u.Name, ct);

        var items = rows.Select(r => new
        {
            r.Id, r.Source, r.Name, r.Phone, r.Email, r.City, r.InvestmentAmount, r.Message,
            r.EnquiryCount, r.LastEnquiryAt, r.CreatedAt,
            r.MatchKind, r.MatchConfidence, matchedBy = r.MatchedBy.Split(',', StringSplitOptions.RemoveEmptyEntries),
            r.InvestorId, r.KycId, r.CustomerId, r.PreviousIrmId,
            previousIrmName = r.PreviousIrmId.HasValue && irmNames.TryGetValue(r.PreviousIrmId.Value, out var n) ? n : null,
            r.Status, r.AssignedIrmId, r.DecidedAt,
        }).ToList();
        return Ok(ApiResponse<object>.SuccessResult(items));
    }

    // ───────────────────────── Phase 3: the admin decides ─────────────────────────

    private static readonly string[] ClosedLeadStatuses = { "Junk", "Not Interested", "Lost", "Converted" };

    /// <summary>IRMs the admin can pick from, with their current workload and whether they can take work today.</summary>
    [HttpGet("irms")]
    public async Task<IActionResult> ListIrms(CancellationToken ct)
    {
        if (!IsAdmin) return StatusCode(403, ApiResponse<object>.FailureResult("Only admins can do this."));
        var companyId = _user.CompanyId ?? 0;
        if (companyId <= 0) return Unauthorized();

        var irms = await _db.Users.AsNoTracking()
            .Where(u => u.CompanyId == companyId && u.Role != null && u.Role.Code == "irm" && u.Status == UserStatus.Active)
            .Select(u => new { u.Id, u.Name })
            .OrderBy(u => u.Name)
            .ToListAsync(ct);
        var ids = irms.Select(i => i.Id).ToList();

        var openLeads = await _db.Leads.AsNoTracking()
            .Where(l => l.CompanyId == companyId && l.AssignedAgentId != null && ids.Contains(l.AssignedAgentId.Value) && !ClosedLeadStatuses.Contains(l.Status))
            .GroupBy(l => l.AssignedAgentId!.Value).Select(g => new { Id = g.Key, N = g.Count() }).ToDictionaryAsync(x => x.Id, x => x.N, ct);
        var pending = await _db.Followups.AsNoTracking()
            .Where(f => f.CompanyId == companyId && ids.Contains(f.AssignedAgentId) && f.Status == FollowupStatus.Pending)
            .GroupBy(f => f.AssignedAgentId).Select(g => new { Id = g.Key, N = g.Count() }).ToDictionaryAsync(x => x.Id, x => x.N, ct);

        var result = new List<object>();
        foreach (var i in irms)
        {
            var reason = await _matcher.GetUnavailableReasonAsync(companyId, i.Id, ct);
            result.Add(new
            {
                id = i.Id, name = i.Name,
                openLeads = openLeads.GetValueOrDefault(i.Id), pendingFollowups = pending.GetValueOrDefault(i.Id),
                unavailableReason = reason,
            });
        }
        return Ok(ApiResponse<object>.SuccessResult(result));
    }

    public class AssignRequestDto
    {
        public int IrmId { get; set; }
        /// <summary>Make this IRM the investor's permanent IRM (used when the previous IRM has left).</summary>
        public bool TransferInvestor { get; set; }
        public string? Note { get; set; }
    }

    public class DecisionDto
    {
        public string? Note { get; set; }
    }

    private async Task<ReinvestmentRequest?> LoadRequestAsync(int id, int companyId, CancellationToken ct)
        => await _db.ReinvestmentRequests.FirstOrDefaultAsync(r => r.Id == id && r.CompanyId == companyId, ct);

    /// <summary>Gives the request to an IRM: first follow-up task + notification; optionally moves the investor to that IRM for good.</summary>
    [HttpPost("requests/{id:int}/assign")]
    public async Task<IActionResult> Assign(int id, [FromBody] AssignRequestDto dto, CancellationToken ct)
    {
        if (!IsAdmin) return StatusCode(403, ApiResponse<object>.FailureResult("Only admins can do this."));
        var companyId = _user.CompanyId ?? 0;
        if (companyId <= 0) return Unauthorized();
        if (dto == null || dto.IrmId <= 0) return BadRequest(ApiResponse<object>.FailureResult("Choose an IRM."));
        if ((dto.Note?.Length ?? 0) > 1000) return BadRequest(ApiResponse<object>.FailureResult("Note must be at most 1000 characters."));

        var req = await LoadRequestAsync(id, companyId, ct);
        if (req == null) return NotFound(ApiResponse<object>.FailureResult("Request not found."));
        if (req.Status != "Pending") return Conflict(ApiResponse<object>.FailureResult($"This request is already {req.Status}."));

        var irm = await _db.Users.Include(u => u.Role)
            .FirstOrDefaultAsync(u => u.Id == dto.IrmId && u.CompanyId == companyId, ct);
        if (irm == null || irm.Role?.Code != "irm") return BadRequest(ApiResponse<object>.FailureResult("That user is not an IRM of this company."));
        var unavailable = await _matcher.GetUnavailableReasonAsync(companyId, irm.Id, ct);
        if (unavailable != null) return BadRequest(ApiResponse<object>.FailureResult($"{irm.Name} cannot take this now: {unavailable}. Choose another IRM."));

        var now = DateTime.UtcNow;

        if (dto.TransferInvestor)
        {
            if (req.InvestorId.HasValue)
            {
                var inv = await _db.Investors.FirstOrDefaultAsync(i => i.Id == req.InvestorId.Value && i.CompanyId == companyId, ct);
                if (inv != null) { inv.AssignedIrmId = irm.Id; inv.AssignedIrmName = irm.Name; }
            }
            if (req.KycId.HasValue)
            {
                var kyc = await _db.InvestorKycs.FirstOrDefaultAsync(k => k.Id == req.KycId.Value && k.CompanyId == companyId, ct);
                if (kyc != null) kyc.IrmId = irm.Id;
            }
        }

        var noteParts = new List<string> { "[Reinvestment] " + req.Source + " enquiry from an existing contact." };
        if (!string.IsNullOrWhiteSpace(req.InvestmentAmount)) noteParts.Add("Amount: " + req.InvestmentAmount + ".");
        if (!string.IsNullOrWhiteSpace(req.Message)) noteParts.Add("Message: " + req.Message.Trim());
        if (!string.IsNullOrWhiteSpace(dto.Note)) noteParts.Add("Admin note: " + dto.Note.Trim());
        var notes = string.Join(" ", noteParts);

        // The enquiry may carry only part of the contact (e.g. just "+91" and an e-mail): fill the gaps from the investor on record
        var contactPhone = req.Phone ?? string.Empty;
        var contactEmail = req.Email;
        if (req.InvestorId.HasValue)
        {
            var onRecord = await _db.Investors.AsNoTracking()
                .Where(i => i.Id == req.InvestorId.Value && i.CompanyId == companyId)
                .Select(i => new { i.Phone, i.Email })
                .FirstOrDefaultAsync(ct);
            if (onRecord != null)
            {
                if (contactPhone.Count(char.IsDigit) < 10 && !string.IsNullOrWhiteSpace(onRecord.Phone)) contactPhone = onRecord.Phone;
                if (string.IsNullOrWhiteSpace(contactEmail) && !string.IsNullOrWhiteSpace(onRecord.Email)) contactEmail = onRecord.Email;
            }
        }

        var contactType = req.InvestorId.HasValue ? "investor" : req.CustomerId.HasValue ? "customer" : "lead";
        var contactId = req.InvestorId?.ToString() ?? req.CustomerId?.ToString() ?? string.Empty;
        _db.Followups.Add(new Followup
        {
            CompanyId = companyId,
            AssignedAgentId = irm.Id,
            AssignedToName = irm.Name,
            AssignedToRole = "irm",
            InvestorId = req.InvestorId,
            InvestorName = req.InvestorId.HasValue ? req.Name : null,
            CustomerId = req.InvestorId.HasValue ? null : req.CustomerId,
            ContactId = contactId,
            ContactType = contactType,
            ContactName = req.Name,
            ContactPhone = contactPhone,
            ContactEmail = contactEmail,
            ScheduledAt = now,
            Priority = "High",
            Status = FollowupStatus.Pending,
            FollowupType = "call",
            Notes = notes.Length > 3900 ? notes[..3900] : notes,
            CreatedAt = now,
        });

        _db.Notifications.Add(new Notification
        {
            CompanyId = companyId,
            UserId = irm.Id,
            Title = "Reinvestment enquiry assigned",
            Message = $"{req.Name} ({req.Phone ?? req.Email}) is an existing contact who enquired again. Please call them today.",
            Type = "info",
            Priority = "high",
            Link = "followups",
            SenderName = "Admin",
            CreatedAt = now,
        });

        req.Status = "Assigned";
        req.AssignedIrmId = irm.Id;
        req.DecidedById = _user.UserId;
        req.DecidedAt = now;
        req.DecisionNote = string.IsNullOrWhiteSpace(dto.Note) ? (dto.TransferInvestor ? "Investor transferred to this IRM" : null) : dto.Note.Trim();
        await _db.SaveChangesAsync(ct);

        return Ok(ApiResponse<object>.SuccessResult(new { id = req.Id, status = req.Status, assignedIrmId = irm.Id },
            $"Assigned to {irm.Name}. A follow-up is waiting for them" + (dto.TransferInvestor ? " and the investor now belongs to them." : ".")));
    }

    /// <summary>The automatic match was wrong: treat the enquiry as a normal new lead (unassigned, for the usual assignment).</summary>
    [HttpPost("requests/{id:int}/not-a-match")]
    public async Task<IActionResult> NotAMatch(int id, [FromBody] DecisionDto? dto, CancellationToken ct)
    {
        if (!IsAdmin) return StatusCode(403, ApiResponse<object>.FailureResult("Only admins can do this."));
        var companyId = _user.CompanyId ?? 0;
        if (companyId <= 0) return Unauthorized();
        var req = await LoadRequestAsync(id, companyId, ct);
        if (req == null) return NotFound(ApiResponse<object>.FailureResult("Request not found."));
        if (req.Status != "Pending") return Conflict(ApiResponse<object>.FailureResult($"This request is already {req.Status}."));

        var normPhone = req.NormalizedPhone; var normEmail = req.NormalizedEmail;
        var existing = await _db.Leads.AsNoTracking()
            .Where(l => l.CompanyId == companyId && ((normPhone != null && l.NormalizedPhone == normPhone) || (normEmail != null && l.NormalizedEmail == normEmail)))
            .OrderBy(l => l.Id).Select(l => new { l.Id, l.Name }).FirstOrDefaultAsync(ct);

        string message;
        if (existing != null)
        {
            message = $"A lead for this person already exists ({existing.Name}), so no new lead was created.";
        }
        else
        {
            _db.Leads.Add(new Lead
            {
                CompanyId = companyId,
                Name = req.Name,
                Phone = req.Phone ?? string.Empty,
                Email = req.Email ?? string.Empty,
                NormalizedPhone = normPhone,
                NormalizedEmail = normEmail,
                Location = req.City ?? string.Empty,
                Source = req.Source,
                Status = "New",
                Notes = string.IsNullOrWhiteSpace(req.Message) ? string.Empty : req.Message.Trim(),
                CreatedAt = DateTime.UtcNow,
            });
            message = "Created as a new lead. Assign it from Leads like any other.";
        }

        req.Status = "Dismissed";
        req.DecidedById = _user.UserId;
        req.DecidedAt = DateTime.UtcNow;
        req.DecisionNote = string.IsNullOrWhiteSpace(dto?.Note) ? "Not a match - handled as a normal lead" : dto!.Note!.Trim();
        await _db.SaveChangesAsync(ct);
        return Ok(ApiResponse<object>.SuccessResult(new { id = req.Id, status = req.Status }, message));
    }

    /// <summary>Close the request without any action (spam, test, duplicate, already handled by phone).</summary>
    [HttpPost("requests/{id:int}/dismiss")]
    public async Task<IActionResult> Dismiss(int id, [FromBody] DecisionDto? dto, CancellationToken ct)
    {
        if (!IsAdmin) return StatusCode(403, ApiResponse<object>.FailureResult("Only admins can do this."));
        var companyId = _user.CompanyId ?? 0;
        if (companyId <= 0) return Unauthorized();
        var req = await LoadRequestAsync(id, companyId, ct);
        if (req == null) return NotFound(ApiResponse<object>.FailureResult("Request not found."));
        if (req.Status != "Pending") return Conflict(ApiResponse<object>.FailureResult($"This request is already {req.Status}."));
        req.Status = "Dismissed";
        req.DecidedById = _user.UserId;
        req.DecidedAt = DateTime.UtcNow;
        req.DecisionNote = string.IsNullOrWhiteSpace(dto?.Note) ? "Dismissed" : dto!.Note!.Trim();
        await _db.SaveChangesAsync(ct);
        return Ok(ApiResponse<object>.SuccessResult(new { id = req.Id, status = req.Status }, "Request dismissed."));
    }
}
