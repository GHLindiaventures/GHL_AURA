using System.Globalization;
using System.Text.Json;
using backend.Data;
using backend.Helpers;
using backend.Models.Entities;
using Microsoft.EntityFrameworkCore;

namespace backend.Services.Implementations;

public class SuggestedInvestmentAmount
{
    public decimal Amount { get; set; }
    /// <summary>Human readable origin, shown next to the pre-filled value.</summary>
    public string Source { get; set; } = string.Empty;
}

/// <summary>
/// Keeps one row per investment of an investor (first investment, then each reinvestment) and finds an amount
/// that is already known for a person, so the Opportunities screen can offer it instead of an empty box.
/// </summary>
public static class InvestmentLedger
{
    /// <summary>The investor a deal belongs to: through its KYC, or the investor id the deal was converted with.</summary>
    public static async Task<int?> ResolveInvestorIdAsync(ApplicationDbContext db, GhlDeal deal, CancellationToken ct)
    {
        if (deal.KycId.HasValue)
        {
            var investorId = await db.InvestorKycs.AsNoTracking()
                .Where(k => k.Id == deal.KycId.Value && k.CompanyId == deal.CompanyId)
                .Select(k => (int?)k.InvestorId)
                .FirstOrDefaultAsync(ct);
            if (investorId.HasValue && investorId.Value > 0) return investorId;
        }

        if (deal.CustomerId.HasValue)
        {
            var id = deal.CustomerId.Value;
            var exists = await db.Investors.AsNoTracking().AnyAsync(i => i.Id == id && i.CompanyId == deal.CompanyId, ct);
            if (exists) return id;
        }
        return null;
    }

    /// <summary>
    /// Called when a deal moves to "converted". The first investment of an investor is recorded as First, every
    /// later one as Reinvestment, and the investor's committed amount becomes the total (it is never overwritten).
    /// Returns null when the investor cannot be identified or there is no amount.
    /// </summary>
    public static async Task<InvestorInvestment?> RecordConversionAsync(ApplicationDbContext db, GhlDeal deal, int? recordedById, CancellationToken ct)
    {
        if (deal.Value <= 0) return null;
        var investorId = await ResolveInvestorIdAsync(db, deal, ct);
        if (!investorId.HasValue) return null;

        var already = await db.InvestorInvestments.CountAsync(i => i.CompanyId == deal.CompanyId && i.InvestorId == investorId.Value, ct);
        var row = new InvestorInvestment
        {
            CompanyId = deal.CompanyId,
            InvestorId = investorId.Value,
            DealId = deal.Id,
            Amount = deal.Value,
            Kind = already == 0 ? "First" : "Reinvestment",
            RecordedById = recordedById,
            CreatedAt = DateTime.UtcNow,
        };
        db.InvestorInvestments.Add(row);
        await db.SaveChangesAsync(ct);

        var total = await db.InvestorInvestments
            .Where(i => i.CompanyId == deal.CompanyId && i.InvestorId == investorId.Value)
            .SumAsync(i => i.Amount, ct);
        var investor = await db.Investors.FirstOrDefaultAsync(i => i.Id == investorId.Value && i.CompanyId == deal.CompanyId, ct);
        if (investor != null)
        {
            investor.CommittedAum = total.ToString("0.##", CultureInfo.InvariantCulture);
            investor.UpdatedAt = DateTime.UtcNow;
            await db.SaveChangesAsync(ct);
        }
        return row;
    }

