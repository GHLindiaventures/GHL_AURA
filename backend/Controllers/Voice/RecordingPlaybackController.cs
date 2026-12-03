using backend.Authentication.Interfaces;
using backend.Configuration;
using backend.Data;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Twilio;
using Twilio.Rest.Api.V2010.Account;

namespace backend.Controllers.Voice;

/// <summary>
/// Serves Twilio call recording audio securely.
/// The browser never receives Twilio credentials or raw recording URLs.
/// Instead, the browser calls this endpoint with the call record ID,
/// and the backend fetches the recording from Twilio using server-side credentials,
/// then proxies it to the browser.
/// </summary>
[ApiController]
[Route("api/voice/recordings")]
[Authorize]
public class RecordingPlaybackController : ControllerBase
{
    private readonly IOptions<TwilioSettings> _twilioOptions;
    private readonly ICurrentUserService _currentUser;
    private readonly ApplicationDbContext _context;
    private readonly ILogger<RecordingPlaybackController> _logger;
    private readonly IHttpClientFactory _httpClientFactory;

    public RecordingPlaybackController(
        IOptions<TwilioSettings> twilioOptions,
        ICurrentUserService currentUser,
        ApplicationDbContext context,
        ILogger<RecordingPlaybackController> logger,
        IHttpClientFactory httpClientFactory)
    {
        _twilioOptions = twilioOptions;
        _currentUser = currentUser;
        _context = context;
        _logger = logger;
        _httpClientFactory = httpClientFactory;
    }

    /// <summary>
    /// GET /api/voice/recordings/{callRecordId}
    /// Returns the recording audio for the given call record.
    /// Requires the caller to be authenticated and to have access to this call record.
    /// </summary>
    [HttpGet("{callRecordId:int}")]
    public async Task<IActionResult> GetRecording(int callRecordId, CancellationToken ct = default)
    {
        var role = (_currentUser.Role ?? "").ToLowerInvariant();
        var companyId = _currentUser.CompanyId;

        var callRecord = await _context.CallRecords
            .AsNoTracking()
            .FirstOrDefaultAsync(c => c.Id == callRecordId, ct);

        if (callRecord == null)
            return NotFound("Call record not found.");

        // Authorization: only agents from the same company (or super_admin) can access recordings
        if (role != "super_admin" && companyId.HasValue && callRecord.CompanyId != companyId.Value)
            return StatusCode(403, "Access denied.");

        // Callyzer (SIM call on the rep's phone): the recording is a file on callyzer.co.
        if (callRecord.Provider == backend.Services.Callyzer.CallyzerIngestionService.ProviderName)
            return await ProxyCallyzerRecording(callRecord.Id, callRecord.RecordingUrl, ct);

        var settings = _twilioOptions.Value;
        if (!settings.IsConfigured || string.IsNullOrWhiteSpace(settings.AccountSid) || string.IsNullOrWhiteSpace(settings.AuthToken))
        {
            return NotFound("Recording playback is unavailable: Twilio is not configured.");
        }

        var recordingUrl = callRecord.RecordingUrl;
        if ((string.IsNullOrWhiteSpace(recordingUrl) || !recordingUrl.StartsWith("recording:")) && !string.IsNullOrWhiteSpace(callRecord.TwilioCallSid))
        {
            // The recording-status webhook can arrive before the call record is saved (the record is created at wrap-up),
            // or may never reach a local server. Look the recording up from Twilio by call SID and remember it.
            try
            {
                TwilioClient.Init(settings.AccountSid, settings.AuthToken);
                var found = await RecordingResource.ReadAsync(callSid: callRecord.TwilioCallSid, limit: 5);
                var ready = found.FirstOrDefault(r => r.Status == RecordingResource.StatusEnum.Completed);
                if (ready != null)
                {
                    recordingUrl = $"recording:{ready.Sid}";
                    var tracked = await _context.CallRecords.FirstOrDefaultAsync(c => c.Id == callRecordId, ct);
                    if (tracked != null)
                    {
                        tracked.RecordingUrl = recordingUrl;
                        await _context.SaveChangesAsync(ct);
                    }
                }
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Could not look up recording for call SID {Sid}", callRecord.TwilioCallSid);
            }
        }

        if (string.IsNullOrWhiteSpace(recordingUrl) || !recordingUrl.StartsWith("recording:"))
            return NotFound("No recording available for this call.");

        var recordingSid = recordingUrl.Replace("recording:", "");

        try
        {
            // Fetch recording metadata from Twilio using server-side credentials
            TwilioClient.Init(settings.AccountSid, settings.AuthToken);
            var recording = await RecordingResource.FetchAsync(recordingSid);

            // Construct the media URL and proxy audio through the backend
            var mediaUrl = $"https://api.twilio.com/2010-04-01/Accounts/{settings.AccountSid}/Recordings/{recordingSid}.mp3";

            var client = _httpClientFactory.CreateClient("TwilioRecordings");
            // Add Basic Auth using AccountSid:AuthToken
            var credentials = Convert.ToBase64String(
                System.Text.Encoding.ASCII.GetBytes($"{settings.AccountSid}:{settings.AuthToken}"));
            client.DefaultRequestHeaders.Authorization =
                new System.Net.Http.Headers.AuthenticationHeaderValue("Basic", credentials);

            using var response = await client.GetAsync(mediaUrl, HttpCompletionOption.ResponseHeadersRead, ct);
            if (!response.IsSuccessStatusCode)
            {
                _logger.LogWarning("Failed to fetch recording {Sid}: {Status}", recordingSid, response.StatusCode);
                return StatusCode(502, "Failed to retrieve recording from provider.");
            }

            // Buffer the audio: the HTTP response is disposed when this action returns, so it cannot be streamed lazily.
            var audio = await response.Content.ReadAsByteArrayAsync(ct);
            Response.Headers["Content-Disposition"] = $"inline; filename=\"call-{callRecordId}.mp3\"";
            return File(audio, "audio/mpeg", enableRangeProcessing: true);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error fetching recording for call {CallRecordId}", callRecordId);
            return StatusCode(500, "Failed to retrieve recording.");
        }
    }

