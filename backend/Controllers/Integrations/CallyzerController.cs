using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using backend.Configuration;
using backend.Data;
using backend.DTOs.Common;
using backend.Services.Callyzer;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace backend.Controllers.Integrations;

/// <summary>
/// Callyzer integration: calls made from the reps' own SIM phones.
///   POST /api/integrations/callyzer/webhook/{token}  Callyzer pushes call logs here (set in Callyzer:
///        Connectors > API &amp; Webhook > Webhook Config). The token in the URL is the shared secret.
///   POST /api/integrations/callyzer/sync             admin: pull calls for a date range from the API.
///   GET  /api/integrations/callyzer/status           admin: is it configured, how many calls synced.
/// </summary>
[ApiController]
[Route("api/integrations/callyzer")]
public class CallyzerController : ControllerBase
{
    private readonly CallyzerSettings _settings;
    private readonly CallyzerIngestionService _ingest;
    private readonly CallyzerApiClient _api;
    private readonly ApplicationDbContext _db;
    private readonly ILogger<CallyzerController> _logger;

    public CallyzerController(IOptions<CallyzerSettings> settings, CallyzerIngestionService ingest, CallyzerApiClient api,
        ApplicationDbContext db, ILogger<CallyzerController> logger)
    {
        _settings = settings.Value;
        _ingest = ingest;
        _api = api;
        _db = db;
        _logger = logger;
    }

    [HttpPost("webhook/{token}")]
    [AllowAnonymous]
    [RequestSizeLimit(5_000_000)]
    public async Task<IActionResult> Webhook(string token, CancellationToken ct)
    {
        if (!_settings.Enabled || string.IsNullOrWhiteSpace(_settings.WebhookToken) || !FixedTimeEquals(token, _settings.WebhookToken))
            return NotFound();

        // Callyzer's docs do not say how it sends its webhook "Secret"; log the header names (never values)
        // so the first real delivery shows it.
        _logger.LogInformation("Callyzer webhook received; headers: {Headers}", string.Join(", ", Request.Headers.Keys));

        JsonElement body;
        try
        {
            using var doc = await JsonDocument.ParseAsync(Request.Body, cancellationToken: ct);
            body = doc.RootElement.Clone();
        }
        catch (JsonException)
        {
            return BadRequest(new { message = "Body is not JSON." });
        }

        var calls = CallyzerCallLog.FromWebhook(body);
        var result = await _ingest.IngestAsync(calls, ct);
        _logger.LogInformation("Callyzer webhook: {Received} received, {Created} new, {Updated} updated, {NoRep} without a matching rep",
            result.Received, result.Created, result.Updated, result.SkippedNoRep);
        return Ok(new { message = "Success", result.Received, result.Created, result.Updated });
    }

    public sealed class SyncRequest
    {
        public DateTime? From { get; set; }
        public DateTime? To { get; set; }
    }

    [HttpPost("sync")]
    [Authorize(Roles = "company_admin,super_admin,admin,ghl_admin")]
    public async Task<ActionResult<ApiResponse<CallyzerIngestResult>>> Sync([FromBody] SyncRequest? req, CancellationToken ct)
    {
        if (!_settings.HasApi)
            return BadRequest(ApiResponse<CallyzerIngestResult>.FailureResult("Callyzer is not configured on the server (Callyzer__Enabled, Callyzer__ApiToken)."));

        var to = (req?.To ?? DateTime.UtcNow).ToUniversalTime();
        var from = (req?.From ?? to.AddDays(-1)).ToUniversalTime();
        if (from >= to) return BadRequest(ApiResponse<CallyzerIngestResult>.FailureResult("'from' must be before 'to'."));
        if ((to - from).TotalDays > 179) return BadRequest(ApiResponse<CallyzerIngestResult>.FailureResult("Callyzer allows at most 180 days per sync."));

        try
        {
            var calls = await _api.FetchHistoryAsync(from, to, ct);
            var result = await _ingest.IngestAsync(calls, ct);
            return Ok(ApiResponse<CallyzerIngestResult>.SuccessResult(result,
                $"{result.Created} new call(s), {result.Updated} updated, {result.SkippedNoRep} skipped (no rep with that phone)."));
        }
        catch (HttpRequestException ex)
        {
            _logger.LogWarning(ex, "Callyzer sync failed");
            return StatusCode(502, ApiResponse<CallyzerIngestResult>.FailureResult($"Callyzer API error: {ex.Message}"));
        }
    }

    [HttpGet("status")]
    [Authorize(Roles = "company_admin,super_admin,admin,ghl_admin")]
    public async Task<ActionResult<ApiResponse<object>>> Status(CancellationToken ct)
    {
        var q = _db.CallRecords.AsNoTracking().Where(c => c.CompanyId == _settings.CompanyId && c.Provider == CallyzerIngestionService.ProviderName);
        var total = await q.CountAsync(ct);
        var last = await q.OrderByDescending(c => c.Timestamp).Select(c => (DateTime?)c.Timestamp).FirstOrDefaultAsync(ct);
        var pendingWrapUp = await q.CountAsync(c => c.Disposition == "" && c.Duration > 0, ct);

        return Ok(ApiResponse<object>.SuccessResult(new
        {
            enabled = _settings.Enabled,
            apiConfigured = _settings.HasApi,
            webhookConfigured = _settings.Enabled && !string.IsNullOrWhiteSpace(_settings.WebhookToken),
            environment = _settings.BaseUrl.Contains("sandbox", StringComparison.OrdinalIgnoreCase) ? "sandbox" : "production",
            periodicSyncMinutes = _settings.SyncIntervalMinutes,
            companyId = _settings.CompanyId,
            syncedCalls = total,
            lastCallAt = last,
            pendingWrapUp,
        }, "Callyzer status"));
    }

    private static bool FixedTimeEquals(string a, string b)
    {
        var x = Encoding.UTF8.GetBytes(a);
        var y = Encoding.UTF8.GetBytes(b);
        return x.Length == y.Length && CryptographicOperations.FixedTimeEquals(x, y);
    }
}
