using System.Globalization;
using System.Text.Json;

namespace backend.Services.Callyzer;

/// <summary>
/// One call from Callyzer, flattened. The webhook nests calls under each employee
/// ([{ emp_number, call_logs: [...] }]); the history stream sends one call per line with the
/// employee fields on the call itself. Both are read into this shape.
/// Callyzer is loose with types (duration is "30" in the webhook, 30 in the API), so values are
/// read leniently.
/// </summary>
public sealed record CallyzerCallLog
{
    public string Id { get; init; } = string.Empty;
    public string? EmpName { get; init; }
    public string? EmpCountryCode { get; init; }
    public string EmpNumber { get; init; } = string.Empty;
    public string? ClientName { get; init; }
    public string? ClientCountryCode { get; init; }
    public string ClientNumber { get; init; } = string.Empty;
    public int Duration { get; init; }
    /// <summary>Incoming, Outgoing, Missed or Rejected.</summary>
    public string CallType { get; init; } = string.Empty;
    public string? CallDate { get; init; }
    public string? CallTime { get; init; }
    public string? Note { get; init; }
    public string? RecordingUrl { get; init; }
    /// <summary>PhoneCall or WhatsAppCall.</summary>
    public string? CallMethod { get; init; }

    /// <summary>Reads the webhook body: an array of employees, each with call_logs.</summary>
    public static List<CallyzerCallLog> FromWebhook(JsonElement root)
    {
        var result = new List<CallyzerCallLog>();
        var employees = root.ValueKind == JsonValueKind.Array
            ? root.EnumerateArray().ToList()
            : root.ValueKind == JsonValueKind.Object ? new List<JsonElement> { root } : new List<JsonElement>();

        foreach (var emp in employees)
        {
            if (emp.ValueKind != JsonValueKind.Object) continue;
            if (!emp.TryGetProperty("call_logs", out var logs) || logs.ValueKind != JsonValueKind.Array) continue;
            foreach (var log in logs.EnumerateArray())
            {
                if (log.ValueKind == JsonValueKind.Object)
                    result.Add(Read(log, emp));
            }
        }
        return result;
    }

    /// <summary>Reads one record of the history stream (employee fields are on the call).</summary>
    public static CallyzerCallLog FromStreamRecord(JsonElement log) => Read(log, log);

    private static CallyzerCallLog Read(JsonElement log, JsonElement emp) => new()
    {
        Id = Str(log, "id") ?? string.Empty,
        EmpName = Str(emp, "emp_name"),
        EmpCountryCode = Str(emp, "emp_country_code"),
        EmpNumber = Str(emp, "emp_number") ?? string.Empty,
        ClientName = Str(log, "client_name"),
        ClientCountryCode = Str(log, "client_country_code"),
        ClientNumber = Str(log, "client_number") ?? string.Empty,
        Duration = Int(log, "duration"),
        CallType = Str(log, "call_type") ?? string.Empty,
        CallDate = Str(log, "call_date"),
        CallTime = Str(log, "call_time"),
        Note = Str(log, "note"),
        RecordingUrl = Str(log, "call_recording_url"),
        CallMethod = Str(log, "call_method"),
    };

    /// <summary>The call's start time in UTC. call_date / call_time are in the account's time zone.</summary>
    public DateTime? StartedAtUtc(TimeZoneInfo zone)
    {
        if (string.IsNullOrWhiteSpace(CallDate)) return null;
        var text = $"{CallDate} {(string.IsNullOrWhiteSpace(CallTime) ? "00:00:00" : CallTime)}";
        if (!DateTime.TryParseExact(text, new[] { "yyyy-MM-dd HH:mm:ss", "yyyy-MM-dd HH:mm" }, CultureInfo.InvariantCulture, DateTimeStyles.None, out var local))
            return null;
        return TimeZoneInfo.ConvertTimeToUtc(DateTime.SpecifyKind(local, DateTimeKind.Unspecified), zone);
    }

    /// <summary>Client number with its country code, e.g. +91 9876543210 (for display and SMS).</summary>
    public string ClientPhoneDisplay =>
        string.IsNullOrWhiteSpace(ClientCountryCode) ? ClientNumber : $"+{ClientCountryCode.TrimStart('+')} {ClientNumber}";

    private static string? Str(JsonElement e, string name)
    {
        if (e.ValueKind != JsonValueKind.Object || !e.TryGetProperty(name, out var v)) return null;
        var s = v.ValueKind switch
        {
            JsonValueKind.String => v.GetString(),
            JsonValueKind.Number => v.GetRawText(),
            JsonValueKind.True => "true",
            JsonValueKind.False => "false",
            _ => null
        };
        return string.IsNullOrWhiteSpace(s) ? null : s.Trim();
    }

    private static int Int(JsonElement e, string name)
    {
        if (e.ValueKind != JsonValueKind.Object || !e.TryGetProperty(name, out var v)) return 0;
        if (v.ValueKind == JsonValueKind.Number && v.TryGetInt32(out var n)) return Math.Max(0, n);
        if (v.ValueKind == JsonValueKind.String && int.TryParse(v.GetString(), NumberStyles.Integer, CultureInfo.InvariantCulture, out var p)) return Math.Max(0, p);
        return 0;
    }
}
