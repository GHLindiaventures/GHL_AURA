using backend.Configuration;
using backend.Data;
using backend.Helpers;
using backend.Models.Entities;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace backend.Services.Callyzer;

public sealed record CallyzerIngestResult(int Received, int Created, int Updated, int SkippedNoRep, int SkippedInvalid, IReadOnlyList<string> UnknownRepNumbers);

/// <summary>
/// Saves Callyzer calls as call_records. Each call is matched to:
///   - the rep: the app user in the company whose Phone matches the Callyzer employee number (last 10 digits);
///     calls from numbers no user has are skipped and reported, never guessed;
///   - the lead / customer: by the client number, preferring one assigned to that rep.
/// A call is stored once per Callyzer id; a re-delivery only refreshes the provider's fields
/// (duration, recording, note) and never touches the rep's wrap-up (disposition, notes).
/// </summary>
public class CallyzerIngestionService
{
    public const string ProviderName = "callyzer";

    private readonly ApplicationDbContext _db;
    private readonly CallyzerSettings _settings;
    private readonly ILogger<CallyzerIngestionService> _logger;

    public CallyzerIngestionService(ApplicationDbContext db, IOptions<CallyzerSettings> settings, ILogger<CallyzerIngestionService> logger)
    {
        _db = db;
        _settings = settings.Value;
        _logger = logger;
    }

