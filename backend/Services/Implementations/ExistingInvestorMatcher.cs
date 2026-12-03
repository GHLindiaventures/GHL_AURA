using backend.Data;
using backend.Helpers;
using backend.Models.Entities;
using backend.Models.Enums;
using backend.Services.Interfaces;
using Microsoft.EntityFrameworkCore;

namespace backend.Services.Implementations;

/// <summary>What the company already knows about a phone number / e-mail / PAN.</summary>
public class ExistingInvestorMatch
{
    public bool Matched { get; set; }

    /// <summary>Investor (has invested / approved KYC) | InProcess (KYC or deal in progress) | Customer</summary>
    public string Kind { get; set; } = string.Empty;
    /// <summary>high (phone + e-mail, or PAN) | medium (one of them)</summary>
    public string Confidence { get; set; } = string.Empty;
    public List<string> MatchedBy { get; set; } = new();

    public string? Name { get; set; }
    public int? InvestorId { get; set; }
    public int? KycId { get; set; }
    public string? KycStatus { get; set; }
    public int? CustomerId { get; set; }
    public string? DealStage { get; set; }

    public int? PreviousIrmId { get; set; }
    public string? PreviousIrmName { get; set; }
    /// <summary>Null when that IRM can take the work; otherwise why not (inactive, on leave, covered).</summary>
    public string? PreviousIrmUnavailableReason { get; set; }

    public string Summary { get; set; } = string.Empty;
}

public interface IExistingInvestorMatcher
{
    Task<ExistingInvestorMatch> FindAsync(int companyId, string? phone, string? email, string? pan = null, CancellationToken ct = default);

    /// <summary>Why this user cannot take new work today (inactive / on leave / covered by someone), or null when available.</summary>
    Task<string?> GetUnavailableReasonAsync(int companyId, int userId, CancellationToken ct = default);
}

/// <summary>
/// Finds out whether a contact is already an investor, a KYC in progress or a customer. The match is by the SAME PERSON
/// only: normalised phone, e-mail or PAN. A shared name is never a match.
/// </summary>
public class ExistingInvestorMatcher : IExistingInvestorMatcher
{
    private readonly ApplicationDbContext _db;
    private readonly ICompanyClock _clock;

    public ExistingInvestorMatcher(ApplicationDbContext db, ICompanyClock clock)
    {
        _db = db;
        _clock = clock;
    }

    private static string? NormalizePan(string? pan)
    {
        if (string.IsNullOrWhiteSpace(pan)) return null;
        var p = pan.Trim().ToUpperInvariant();
        return p.Length == 10 ? p : null;
    }

