using backend.Authentication.Interfaces;
using backend.Data;
using backend.DTOs.Common;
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
}