    public async Task<CallyzerIngestResult> IngestAsync(IReadOnlyList<CallyzerCallLog> calls, CancellationToken ct)
    {
        var companyId = _settings.CompanyId;
        var zone = ResolveZone(_settings.TimeZone);
        int created = 0, updated = 0, noRep = 0, invalid = 0;
        var unknownReps = new HashSet<string>();

        var valid = calls.Where(c => !string.IsNullOrWhiteSpace(c.Id)).GroupBy(c => c.Id).Select(g => g.Last()).ToList();
        invalid = calls.Count - valid.Count;
        if (valid.Count == 0)
            return new CallyzerIngestResult(calls.Count, 0, 0, 0, invalid, Array.Empty<string>());

        // Reps: app users of this company keyed by the last 10 digits of their phone.
        var users = await _db.Users.AsNoTracking()
            .Where(u => u.CompanyId == companyId && u.Phone != null && u.Phone != "")
            .Select(u => new { u.Id, u.Phone, u.Status })
            .ToListAsync(ct);
        var repByPhone = new Dictionary<string, int>();
        foreach (var u in users.OrderBy(u => u.Status == backend.Models.Enums.UserStatus.Active ? 0 : 1))
        {
            var key = ContactNormalizer.NormalizePhone(u.Phone);
            if (key != null) repByPhone.TryAdd(key, u.Id);
        }

        var ids = valid.Select(c => c.Id).ToList();
        var existing = await _db.CallRecords
            .Where(r => r.CompanyId == companyId && r.Provider == ProviderName && r.ExternalCallId != null && ids.Contains(r.ExternalCallId))
            .ToDictionaryAsync(r => r.ExternalCallId!, ct);

        foreach (var call in valid)
        {
            var repKey = ContactNormalizer.NormalizePhone(call.EmpNumber);
            if (repKey == null || !repByPhone.TryGetValue(repKey, out var agentId))
            {
                noRep++;
                if (!string.IsNullOrWhiteSpace(call.EmpNumber)) unknownReps.Add(call.EmpNumber);
                continue;
            }

            if (existing.TryGetValue(call.Id, out var record))
            {
                var changed = false;
                if (call.Duration > 0 && record.Duration != call.Duration) { record.Duration = call.Duration; changed = true; }
                if (!string.IsNullOrWhiteSpace(call.RecordingUrl) && record.RecordingUrl != call.RecordingUrl) { record.RecordingUrl = call.RecordingUrl; changed = true; }
                if (changed) updated++;
                continue;
            }

            var clientKey = ContactNormalizer.NormalizePhone(call.ClientNumber);
            Lead? lead = null;
            Customer? customer = null;
            if (clientKey != null)
            {
                lead = await _db.Leads.AsNoTracking()
                    .Where(l => l.CompanyId == companyId && (l.NormalizedPhone == clientKey || l.Phone.Contains(clientKey)))
                    .OrderByDescending(l => l.AssignedAgentId == agentId)
                    .ThenByDescending(l => l.CreatedAt)
                    .FirstOrDefaultAsync(ct);
                customer = await _db.Customers.AsNoTracking()
                    .Where(c => c.CompanyId == companyId && (c.NormalizedPhone == clientKey || c.Phone.Contains(clientKey)))
                    .OrderByDescending(c => c.AssignedAgentId == agentId)
                    .FirstOrDefaultAsync(ct);
            }

            var type = call.CallType.Trim().ToLowerInvariant();
            var notes = call.Note ?? string.Empty;
            if (string.Equals(call.CallMethod, "WhatsAppCall", StringComparison.OrdinalIgnoreCase))
                notes = string.IsNullOrEmpty(notes) ? "[WhatsApp call]" : $"[WhatsApp call] {notes}";

            record = new CallRecord
            {
                CompanyId = companyId,
                AgentId = agentId,
                Provider = ProviderName,
                ExternalCallId = call.Id,
                ContactName = Truncate(lead?.Name ?? customer?.Name ?? call.ClientName ?? call.ClientPhoneDisplay, 150),
                ContactPhone = Truncate(call.ClientPhoneDisplay, 50),
                Direction = type == "outgoing" ? "outbound" : "inbound",
                Duration = call.Duration,
                // Missed / rejected calls need no wrap-up; answered ones wait for the rep's disposition.
                Disposition = type switch { "missed" => "Missed", "rejected" => "Rejected", _ => string.Empty },
                Notes = notes,
                RecordingUrl = string.IsNullOrWhiteSpace(call.RecordingUrl) ? null : Truncate(call.RecordingUrl, 512),
                LeadId = lead?.Id,
                CustomerId = customer?.Id,
                LeadStatusAtCall = lead?.Status,
                Timestamp = call.StartedAtUtc(zone) ?? DateTime.UtcNow,
                CreatedAt = DateTime.UtcNow,
            };
            _db.CallRecords.Add(record);
            existing[call.Id] = record;
            created++;
        }

        try
        {
            await _db.SaveChangesAsync(ct);
        }
        catch (DbUpdateException ex)
        {
            // The webhook and the periodic sync can deliver the same call at the same moment; the unique
            // index keeps one. Retry once, adding only what is still missing.
            _logger.LogWarning(ex, "Callyzer save collided with a concurrent delivery; retrying the new calls one by one");
            var pending = _db.ChangeTracker.Entries<CallRecord>().Where(e => e.State == EntityState.Added).Select(e => e.Entity).ToList();
            _db.ChangeTracker.Clear();
            created = 0;
            foreach (var r in pending)
            {
                var already = await _db.CallRecords.AnyAsync(x => x.CompanyId == r.CompanyId && x.Provider == ProviderName && x.ExternalCallId == r.ExternalCallId, ct);
                if (already) continue;
                _db.CallRecords.Add(r);
                try { await _db.SaveChangesAsync(ct); created++; }
                catch (DbUpdateException) { _db.ChangeTracker.Clear(); }
            }
        }

        if (unknownReps.Count > 0)
            _logger.LogWarning("Callyzer: {Count} call(s) skipped; no app user has phone {Numbers}. Set the rep's phone in the app to match their Callyzer number.",
                noRep, string.Join(", ", unknownReps.Select(Mask)));

        return new CallyzerIngestResult(calls.Count, created, updated, noRep, invalid, unknownReps.Select(Mask).ToList());
    }

    private static string Truncate(string value, int max) => value.Length <= max ? value : value[..max];

    /// <summary>Shows only the last 4 digits, for logs and API responses.</summary>
    private static string Mask(string number)
    {
        var digits = new string(number.Where(char.IsDigit).ToArray());
        return digits.Length <= 4 ? "****" : $"******{digits[^4..]}";
    }

    internal static TimeZoneInfo ResolveZone(string? id)
    {
        foreach (var candidate in new[] { id, "Asia/Kolkata", "India Standard Time" })
        {
            if (string.IsNullOrWhiteSpace(candidate)) continue;
            try { return TimeZoneInfo.FindSystemTimeZoneById(candidate); } catch { }
        }
        return TimeZoneInfo.CreateCustomTimeZone("IST", TimeSpan.FromMinutes(330), "IST", "IST");
    }
}