    public async Task<ExistingInvestorMatch> FindAsync(int companyId, string? phone, string? email, string? pan = null, CancellationToken ct = default)
    {
        var normPhone = ContactNormalizer.NormalizePhone(phone);
        var normEmail = ContactNormalizer.NormalizeEmail(email);
        var normPan = NormalizePan(pan);
        if (normPhone == null && normEmail == null && normPan == null) return new ExistingInvestorMatch();

        var matchedBy = new HashSet<string>();
        bool PhoneIs(string? v) => normPhone != null && ContactNormalizer.NormalizePhone(v) == normPhone;
        bool EmailIs(string? v) => normEmail != null && ContactNormalizer.NormalizeEmail(v) == normEmail;
        bool PanIs(string? v) => normPan != null && NormalizePan(v) == normPan;

        // 1. KYC records (never revoked ones)
        var kycs = (await _db.InvestorKycs.AsNoTracking()
                .Where(k => k.CompanyId == companyId && !k.IsRevoked)
                .Select(k => new { k.Id, k.InvestorId, k.InvestorName, k.Phone, k.Email, k.PanNumber, k.Status, k.IrmId })
                .ToListAsync(ct))
            .Where(k => PhoneIs(k.Phone) || EmailIs(k.Email) || PanIs(k.PanNumber))
            .ToList();
        foreach (var k in kycs)
        {
            if (PhoneIs(k.Phone)) matchedBy.Add("phone");
            if (EmailIs(k.Email)) matchedBy.Add("email");
            if (PanIs(k.PanNumber)) matchedBy.Add("pan");
        }

        // 2. Investor portfolio records
        var investors = (await _db.Investors.AsNoTracking()
                .Where(i => i.CompanyId == companyId)
                .Select(i => new { i.Id, i.Name, i.Phone, i.Email, i.Status, i.AssignedIrmId })
                .ToListAsync(ct))
            .Where(i => PhoneIs(i.Phone) || EmailIs(i.Email))
            .ToList();
        foreach (var i in investors)
        {
            if (PhoneIs(i.Phone)) matchedBy.Add("phone");
            if (EmailIs(i.Email)) matchedBy.Add("email");
        }
        // an investor reached through a matching KYC counts as well
        var investorIdsFromKyc = kycs.Select(k => k.InvestorId).Where(id => id > 0).Distinct().ToList();
        var extraInvestors = investorIdsFromKyc.Count == 0
            ? new List<(int Id, string Name, InvestorStatus Status, int? AssignedIrmId)>()
            : (await _db.Investors.AsNoTracking()
                    .Where(i => i.CompanyId == companyId && investorIdsFromKyc.Contains(i.Id))
                    .Select(i => new { i.Id, i.Name, i.Status, i.AssignedIrmId })
                    .ToListAsync(ct))
                .Select(i => (i.Id, i.Name, i.Status, i.AssignedIrmId)).ToList();

        // 3. Customers (normalised columns are indexed)
        var customers = await _db.Customers.AsNoTracking()
            .Where(c => c.CompanyId == companyId && !c.IsDuplicate &&
                        ((normPhone != null && c.NormalizedPhone == normPhone) ||
                         (normEmail != null && c.NormalizedEmail == normEmail)))
            .Select(c => new { c.Id, c.Name, c.NormalizedPhone, c.NormalizedEmail, c.AssignedAgentId })
            .ToListAsync(ct);
        foreach (var c in customers)
        {
            if (normPhone != null && c.NormalizedPhone == normPhone) matchedBy.Add("phone");
            if (normEmail != null && c.NormalizedEmail == normEmail) matchedBy.Add("email");
        }

        if (kycs.Count == 0 && investors.Count == 0 && customers.Count == 0) return new ExistingInvestorMatch();

        // 4. Deals of those people
        var kycIds = kycs.Select(k => k.Id).ToList();
        var customerIds = customers.Select(c => c.Id).ToList();
        var deals = await _db.GhlDeals.AsNoTracking()
            .Where(d => d.CompanyId == companyId &&
                        ((d.KycId != null && kycIds.Contains(d.KycId.Value)) ||
                         (d.CustomerId != null && customerIds.Contains(d.CustomerId.Value))))
            .Select(d => new { d.Stage, d.AssignedAgentId, d.UpdatedAt, d.CreatedAt })
            .ToListAsync(ct);
        var dealStages = deals.Select(d => (d.Stage ?? string.Empty).Trim().ToLowerInvariant()).ToList();
        bool hasWonDeal = dealStages.Any(s => s == "converted" || s == "won");

        // Has this person actually invested?
        bool hasInvested =
            hasWonDeal ||
            kycs.Any(k => k.Status == KycStatus.Approved) ||
            investors.Any(i => i.Status == InvestorStatus.ActiveInvestor || i.Status == InvestorStatus.HnwInvestor) ||
            extraInvestors.Any(i => i.Status == InvestorStatus.ActiveInvestor || i.Status == InvestorStatus.HnwInvestor);
        bool inProcess = kycs.Count > 0 || deals.Count > 0 || investors.Count > 0 || extraInvestors.Count > 0;

        var result = new ExistingInvestorMatch
        {
            Matched = true,
            Kind = hasInvested ? "Investor" : inProcess ? "InProcess" : "Customer",
            MatchedBy = matchedBy.OrderBy(x => x).ToList(),
        };
        result.Confidence = (matchedBy.Contains("pan") || (matchedBy.Contains("phone") && matchedBy.Contains("email"))) ? "high" : "medium";

        var bestKyc = kycs.OrderByDescending(k => k.Status == KycStatus.Approved).ThenByDescending(k => k.Id).FirstOrDefault();
        var bestInvestor = investors.Select(i => (i.Id, i.Name, i.Status, i.AssignedIrmId))
            .Concat(extraInvestors).FirstOrDefault();
        var bestCustomer = customers.FirstOrDefault();
        var bestDeal = deals.OrderByDescending(d => d.UpdatedAt ?? d.CreatedAt).FirstOrDefault();

        result.Name = bestKyc?.InvestorName ?? (bestInvestor.Id > 0 ? bestInvestor.Name : null) ?? bestCustomer?.Name;
        result.InvestorId = bestInvestor.Id > 0 ? bestInvestor.Id : bestKyc?.InvestorId;
        result.KycId = bestKyc?.Id;
        result.KycStatus = bestKyc?.Status.ToString();
        result.CustomerId = bestCustomer?.Id;
        result.DealStage = bestDeal?.Stage;

        // The IRM who already looks after this person
        int? irmId = (bestInvestor.Id > 0 ? bestInvestor.AssignedIrmId : null) ?? bestKyc?.IrmId;
        if (irmId == null && bestDeal != null && bestDeal.AssignedAgentId > 0) irmId = bestDeal.AssignedAgentId;
        if (irmId == null && bestCustomer?.AssignedAgentId != null) irmId = bestCustomer.AssignedAgentId;
        if (irmId.HasValue)
        {
            var irm = await _db.Users.AsNoTracking().Include(u => u.Role)
                .Where(u => u.Id == irmId.Value && u.CompanyId == companyId)
                .Select(u => new { u.Id, u.Name, u.Status, RoleCode = u.Role != null ? u.Role.Code : null })
                .FirstOrDefaultAsync(ct);
            if (irm != null && irm.RoleCode == "irm")
            {
                result.PreviousIrmId = irm.Id;
                result.PreviousIrmName = irm.Name;
                result.PreviousIrmUnavailableReason = await UnavailableReasonAsync(companyId, irm.Id, irm.Status, ct);
            }
        }

        result.Summary = BuildSummary(result);
        return result;
    }

