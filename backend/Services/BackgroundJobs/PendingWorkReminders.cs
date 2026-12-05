using System.Globalization;
using backend.Data;
using backend.Models.Entities;
using backend.Models.Enums;
using Microsoft.EntityFrameworkCore;

namespace backend.Services.BackgroundJobs;

public class ReminderSettings
{
    /// <summary>A KYC waiting longer than this many days is reported.</summary>
    public int KycPendingDays { get; set; } = 3;
    /// <summary>A lead with no follow-up / call / update for longer than this many days is reported.</summary>
    public int LeadIdleDays { get; set; } = 3;
    /// <summary>The same reminder is not repeated within this many days.</summary>
    public int RepeatDays { get; set; } = 2;
}

/// <summary>
/// Finds KYC records and leads that have been waiting too long and writes a notification for the person responsible.
/// Only adds notifications; never changes a lead, a KYC or a follow-up.
/// </summary>
public static class PendingWorkReminders
{
    public const string KycTitlePrefix = "KYC pending";
    public const string LeadTitlePrefix = "Lead needs a follow-up";
    private const string KycStageName = "qualified_investor";

    private static readonly string[] ClosedLeadStatuses =
    {
        "Junk", "Not Interested", "Converted", "Lost", "Other", "Wrong Number", "KYC In Progress", "In Opportunity",
    };

    public static async Task<List<Notification>> RunAsync(
        ApplicationDbContext db, int companyId, DateTime nowUtc, TimeZoneInfo tz, ReminderSettings settings, CancellationToken ct)
    {
        var created = new List<Notification>();
        var repeatCutoff = nowUtc.AddDays(-Math.Max(1, settings.RepeatDays));
        var recent = await db.Notifications.AsNoTracking()
            .Where(n => n.CompanyId == companyId && n.CreatedAt >= repeatCutoff &&
                        (n.Title.StartsWith(KycTitlePrefix) || n.Title.StartsWith(LeadTitlePrefix)))
            .Select(n => new { n.UserId, n.Title })
            .ToListAsync(ct);
        var sent = new HashSet<(int, string)>(recent.Select(r => (r.UserId, r.Title)));

        void Add(int userId, string title, string message, string link, string priority)
        {
            if (!sent.Add((userId, title))) return;
            var row = new Notification
            {
                CompanyId = companyId, UserId = userId, Title = title, Message = message, Type = "warning",
                Priority = priority, Link = link, SenderName = "System reminder", IsRead = false, CreatedAt = nowUtc,
            };
            db.Notifications.Add(row);
            created.Add(row);
        }

        await KycAsync(db, companyId, nowUtc, tz, settings, Add, ct);
        await LeadsAsync(db, companyId, nowUtc, tz, settings, Add, ct);

        if (created.Count > 0) await db.SaveChangesAsync(ct);
        return created;
    }