    /// <summary>First amount that is already known for the person behind this deal (never saved, only suggested).</summary>
    public static async Task<SuggestedInvestmentAmount?> SuggestAsync(ApplicationDbContext db, GhlDeal deal, CancellationToken ct)
    {
        var companyId = deal.CompanyId;
        var investorId = await ResolveInvestorIdAsync(db, deal, ct);

        // 1. what the person last invested
        if (investorId.HasValue)
        {
            var last = await db.InvestorInvestments.AsNoTracking()
                .Where(i => i.CompanyId == companyId && i.InvestorId == investorId.Value && i.Amount > 0)
                .OrderByDescending(i => i.CreatedAt)
                .Select(i => new { i.Amount, i.Kind })
                .FirstOrDefaultAsync(ct);
            if (last != null)
                return new SuggestedInvestmentAmount { Amount = last.Amount, Source = last.Kind == "First" ? "their first recorded investment" : "their last reinvestment" };

            var committed = await db.Investors.AsNoTracking()
                .Where(i => i.Id == investorId.Value && i.CompanyId == companyId)
                .Select(i => i.CommittedAum)
                .FirstOrDefaultAsync(ct);
            var committedAmount = ParseAmount(committed);
            if (committedAmount > 0)
                return new SuggestedInvestmentAmount { Amount = committedAmount, Source = "the investor record" };
        }

        // 2. what was entered on the lead, found through the same phone / e-mail (or the deal's own link)
        string? phone = null, email = null;
        if (deal.KycId.HasValue)
        {
            var kyc = await db.InvestorKycs.AsNoTracking()
                .Where(k => k.Id == deal.KycId.Value && k.CompanyId == companyId)
                .Select(k => new { k.Phone, k.Email })
                .FirstOrDefaultAsync(ct);
            phone = ContactNormalizer.NormalizePhone(kyc?.Phone);
            email = ContactNormalizer.NormalizeEmail(kyc?.Email);
        }
        var customerRef = deal.CustomerId;
        var leadJsons = await db.Leads.AsNoTracking()
            .Where(l => l.CompanyId == companyId &&
                        ((customerRef.HasValue && l.Id == customerRef.Value) ||
                         (phone != null && l.NormalizedPhone == phone) ||
                         (email != null && l.NormalizedEmail == email)))
            .OrderByDescending(l => l.Id)
            .Select(l => l.CustomFieldsJson)
            .ToListAsync(ct);
        foreach (var json in leadJsons)
        {
            var amount = AmountFromCustomFields(json);
            if (amount > 0) return new SuggestedInvestmentAmount { Amount = amount, Source = "the amount given on the lead" };
        }

        // 3. another deal of the same person
        if (deal.KycId.HasValue || deal.CustomerId.HasValue)
        {
            var kycId = deal.KycId;
            var other = await db.GhlDeals.AsNoTracking()
                .Where(d => d.CompanyId == companyId && d.Id != deal.Id && d.Value > 0 &&
                            ((kycId.HasValue && d.KycId == kycId.Value) || (customerRef.HasValue && d.CustomerId == customerRef.Value)))
                .OrderByDescending(d => d.UpdatedAt ?? d.CreatedAt)
                .Select(d => d.Value)
                .FirstOrDefaultAsync(ct);
            if (other > 0) return new SuggestedInvestmentAmount { Amount = other, Source = "another deal of this person" };
        }
        return null;
    }

    private static decimal AmountFromCustomFields(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return 0;
        try
        {
            using var doc = JsonDocument.Parse(json);
            foreach (var name in new[] { "investmentAmount", "Investment Amount" })
            {
                if (doc.RootElement.ValueKind == JsonValueKind.Object && doc.RootElement.TryGetProperty(name, out var v))
                {
                    var text = v.ValueKind == JsonValueKind.Number ? v.GetRawText() : v.GetString();
                    var parsed = ParseAmount(text);
                    if (parsed > 0) return parsed;
                }
            }
        }
        catch (JsonException) { /* an unreadable blob simply has no amount */ }
        return 0;
    }

    /// <summary>"5000000", "50,00,000" or "₹ 50,00,000" give a number. Text such as "5 Cr" is not guessed at.</summary>
    internal static decimal ParseAmount(string? text)
    {
        if (string.IsNullOrWhiteSpace(text)) return 0;
        var cleaned = new string(text.Where(c => char.IsDigit(c) || c == '.').ToArray());
        var hasWords = text.Any(char.IsLetter);
        if (hasWords || cleaned.Length == 0) return 0;
        return decimal.TryParse(cleaned, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var v) && v > 0 ? v : 0;
    }
}