    public async Task<string?> GetUnavailableReasonAsync(int companyId, int userId, CancellationToken ct = default)
    {
        var status = await _db.Users.AsNoTracking().Where(u => u.Id == userId && u.CompanyId == companyId).Select(u => (UserStatus?)u.Status).FirstOrDefaultAsync(ct);
        if (status == null) return "User not found";
        return await UnavailableReasonAsync(companyId, userId, status.Value, ct);
    }

    private async Task<string?> UnavailableReasonAsync(int companyId, int userId, UserStatus status, CancellationToken ct)
    {
        if (status != UserStatus.Active) return "IRM account is not active";

        var today = await _clock.GetCompanyTodayAsync(companyId, ct);
        var leave = await _db.LeaveRequests.AsNoTracking()
            .Where(l => l.CompanyId == companyId && l.UserId == userId && l.Status == "Approved" && l.StartDate <= today && today <= l.EndDate)
            .Select(l => new { l.EndDate })
            .FirstOrDefaultAsync(ct);
        if (leave != null) return $"IRM is on leave until {leave.EndDate:d MMM}";

        var cover = await _db.WorkHandovers.AsNoTracking()
            .Where(w => w.CompanyId == companyId && w.Status == "active" && w.OriginalUserId == userId)
            .Select(w => w.CoveringUser != null ? w.CoveringUser.Name : "another IRM")
            .FirstOrDefaultAsync(ct);
        if (cover != null) return $"IRM's work is covered by {cover}";

        return null;
    }

    private static string BuildSummary(ExistingInvestorMatch m)
    {
        var what = m.Kind switch
        {
            "Investor" => "Existing investor",
            "InProcess" => m.KycStatus != null ? $"Already in KYC ({m.KycStatus})" : "Already in onboarding",
            _ => "Existing customer",
        };
        var irm = m.PreviousIrmName != null
            ? $" · IRM: {m.PreviousIrmName}{(m.PreviousIrmUnavailableReason != null ? $" ({m.PreviousIrmUnavailableReason})" : "")}"
            : " · no IRM assigned";
        return $"{what} (matched by {string.Join(" + ", m.MatchedBy)}){irm}";
    }
}
