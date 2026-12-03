using backend.Data;
using backend.Helpers;
using backend.Models.Entities;
using Microsoft.EntityFrameworkCore;

namespace backend.Services.Implementations;

public class ReinvestmentEnquiry
{
    public int CompanyId { get; set; }
    public string Source { get; set; } = "Website";
    public string Name { get; set; } = string.Empty;
    public string? Phone { get; set; }
    public string? Email { get; set; }
    public string? City { get; set; }
    public string? InvestmentAmount { get; set; }
    public string? Message { get; set; }
}

public interface IReinvestmentRequestService
{
    /// <summary>
    /// Records an enquiry from somebody the company already knows. Returns the request (new, or the one that was already
    /// waiting for this person) and the match, or null when the contact is not known and should become a normal lead.
    /// </summary>
    Task<(ReinvestmentRequest Request, ExistingInvestorMatch Match, bool IsNew)?> RecordAsync(ReinvestmentEnquiry enquiry, CancellationToken ct = default);
}

public class ReinvestmentRequestService : IReinvestmentRequestService
{
    private const int MaxMessageLength = 4000;
    private readonly ApplicationDbContext _db;
    private readonly IExistingInvestorMatcher _matcher;

    public ReinvestmentRequestService(ApplicationDbContext db, IExistingInvestorMatcher matcher)
    {
        _db = db;
        _matcher = matcher;
    }

    public async Task<(ReinvestmentRequest Request, ExistingInvestorMatch Match, bool IsNew)?> RecordAsync(ReinvestmentEnquiry e, CancellationToken ct = default)
    {
        var match = await _matcher.FindAsync(e.CompanyId, e.Phone, e.Email, null, ct);
        if (!match.Matched) return null;

        var normPhone = ContactNormalizer.NormalizePhone(e.Phone);
        var normEmail = ContactNormalizer.NormalizeEmail(e.Email);
        var stamp = DateTime.UtcNow;
        var text = string.IsNullOrWhiteSpace(e.Message) ? null : e.Message.Trim();

        // The same person enquiring again while a request is still waiting: one request, counted.
        var pending = await _db.ReinvestmentRequests
            .Where(r => r.CompanyId == e.CompanyId && r.Status == "Pending" &&
                        ((normPhone != null && r.NormalizedPhone == normPhone) ||
                         (normEmail != null && r.NormalizedEmail == normEmail)))
            .OrderByDescending(r => r.CreatedAt)
            .FirstOrDefaultAsync(ct);
        if (pending != null)
        {
            pending.EnquiryCount += 1;
            pending.LastEnquiryAt = stamp;
            if (text != null)
            {
                var combined = string.IsNullOrWhiteSpace(pending.Message) ? text : $"{pending.Message}\n\n[{stamp:dd/MM/yyyy}] {text}";
                pending.Message = combined.Length > MaxMessageLength ? combined[..MaxMessageLength] : combined;
            }
            await _db.SaveChangesAsync(ct);
            return (pending, match, false);
        }

        var request = new ReinvestmentRequest
        {
            CompanyId = e.CompanyId,
            Source = string.IsNullOrWhiteSpace(e.Source) ? "Website" : e.Source.Trim(),
            Name = string.IsNullOrWhiteSpace(e.Name) ? (match.Name ?? "Unknown") : e.Name.Trim(),
            Phone = (e.Phone ?? string.Empty).Trim(),
            Email = (e.Email ?? string.Empty).Trim(),
            NormalizedPhone = normPhone,
            NormalizedEmail = normEmail,
            City = e.City?.Trim(),
            InvestmentAmount = e.InvestmentAmount?.Trim(),
            Message = text != null && text.Length > MaxMessageLength ? text[..MaxMessageLength] : text,
            MatchKind = match.Kind,
            MatchConfidence = match.Confidence,
            MatchedBy = string.Join(",", match.MatchedBy),
            InvestorId = match.InvestorId,
            KycId = match.KycId,
            CustomerId = match.CustomerId,
            PreviousIrmId = match.PreviousIrmId,
            Status = "Pending",
            CreatedAt = stamp,
            LastEnquiryAt = stamp,
        };
        _db.ReinvestmentRequests.Add(request);
        await _db.SaveChangesAsync(ct);
        return (request, match, true);
    }
}