    private static async Task KycAsync(
        ApplicationDbContext db, int companyId, DateTime nowUtc, TimeZoneInfo tz, ReminderSettings s,
        Action<int, string, string, string, string> add, CancellationToken ct)
    {
        var waiting = new[] { KycStatus.Draft, KycStatus.LinkSent, KycStatus.ReuploadRequested, KycStatus.PendingReview };
        var cutoff = nowUtc.AddDays(-Math.Max(1, s.KycPendingDays));

        var rows = await db.InvestorKycs.AsNoTracking()
            .Where(k => k.CompanyId == companyId && waiting.Contains(k.Status))
            .Select(k => new
            {
                k.Id, k.InvestorId, k.InvestorName, k.Status, k.IrmId, k.CreatedAt, k.UpdatedAt, k.SubmittedAt, k.KycLinkSentAt,
            })
            .ToListAsync(ct);
        // Only KYCs that are still on the KYC page (their deal is at the Qualified Investor / KYC stage) are reported,
        // so the reminder never mentions someone the IRM cannot see in KYC.
        var kycIds = rows.Select(r => r.Id).ToList();
        var investorIdList = rows.Select(r => r.InvestorId).Distinct().ToList();
        var dealLinks = await db.GhlDeals.AsNoTracking()
            .Where(d => d.CompanyId == companyId && d.Stage == KycStageName &&
                        ((d.KycId != null && kycIds.Contains(d.KycId.Value)) || (d.CustomerId != null && investorIdList.Contains(d.CustomerId.Value))))
            .Select(d => new { d.KycId, d.CustomerId })
            .ToListAsync(ct);
        var kycOnPage = new HashSet<int>(dealLinks.Where(d => d.KycId.HasValue).Select(d => d.KycId!.Value));
        var investorOnPage = new HashSet<int>(dealLinks.Where(d => d.CustomerId.HasValue).Select(d => d.CustomerId!.Value));
        rows = rows.Where(r => kycOnPage.Contains(r.Id) || investorOnPage.Contains(r.InvestorId)).ToList();

        var investorIds = rows.Select(r => r.InvestorId).Distinct().ToList();
        var investorIrm = await db.Investors.AsNoTracking()
            .Where(i => i.CompanyId == companyId && investorIds.Contains(i.Id) && i.AssignedIrmId != null)
            .ToDictionaryAsync(i => i.Id, i => i.AssignedIrmId!.Value, ct);

        var activeUsers = await ActiveUserIdsAsync(db, companyId, ct);

        foreach (var k in rows)
        {
            var since = k.Status == KycStatus.PendingReview
                ? (k.SubmittedAt ?? k.UpdatedAt ?? k.CreatedAt)
                : (k.UpdatedAt ?? k.KycLinkSentAt ?? k.CreatedAt);
            if (since > cutoff) continue;

            var owner = k.IrmId ?? (investorIrm.TryGetValue(k.InvestorId, out var inv) ? inv : (int?)null);
            if (!owner.HasValue || !activeUsers.Contains(owner.Value)) continue;

            var days = (int)Math.Floor((nowUtc - since).TotalDays);
            var what = k.Status switch
            {
                KycStatus.Draft => "has not been sent to the customer yet",
                KycStatus.LinkSent => "was sent to the customer and is still not submitted",
                KycStatus.ReuploadRequested => "is waiting for the customer to re-upload documents",
                _ => "was submitted and is waiting for your review",
            };
            var name = string.IsNullOrWhiteSpace(k.InvestorName) ? $"KYC #{k.Id}" : k.InvestorName.Trim();
            add(owner.Value,
                $"{KycTitlePrefix}: {name} (#{k.Id})",
                $"The KYC for {name} {what}. It has been pending for {days} day{(days == 1 ? "" : "s")} (since {Local(since, tz)}). Please follow up so it is completed.",
                "kyc", days >= s.KycPendingDays * 2 ? "high" : "normal");
        }
    }

