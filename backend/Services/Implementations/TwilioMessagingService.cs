using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using backend.Configuration;
using Microsoft.Extensions.Options;

namespace backend.Services.Implementations;

public record TwilioSendResult(bool Success, string? Sid, string Status, string FromNumber, string? ErrorCode, string? ErrorMessage);
public record TwilioStatusResult(bool Success, string Status, string? ErrorCode, string? ErrorMessage);

public interface ITwilioMessagingService
{
    bool SmsConfigured { get; }
    bool WhatsAppConfigured { get; }
    /// <summary>True when WhatsApp goes through Twilio's shared sandbox number (recipients must opt in first).</summary>
    bool WhatsAppIsSandbox { get; }
    /// <summary>E.164 number, or null if the input is not a plausible phone number. Ten-digit numbers are treated as Indian (+91).</summary>
    string? NormalizeNumber(string? raw);
    Task<TwilioSendResult> SendAsync(string channel, string toE164, string body, CancellationToken ct = default);
    Task<TwilioStatusResult> FetchMessageStatusAsync(string messageSid, CancellationToken ct = default);
}

/// <summary>Sends SMS and WhatsApp messages through the Twilio REST API (no SDK state, easy to test).</summary>
public class TwilioMessagingService : ITwilioMessagingService
{
    public const string SandboxWhatsAppNumber = "+14155238886";
    private readonly IHttpClientFactory _http;
    private readonly IOptionsMonitor<TwilioSettings> _options;
    private readonly ILogger<TwilioMessagingService> _logger;

    public TwilioMessagingService(IHttpClientFactory http, IOptionsMonitor<TwilioSettings> options, ILogger<TwilioMessagingService> logger)
    {
        _http = http; _options = options; _logger = logger;
    }

    private TwilioSettings S => _options.CurrentValue;

    // REST calls use the Auth Token when present (always valid for the account), else the API key pair.
    private (string user, string secret)? Credentials =>
        !string.IsNullOrWhiteSpace(S.AccountSid) && !string.IsNullOrWhiteSpace(S.AuthToken) ? (S.AccountSid, S.AuthToken)
        : !string.IsNullOrWhiteSpace(S.ApiKeySid) && !string.IsNullOrWhiteSpace(S.ApiKeySecret) ? (S.ApiKeySid, S.ApiKeySecret)
        : null;

    private string SmsFrom => !string.IsNullOrWhiteSpace(S.SmsFrom) ? S.SmsFrom.Trim() : S.CallerNumber.Trim();
    private string WhatsAppFrom => !string.IsNullOrWhiteSpace(S.WhatsAppFrom) ? S.WhatsAppFrom.Trim().Replace("whatsapp:", "") : SandboxWhatsAppNumber;

    public bool SmsConfigured => !string.IsNullOrWhiteSpace(S.AccountSid) && Credentials != null && !string.IsNullOrWhiteSpace(SmsFrom);
    public bool WhatsAppConfigured => !string.IsNullOrWhiteSpace(S.AccountSid) && Credentials != null;
    public bool WhatsAppIsSandbox => WhatsAppFrom == SandboxWhatsAppNumber;

    public string? NormalizeNumber(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;
        var trimmed = raw.Trim();
        var digits = new string(trimmed.Where(char.IsDigit).ToArray());
        if (digits.Length < 8) return null;
        if (trimmed.StartsWith('+')) return digits.Length <= 15 ? "+" + digits : null;
        if (digits.StartsWith("00")) { digits = digits[2..]; return digits.Length is >= 8 and <= 15 ? "+" + digits : null; }
        if (digits.Length == 10) return "+91" + digits;
        if (digits.Length == 11 && digits.StartsWith('0')) return "+91" + digits[1..];
        if (digits.Length == 12 && digits.StartsWith("91")) return "+" + digits;
        return digits.Length <= 15 ? "+" + digits : null;
    }

