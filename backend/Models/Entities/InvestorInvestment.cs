namespace backend.Models.Entities;

/// <summary>
/// One recorded investment of an investor. The first one is "First"; every later one is a "Reinvestment".
/// Written when a deal reaches the converted stage, so a second investment adds a row instead of overwriting the first.
/// </summary>
public class InvestorInvestment
{
    public int Id { get; set; }
    public int CompanyId { get; set; }
    public int InvestorId { get; set; }
    public int? DealId { get; set; }
    public decimal Amount { get; set; }

    /// <summary>First | Reinvestment</summary>
    public string Kind { get; set; } = "First";

    public int? RecordedById { get; set; }
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}