    private static async Task LeadsAsync(
        ApplicationDbContext db, int companyId, DateTime nowUtc, TimeZoneInfo tz, ReminderSettings s,
        Action<int, string, string, string, string> add, CancellationToken ct)
    {
        var idleCutoff = nowUtc.AddDays(-Math.Max(1, s.LeadIdleDays));
        var lookback = nowUtc.AddDays(-120);

        var leads = await db.Leads.AsNoTracking()
            .Where(l => l.CompanyId == companyId && l.AssignedAgentId != null && !ClosedLeadStatuses.Contains(l.Status) &&
                        l.AssignedAgent != null && l.AssignedAgent.Status == UserStatus.Active)
            .Select(l => new
            {
                l.Id, l.Name, l.Phone, l.Status, AgentId = l.AssignedAgentId!.Value,
                RoleCode = l.AssignedAgent!.Role != null ? l.AssignedAgent.Role.Code : null,
                l.AssignedAt, l.CreatedAt, l.UpdatedAt,
            })
            .ToListAsync(ct);
        if (leads.Count == 0) return;

        var followups = await db.Followups.AsNoTracking()
            .Where(f => f.CompanyId == companyId && (f.LeadId != null || f.ContactType == "lead") &&
                        (f.Status == FollowupStatus.Pending || f.CreatedAt >= lookback))
            .Select(f => new { f.LeadId, f.ContactId, f.Status, f.ScheduledAt, f.Notes, f.CreatedAt, f.UpdatedAt, f.CompletedAt })
            .ToListAsync(ct);
        var byLead = followups
            .Select(f => new { LeadId = f.LeadId ?? (int.TryParse(f.ContactId, out var cid) ? cid : (int?)null), F = f })
            .Where(x => x.LeadId.HasValue)
            .ToLookup(x => x.LeadId!.Value, x => x.F);

        var lastCall = await db.CallRecords.AsNoTracking()
            .Where(c => c.CompanyId == companyId && c.LeadId != null && c.Timestamp >= lookback)
            .GroupBy(c => c.LeadId!.Value)
            .Select(g => new { LeadId = g.Key, At = g.Max(x => x.Timestamp) })
            .ToDictionaryAsync(x => x.LeadId, x => x.At, ct);

        foreach (var l in leads)
        {
            var role = l.RoleCode ?? string.Empty;
            if (role != "sales_executive" && role != "irm") continue;
            // A sales agent's "Interested" lead has been handed to an IRM, so it is not the agent's to chase.
            if (l.Status == "Interested" && role != "irm") continue;

            var mine = byLead[l.Id].ToList();
            var pending = mine.Where(f => f.Status == FollowupStatus.Pending).OrderBy(f => f.ScheduledAt).ToList();
            var overdue = pending.FirstOrDefault(f => f.ScheduledAt < nowUtc.AddDays(-1));
            var upcomingOrRecent = pending.Any(f => f.ScheduledAt >= nowUtc.AddDays(-1));

            string? message = null;
            var name = string.IsNullOrWhiteSpace(l.Name) ? $"Lead #{l.Id}" : l.Name.Trim();

            if (overdue != null)
            {
                var days = (int)Math.Floor((nowUtc - overdue.ScheduledAt).TotalDays);
                var note = string.IsNullOrWhiteSpace(overdue.Notes) ? "no note" : Trim(overdue.Notes, 120);
                message = $"{name} ({l.Phone}) has a follow-up that is {days} day{(days == 1 ? "" : "s")} overdue. Pending follow-up: due {Local(overdue.ScheduledAt, tz)} - {note}. Please call or reschedule it.";
            }
            else if (!upcomingOrRecent)
            {
                var last = new[]
                {
                    l.UpdatedAt ?? l.AssignedAt ?? l.CreatedAt,
                    l.AssignedAt ?? l.CreatedAt,
                    lastCall.TryGetValue(l.Id, out var c) ? c : DateTime.MinValue,
                    mine.Select(f => f.CompletedAt ?? f.UpdatedAt ?? f.CreatedAt).DefaultIfEmpty(DateTime.MinValue).Max(),
                }.Max();
                if (last > idleCutoff) continue;
                var days = (int)Math.Floor((nowUtc - last).TotalDays);
                message = $"{name} ({l.Phone}) has had no follow-up for {days} day{(days == 1 ? "" : "s")} (last activity {Local(last, tz)}) and no follow-up is scheduled. Pending follow-up: none. Please contact the lead or schedule a follow-up.";
            }

            if (message != null)
                add(l.AgentId, $"{LeadTitlePrefix}: {name} (#{l.Id})", message, "followups", overdue != null ? "high" : "normal");
        }
    }

    private static async Task<HashSet<int>> ActiveUserIdsAsync(ApplicationDbContext db, int companyId, CancellationToken ct)
        => (await db.Users.AsNoTracking().Where(u => u.CompanyId == companyId && u.Status == UserStatus.Active).Select(u => u.Id).ToListAsync(ct)).ToHashSet();

    private static string Trim(string text, int max)
    {
        var t = text.Replace("\r", " ").Replace("\n", " ").Trim();
        return t.Length <= max ? t : t[..max] + "…";
    }

    /// <summary>"3 Dec, 10:30 AM IST" in the company's own time zone.</summary>
    internal static string Local(DateTime utc, TimeZoneInfo tz)
    {
        var asUtc = DateTime.SpecifyKind(utc, DateTimeKind.Utc);
        var local = TimeZoneInfo.ConvertTimeFromUtc(asUtc, tz);
        var zone = tz.Id.Contains("Kolkata", StringComparison.OrdinalIgnoreCase) || tz.Id.Contains("India", StringComparison.OrdinalIgnoreCase)
            ? "IST"
            : (tz.BaseUtcOffset == TimeSpan.Zero ? "UTC" : $"UTC{(tz.BaseUtcOffset < TimeSpan.Zero ? "-" : "+")}{tz.BaseUtcOffset:hh\\:mm}");
        return $"{local.ToString("d MMM, h:mm tt", CultureInfo.InvariantCulture)} {zone}";
    }
}