    public async Task<TwilioSendResult> SendAsync(string channel, string toE164, string body, CancellationToken ct = default)
    {
        var creds = Credentials;
        var isWhatsApp = string.Equals(channel, "whatsapp", StringComparison.OrdinalIgnoreCase);
        var fromNumber = isWhatsApp ? WhatsAppFrom : SmsFrom;
        if (creds == null || string.IsNullOrWhiteSpace(S.AccountSid) || string.IsNullOrWhiteSpace(fromNumber))
            return new TwilioSendResult(false, null, "failed", fromNumber, "not_configured", "Twilio is not configured for messaging (Account SID, Auth Token and a sender number are required).");

        var form = new Dictionary<string, string>
        {
            ["To"] = isWhatsApp ? "whatsapp:" + toE164 : toE164,
            ["From"] = isWhatsApp ? "whatsapp:" + fromNumber : fromNumber,
            ["Body"] = body,
        };
        if (!string.IsNullOrWhiteSpace(S.PublicBaseUrl) && Uri.TryCreate(S.PublicBaseUrl.Trim(), UriKind.Absolute, out var baseUri) && baseUri.Scheme == Uri.UriSchemeHttps)
        {
            form["StatusCallback"] = $"{baseUri.GetLeftPart(UriPartial.Authority)}/api/messages/status-callback";
        }

        var client = _http.CreateClient("TwilioApi");
        using var req = new HttpRequestMessage(HttpMethod.Post, $"https://api.twilio.com/2010-04-01/Accounts/{Uri.EscapeDataString(S.AccountSid)}/Messages.json")
        {
            Content = new FormUrlEncodedContent(form),
        };
        req.Headers.Authorization = new AuthenticationHeaderValue("Basic",
            Convert.ToBase64String(Encoding.ASCII.GetBytes($"{creds.Value.user}:{creds.Value.secret}")));

        try
        {
            using var res = await client.SendAsync(req, ct);
            var text = await res.Content.ReadAsStringAsync(ct);
            using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(text) ? "{}" : text);
            var root = doc.RootElement;
            string? Str(string name) => root.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
            string? Code() => root.TryGetProperty("code", out var c) && c.ValueKind == JsonValueKind.Number ? c.GetInt32().ToString()
                : root.TryGetProperty("error_code", out var e) && e.ValueKind == JsonValueKind.Number ? e.GetInt32().ToString() : null;

            if (res.IsSuccessStatusCode)
                return new TwilioSendResult(true, Str("sid"), Str("status") ?? "queued", fromNumber, null, null);

            var code = Code();
            _logger.LogWarning("Twilio {Channel} message refused: HTTP {Status} code {Code}", channel, (int)res.StatusCode, code);
            return new TwilioSendResult(false, null, "failed", fromNumber, code, FriendlyError(code, Str("message"), isWhatsApp));
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or JsonException)
        {
            _logger.LogWarning(ex, "Twilio {Channel} message could not be sent", channel);
            return new TwilioSendResult(false, null, "failed", fromNumber, "network", "Could not reach Twilio: " + ex.Message);
        }
    }

    public async Task<TwilioStatusResult> FetchMessageStatusAsync(string messageSid, CancellationToken ct = default)
    {
        var creds = Credentials;
        if (creds == null || string.IsNullOrWhiteSpace(S.AccountSid) || string.IsNullOrWhiteSpace(messageSid))
            return new TwilioStatusResult(false, "unknown", "not_configured", "Twilio is not configured.");

        var client = _http.CreateClient("TwilioApi");
        using var req = new HttpRequestMessage(HttpMethod.Get,
            $"https://api.twilio.com/2010-04-01/Accounts/{Uri.EscapeDataString(S.AccountSid)}/Messages/{Uri.EscapeDataString(messageSid.Trim())}.json");
        req.Headers.Authorization = new AuthenticationHeaderValue("Basic",
            Convert.ToBase64String(Encoding.ASCII.GetBytes($"{creds.Value.user}:{creds.Value.secret}")));

        try
        {
            using var res = await client.SendAsync(req, ct);
            var text = await res.Content.ReadAsStringAsync(ct);
            using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(text) ? "{}" : text);
            var root = doc.RootElement;
            string? Str(string name) => root.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
            string? Code() => root.TryGetProperty("error_code", out var e) && e.ValueKind == JsonValueKind.Number ? e.GetInt32().ToString() : null;

            if (!res.IsSuccessStatusCode)
                return new TwilioStatusResult(false, "unknown", Code(), Str("message") ?? "Could not fetch status.");

            return new TwilioStatusResult(true, Str("status") ?? "unknown", Code(), Str("error_message"));
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or JsonException)
        {
            _logger.LogWarning(ex, "Failed to fetch Twilio status for {MessageSid}", messageSid);
            return new TwilioStatusResult(false, "unknown", "network", "Could not reach Twilio.");
        }
    }

    private string FriendlyError(string? code, string? twilioMessage, bool whatsApp) => code switch
    {
        "21211" => "That phone number is not valid.",
        "21608" => "The Twilio account cannot message this number yet (trial accounts can only message verified numbers).",
        "21610" => "This person has opted out of messages from your number.",
        "21614" => "That number cannot receive SMS.",
        "63015" or "63016" when whatsApp => WhatsAppIsSandbox
            ? "WhatsApp sandbox: this person must first send the join code to the Twilio sandbox number on WhatsApp before they can receive messages."
            : "WhatsApp only allows free-form messages within 24 hours of the customer's last message; use an approved template otherwise.",
        "63007" when whatsApp => "The WhatsApp sender is not set up on this Twilio account.",
        "20003" => "Twilio rejected the credentials (check the Account SID and Auth Token).",
        _ => twilioMessage ?? "Twilio could not send the message.",
    };
}