    /// <summary>
    /// Transcribes a Callyzer recording with the same Twilio Voice Intelligence service, giving Twilio the
    /// recording's URL (media_url). The transcript is tagged with CustomerKey "callrecord-{id}" so later
    /// requests find it. Phone recordings are one mixed channel, so lines are not split into Agent / Customer.
    /// </summary>
    private async Task<IActionResult> CallyzerTranscript(backend.Models.Entities.CallRecord call, TwilioSettings settings, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(call.RecordingUrl) || !IsCallyzerMediaUrl(call.RecordingUrl))
            return Ok(new { status = "no_recording", text = (string?)null, message = "No recording for this call. Call recording may be off on the rep's phone." });

        var customerKey = $"callrecord-{call.Id}";
        try
        {
            var http = _httpClientFactory.CreateClient("TwilioApi");
            var basic = Convert.ToBase64String(System.Text.Encoding.ASCII.GetBytes($"{settings.AccountSid}:{settings.AuthToken}"));
            http.DefaultRequestHeaders.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Basic", basic);

            async Task<System.Text.Json.JsonElement> J(HttpResponseMessage r)
            {
                var body = await r.Content.ReadAsStringAsync(ct);
                if (!r.IsSuccessStatusCode) throw new InvalidOperationException($"Twilio {(int)r.StatusCode}: {body}");
                return System.Text.Json.JsonDocument.Parse(body).RootElement.Clone();
            }

            var list = await J(await http.GetAsync($"https://intelligence.twilio.com/v2/Transcripts?CustomerKey={Uri.EscapeDataString(customerKey)}", ct));
            string? tSid = null, tStatus = null;
            foreach (var t in list.GetProperty("transcripts").EnumerateArray())
            {
                if (t.GetProperty("service_sid").GetString() == settings.IntelligenceServiceSid)
                {
                    tSid = t.GetProperty("sid").GetString();
                    tStatus = t.GetProperty("status").GetString();
                    break;
                }
            }

            if (tSid == null)
            {
                var channel = System.Text.Json.JsonSerializer.Serialize(new { media_properties = new { media_url = call.RecordingUrl } });
                await J(await http.PostAsync("https://intelligence.twilio.com/v2/Transcripts",
                    new FormUrlEncodedContent(new Dictionary<string, string>
                    {
                        ["ServiceSid"] = settings.IntelligenceServiceSid,
                        ["Channel"] = channel,
                        ["CustomerKey"] = customerKey,
                    }), ct));
                return Ok(new { status = "processing", text = (string?)null, message = "Transcription started. Check again in a minute." });
            }

            if (tStatus == "failed" || tStatus == "canceled")
                return Ok(new { status = "failed", text = (string?)null, message = "Transcription failed." });
            if (tStatus != "completed")
                return Ok(new { status = "processing", text = (string?)null, message = "Transcription in progress." });

            var sentences = await J(await http.GetAsync($"https://intelligence.twilio.com/v2/Transcripts/{tSid}/Sentences", ct));
            var lines = sentences.GetProperty("sentences").EnumerateArray()
                .Select(s => s.GetProperty("transcript").GetString())
                .Where(s => !string.IsNullOrWhiteSpace(s))
                .ToList();
            var text = lines.Count == 0 ? "(No speech detected in this call.)" : string.Join("\n", lines);
            call.Transcript = text;
            await _context.SaveChangesAsync(ct);
            return Ok(new { status = "completed", text, message = (string?)null });
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Callyzer transcript failed for call {CallRecordId}", call.Id);
            return Ok(new { status = "failed", text = (string?)null, message = "Could not fetch the transcript." });
        }
    }

    /// <summary>True only for https URLs on callyzer.co, so this endpoint cannot be used to fetch arbitrary URLs.</summary>
    internal static bool IsCallyzerMediaUrl(string? url) =>
        Uri.TryCreate(url, UriKind.Absolute, out var u)
        && u.Scheme == Uri.UriSchemeHttps
        && (u.Host.Equals("callyzer.co", StringComparison.OrdinalIgnoreCase) || u.Host.EndsWith(".callyzer.co", StringComparison.OrdinalIgnoreCase));

    private async Task<IActionResult> ProxyCallyzerRecording(int callRecordId, string? url, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(url))
            return NotFound("No recording for this call. Call recording may be off on the rep's phone.");
        if (!IsCallyzerMediaUrl(url))
            return NotFound("The recording link for this call is not a Callyzer link.");

        try
        {
            var client = _httpClientFactory.CreateClient("CallyzerRecordings");
            using var response = await client.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, ct);
            if (!response.IsSuccessStatusCode)
            {
                _logger.LogWarning("Failed to fetch Callyzer recording for call {CallRecordId}: {Status}", callRecordId, response.StatusCode);
                return StatusCode(502, "Failed to retrieve recording from Callyzer.");
            }
            var audio = await response.Content.ReadAsByteArrayAsync(ct);
            var contentType = response.Content.Headers.ContentType?.MediaType;
            if (string.IsNullOrWhiteSpace(contentType) || !contentType.StartsWith("audio/", StringComparison.OrdinalIgnoreCase))
                contentType = url.EndsWith(".m4a", StringComparison.OrdinalIgnoreCase) ? "audio/mp4"
                    : url.EndsWith(".amr", StringComparison.OrdinalIgnoreCase) ? "audio/amr"
                    : url.EndsWith(".wav", StringComparison.OrdinalIgnoreCase) ? "audio/wav" : "audio/mpeg";
            var ext = Path.GetExtension(new Uri(url).AbsolutePath);
            Response.Headers["Content-Disposition"] = $"inline; filename=\"call-{callRecordId}{(string.IsNullOrEmpty(ext) ? ".mp3" : ext)}\"";
            return File(audio, contentType, enableRangeProcessing: true);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error fetching Callyzer recording for call {CallRecordId}", callRecordId);
            return StatusCode(500, "Failed to retrieve recording.");
        }
    }

    /// <summary>
    /// GET /api/voice/recordings/{callRecordId}/transcript
    /// Returns the transcript of the call (Twilio Voice Intelligence). The first request starts the transcription;
    /// later requests return status "processing" until it is ready, then the text (which is saved on the call record).
    /// </summary>
    [HttpGet("{callRecordId:int}/transcript")]
    public async Task<IActionResult> GetTranscript(int callRecordId, CancellationToken ct = default)
    {
        var settings = _twilioOptions.Value;
        if (string.IsNullOrWhiteSpace(settings.AccountSid) || string.IsNullOrWhiteSpace(settings.AuthToken) || string.IsNullOrWhiteSpace(settings.IntelligenceServiceSid))
            return Ok(new { status = "unavailable", text = (string?)null, message = "Transcripts are not enabled on this server." });

        var role = (_currentUser.Role ?? "").ToLowerInvariant();
        var companyId = _currentUser.CompanyId;
        var call = await _context.CallRecords.FirstOrDefaultAsync(c => c.Id == callRecordId, ct);
        if (call == null) return NotFound("Call record not found.");
        if (role != "super_admin" && companyId.HasValue && call.CompanyId != companyId.Value) return StatusCode(403, "Access denied.");

        if (!string.IsNullOrWhiteSpace(call.Transcript))
            return Ok(new { status = "completed", text = call.Transcript, message = (string?)null });

        if (call.Provider == backend.Services.Callyzer.CallyzerIngestionService.ProviderName)
            return await CallyzerTranscript(call, settings, ct);

        TwilioClient.Init(settings.AccountSid, settings.AuthToken);
        string? recordingSid = null;
        if (!string.IsNullOrWhiteSpace(call.RecordingUrl) && call.RecordingUrl.StartsWith("recording:"))
            recordingSid = call.RecordingUrl.Substring("recording:".Length);
        else if (!string.IsNullOrWhiteSpace(call.TwilioCallSid))
        {
            var found = await RecordingResource.ReadAsync(callSid: call.TwilioCallSid, limit: 5);
            var ready = found.FirstOrDefault(r => r.Status == RecordingResource.StatusEnum.Completed);
            if (ready != null)
            {
                recordingSid = ready.Sid;
                call.RecordingUrl = $"recording:{ready.Sid}";
                await _context.SaveChangesAsync(ct);
            }
        }
        if (recordingSid == null)
            return Ok(new { status = "no_recording", text = (string?)null, message = "No recording for this call yet." });

        try
        {
            var http = _httpClientFactory.CreateClient("TwilioApi");
            var basic = Convert.ToBase64String(System.Text.Encoding.ASCII.GetBytes($"{settings.AccountSid}:{settings.AuthToken}"));
            http.DefaultRequestHeaders.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Basic", basic);

            async Task<System.Text.Json.JsonElement> J(HttpResponseMessage r)
            {
                var body = await r.Content.ReadAsStringAsync(ct);
                if (!r.IsSuccessStatusCode) throw new InvalidOperationException($"Twilio {(int)r.StatusCode}: {body}");
                return System.Text.Json.JsonDocument.Parse(body).RootElement.Clone();
            }

            var list = await J(await http.GetAsync($"https://intelligence.twilio.com/v2/Transcripts?SourceSid={recordingSid}", ct));
            string? tSid = null, tStatus = null;
            foreach (var t in list.GetProperty("transcripts").EnumerateArray())
            {
                if (t.GetProperty("service_sid").GetString() == settings.IntelligenceServiceSid)
                {
                    tSid = t.GetProperty("sid").GetString();
                    tStatus = t.GetProperty("status").GetString();
                    break;
                }
            }

            if (tSid == null)
            {
                var channel = System.Text.Json.JsonSerializer.Serialize(new { media_properties = new { source_sid = recordingSid } });
                var created = await J(await http.PostAsync("https://intelligence.twilio.com/v2/Transcripts",
                    new FormUrlEncodedContent(new Dictionary<string, string> { ["ServiceSid"] = settings.IntelligenceServiceSid, ["Channel"] = channel }), ct));
                return Ok(new { status = "processing", text = (string?)null, message = "Transcription started. Check again in a minute." });
            }

            if (tStatus == "failed" || tStatus == "canceled")
                return Ok(new { status = "failed", text = (string?)null, message = "Transcription failed." });
            if (tStatus != "completed")
                return Ok(new { status = "processing", text = (string?)null, message = "Transcription in progress." });

            var sentences = await J(await http.GetAsync($"https://intelligence.twilio.com/v2/Transcripts/{tSid}/Sentences", ct));
            var lines = sentences.GetProperty("sentences").EnumerateArray()
                .Select(s => $"{(s.GetProperty("media_channel").GetInt32() == 1 ? "Agent" : "Customer")}: {s.GetProperty("transcript").GetString()}")
                .ToList();
            var text = lines.Count == 0 ? "(No speech detected in this call.)" : string.Join("\n", lines);
            call.Transcript = text;
            await _context.SaveChangesAsync(ct);
            return Ok(new { status = "completed", text, message = (string?)null });
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Transcript lookup failed for call {CallRecordId}", callRecordId);
            return Ok(new { status = "failed", text = (string?)null, message = "Could not fetch the transcript." });
        }
    }
}
