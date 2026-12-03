using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using backend.Configuration;
using Microsoft.Extensions.Options;

namespace backend.Services.Callyzer;

/// <summary>
/// Callyzer REST API v2.3 (https://developers.callyzer.co/v2.3/).
/// Auth: Authorization: Bearer {ApiToken}. Rate limit: one request per two seconds (429 otherwise).
/// </summary>
public class CallyzerApiClient
{
    private static readonly SemaphoreSlim Gate = new(1, 1);
    private static DateTime _lastCallUtc = DateTime.MinValue;

    private readonly IHttpClientFactory _httpFactory;
    private readonly CallyzerSettings _settings;
    private readonly ILogger<CallyzerApiClient> _logger;

    public CallyzerApiClient(IHttpClientFactory httpFactory, IOptions<CallyzerSettings> settings, ILogger<CallyzerApiClient> logger)
    {
        _httpFactory = httpFactory;
        _settings = settings.Value;
        _logger = logger;
    }

    /// <summary>
    /// All phone calls between the two times (POST /call-log/history/stream, NDJSON).
    /// Callyzer allows at most 180 days per request.
    /// </summary>
    public async Task<List<CallyzerCallLog>> FetchHistoryAsync(DateTime fromUtc, DateTime toUtc, CancellationToken ct)
    {
        if (!_settings.HasApi) throw new InvalidOperationException("Callyzer API is not configured (Callyzer__Enabled / Callyzer__ApiToken).");

        var body = JsonSerializer.Serialize(new
        {
            call_from = new DateTimeOffset(DateTime.SpecifyKind(fromUtc, DateTimeKind.Utc)).ToUnixTimeSeconds(),
            call_to = new DateTimeOffset(DateTime.SpecifyKind(toUtc, DateTimeKind.Utc)).ToUnixTimeSeconds(),
            call_method = "PhoneCall",
            call_mode = "Voice",
        });

        var calls = new List<CallyzerCallLog>();
        using var response = await SendAsync(() =>
        {
            var req = new HttpRequestMessage(HttpMethod.Post, Url("call-log/history/stream"))
            {
                Content = new StringContent(body, Encoding.UTF8, "application/json")
            };
            req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/x-ndjson"));
            return req;
        }, ct);

        await using var stream = await response.Content.ReadAsStreamAsync(ct);
        using var reader = new StreamReader(stream);
        string? line;
        while ((line = await reader.ReadLineAsync(ct)) != null)
        {
            if (string.IsNullOrWhiteSpace(line)) continue;
            JsonElement record;
            try { record = JsonDocument.Parse(line).RootElement.Clone(); }
            catch (JsonException) { _logger.LogWarning("Callyzer stream: skipped a line that is not JSON"); continue; }

            if (record.ValueKind == JsonValueKind.Object && record.TryGetProperty("type", out var t) && t.GetString() == "END")
                break;
            // Some responses wrap the record as { "result": {...} }.
            if (record.ValueKind == JsonValueKind.Object && record.TryGetProperty("result", out var inner) && inner.ValueKind == JsonValueKind.Object)
                record = inner;
            if (record.ValueKind == JsonValueKind.Object)
                calls.Add(CallyzerCallLog.FromStreamRecord(record));
        }
        return calls;
    }

    private string Url(string path) => _settings.BaseUrl.TrimEnd('/') + "/" + path;

    /// <summary>Sends one request, keeping to the 1-per-2-seconds limit and retrying once on 429.</summary>
    private async Task<HttpResponseMessage> SendAsync(Func<HttpRequestMessage> build, CancellationToken ct)
    {
        var http = _httpFactory.CreateClient("Callyzer");
        for (var attempt = 0; ; attempt++)
        {
            await Gate.WaitAsync(ct);
            try
            {
                var wait = _lastCallUtc.AddSeconds(2.1) - DateTime.UtcNow;
                if (wait > TimeSpan.Zero) await Task.Delay(wait, ct);
                _lastCallUtc = DateTime.UtcNow;
            }
            finally { Gate.Release(); }

            var req = build();
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _settings.ApiToken);
            var response = await http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);

            if (response.StatusCode == HttpStatusCode.TooManyRequests && attempt == 0)
            {
                var retryAfter = response.Headers.RetryAfter?.Delta ?? TimeSpan.FromSeconds(3);
                response.Dispose();
                await Task.Delay(retryAfter, ct);
                continue;
            }
            if (!response.IsSuccessStatusCode)
            {
                var text = await response.Content.ReadAsStringAsync(ct);
                response.Dispose();
                throw new HttpRequestException($"Callyzer {(int)response.StatusCode}: {Shorten(text)}", null, response.StatusCode);
            }
            return response;
        }
    }

    private static string Shorten(string s) => s.Length <= 300 ? s : s[..300] + "…";
}
