namespace backend.Models.Entities;

/// <summary>
/// An enquiry (website, Meta Ads, walk-in, manual) from somebody who is already known to the company as an investor,
/// a KYC in progress or a customer. It does not create a second lead: it waits here for an admin to decide which IRM
/// follows it up.
/// </summary>
public class ReinvestmentRequest
{
    public int Id { get; set; }
    public int CompanyId { get; set; }

    /// <summary>Website | Meta Ads | Walk-in | Manual</summary>
    public string Source { get; set; } = "Website";

    public string Name { get; set; } = string.Empty;
    public string Phone { get; set; } = string.Empty;
    public string Email { get; set; } = string.Empty;
    public string? NormalizedPhone { get; set; }
    public string? NormalizedEmail { get; set; }
    public string? City { get; set; }
    public string? InvestmentAmount { get; set; }
    public string? Message { get; set; }

    /// <summary>How many times the same person enquired while this request was waiting.</summary>
    public int EnquiryCount { get; set; } = 1;
    public DateTime LastEnquiryAt { get; set; } = DateTime.UtcNow;

    // What the match found (a snapshot taken when the enquiry arrived)
    /// <summary>Investor | InProcess | Customer</summary>
    public string MatchKind { get; set; } = "Investor";
    /// <summary>high | medium</summary>
    public string MatchConfidence { get; set; } = "medium";
    /// <summary>Comma separated: phone, email, pan</summary>
    public string MatchedBy { get; set; } = string.Empty;
    public int? InvestorId { get; set; }
    public int? KycId { get; set; }
    public int? CustomerId { get; set; }
    public int? PreviousIrmId { get; set; }

    /// <summary>Pending | Assigned | Dismissed | Merged</summary>
    public string Status { get; set; } = "Pending";
    public int? AssignedIrmId { get; set; }
    public int? DecidedById { get; set; }
    public DateTime? DecidedAt { get; set; }
    public string? DecisionNote { get; set; }

    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}
