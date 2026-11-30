using backend.Authentication.Interfaces;
using backend.Data;
using backend.DTOs.Common;
using backend.DTOs.Messaging;
using backend.Models.Entities;
using backend.Services.Implementations;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace backend.Controllers;

/// <summary>SMS and WhatsApp messages to leads / customers through Twilio, with a per-contact history.</summary>
[ApiController]
[Route("api/messages")]
[Authorize]
public class MessagesController : ControllerBase
{
    public const int MaxBodyLength = 1000;
    public const int MaxPerUserPerHour = 40;

    private readonly ApplicationDbContext _db;
    private readonly ICurrentUserService _user;
    private readonly ITwilioMessagingService _twilio;
    private readonly Microsoft.Extensions.Options.IOptions<backend.Configuration.TwilioSettings> _twilioOptions;

    public MessagesController(ApplicationDbContext db, ICurrentUserService user, ITwilioMessagingService twilio,
        Microsoft.Extensions.Options.IOptions<backend.Configuration.TwilioSettings> twilioOptions)
    {
        _db = db; _user = user; _twilio = twilio; _twilioOptions = twilioOptions;
    }

    private bool IsAdmin => (_user.Role ?? string.Empty).ToLowerInvariant() is "company_admin" or "super_admin" or "admin" or "sales_manager";
    private bool IsSalesExecutive => string.Equals(_user.Role, "sales_executive", StringComparison.OrdinalIgnoreCase);

    private static string Last10(string? phone)
    {
        var d = new string((phone ?? string.Empty).Where(char.IsDigit).ToArray());
        return d.Length > 10 ? d[^10..] : d;
    }

    [HttpGet("status")]
    public ActionResult<ApiResponse<MessagingStatusDto>> Status() =>
        Ok(ApiResponse<MessagingStatusDto>.SuccessResult(new MessagingStatusDto
        {
            SmsConfigured = _twilio.SmsConfigured,
            WhatsAppConfigured = _twilio.WhatsAppConfigured,
            WhatsAppSandbox = _twilio.WhatsAppIsSandbox,
        }));

    /// <summary>True when Twilio confirms this user placed the call (from their own browser client, within 48h) and one of its legs dialled this number.</summary>
    private async Task<bool> CalledThisNumberAsync(string? callSid, int companyId, int userId, string toE164)
    {
        if (string.IsNullOrWhiteSpace(callSid) || !callSid.StartsWith("CA") || callSid.Length > 64) return false;
        var s = _twilioOptions.Value;
        if (string.IsNullOrWhiteSpace(s.AccountSid) || string.IsNullOrWhiteSpace(s.AuthToken)) return false;
        try
        {
            Twilio.TwilioClient.Init(s.AccountSid, s.AuthToken);
            var parent = await Twilio.Rest.Api.V2010.Account.CallResource.FetchAsync(callSid);
            if (!string.Equals(parent.From, $"client:agent_{userId}_{companyId}", StringComparison.OrdinalIgnoreCase)) return false;
            if (parent.StartTime.HasValue && parent.StartTime.Value < DateTime.UtcNow.AddHours(-48)) return false;
            var legs = await Twilio.Rest.Api.V2010.Account.CallResource.ReadAsync(parentCallSid: callSid, limit: 5);
            return legs.Any(l => Last10(l.To) == Last10(toE164));
        }
        catch
        {
            return false;
        }
    }

    [HttpPost("send")]
    public async Task<IActionResult> Send([FromBody] SendMessageDto dto, CancellationToken ct)
    {
        var companyId = _user.CompanyId ?? 0;
        var userId = _user.UserId ?? 0;
        if (companyId <= 0 || userId <= 0) return Unauthorized();

        var channel = (dto.Channel ?? "sms").Trim().ToLowerInvariant();
        if (channel is not ("sms" or "whatsapp"))
            return BadRequest(ApiResponse<MessageLogDto>.FailureResult("Channel must be sms or whatsapp."));
        var body = (dto.Body ?? string.Empty).Trim();
        if (body.Length == 0) return BadRequest(ApiResponse<MessageLogDto>.FailureResult("Write a message first."));
        if (body.Length > MaxBodyLength)
            return BadRequest(ApiResponse<MessageLogDto>.FailureResult($"A message can be at most {MaxBodyLength} characters ({body.Length} written)."));

        var to = _twilio.NormalizeNumber(dto.To);
        if (to == null) return BadRequest(ApiResponse<MessageLogDto>.FailureResult("Enter a valid phone number."));

        // A sales executive messages only their own leads / customers, and only the number on that record.
        string? contactPhone = null;
        if (dto.LeadId.HasValue)
        {
            var lead = await _db.Leads.AsNoTracking().FirstOrDefaultAsync(l => l.Id == dto.LeadId.Value && l.CompanyId == companyId, ct);
            if (lead == null) return NotFound(ApiResponse<MessageLogDto>.FailureResult("Lead not found."));
            if (IsSalesExecutive && lead.AssignedAgentId != userId)
                return StatusCode(403, ApiResponse<MessageLogDto>.FailureResult("You can message only leads assigned to you."));
            contactPhone = lead.Phone;
        }
        else if (dto.CustomerId.HasValue)
        {
            var cust = await _db.Customers.AsNoTracking().FirstOrDefaultAsync(c => c.Id == dto.CustomerId.Value && c.CompanyId == companyId, ct);
            if (cust == null) return NotFound(ApiResponse<MessageLogDto>.FailureResult("Customer not found."));
            if (IsSalesExecutive && cust.AssignedAgentId != userId)
                return StatusCode(403, ApiResponse<MessageLogDto>.FailureResult("You can message only customers assigned to you."));
            contactPhone = cust.Phone;
        }
        else if (!IsAdmin && !await CalledThisNumberAsync(dto.CallSid, companyId, userId, to))
        {
            return StatusCode(403, ApiResponse<MessageLogDto>.FailureResult("Messages can only be sent to a lead or customer record."));
        }
        if (contactPhone != null && !IsAdmin && Last10(contactPhone) != Last10(to))
            return BadRequest(ApiResponse<MessageLogDto>.FailureResult("That number does not match the lead / customer's phone."));

        // Simple abuse guard.
        var since = DateTime.UtcNow.AddHours(-1);
        var recent = await _db.MessageLogs.CountAsync(m => m.SentById == userId && m.CreatedAt >= since, ct);
        if (recent >= MaxPerUserPerHour)
            return StatusCode(429, ApiResponse<MessageLogDto>.FailureResult($"You have sent {MaxPerUserPerHour} messages in the last hour. Please wait a little."));

        var sent = await _twilio.SendAsync(channel, to, body, ct);
        var log = new MessageLog
        {
            CompanyId = companyId, Channel = channel, ToNumber = to, FromNumber = sent.FromNumber ?? string.Empty, Body = body,
            Status = sent.Success ? sent.Status : "failed", TwilioSid = sent.Sid, ErrorCode = sent.ErrorCode, ErrorMessage = sent.ErrorMessage,
            LeadId = dto.LeadId, CustomerId = dto.CustomerId, SentById = userId, SentByName = _user.Name, CreatedAt = DateTime.UtcNow,
        };
        _db.MessageLogs.Add(log);
        await _db.SaveChangesAsync(ct);

        var result = ToDto(log);
        return sent.Success
            ? Ok(ApiResponse<MessageLogDto>.SuccessResult(result, channel == "whatsapp" ? "WhatsApp message sent." : "SMS sent."))
            : BadRequest(ApiResponse<MessageLogDto>.FailureResult(sent.ErrorMessage ?? "The message could not be sent.", result));
    }

    [HttpGet]
    public async Task<IActionResult> History([FromQuery] int? leadId, [FromQuery] int? customerId, [FromQuery] int take = 50, CancellationToken ct = default)
    {
        var companyId = _user.CompanyId ?? 0;
        var userId = _user.UserId ?? 0;
        if (companyId <= 0) return Unauthorized();
        var q = _db.MessageLogs.AsNoTracking().Where(m => m.CompanyId == companyId);
        if (leadId.HasValue) q = q.Where(m => m.LeadId == leadId.Value);
        else if (customerId.HasValue) q = q.Where(m => m.CustomerId == customerId.Value);
        else if (!IsAdmin) q = q.Where(m => m.SentById == userId);   // without a contact, an agent sees only their own sends
        var rows = await q.OrderByDescending(m => m.CreatedAt).Take(Math.Clamp(take, 1, 200)).ToListAsync(ct);
        return Ok(ApiResponse<List<MessageLogDto>>.SuccessResult(rows.Select(ToDto).ToList()));
    }

    private static MessageLogDto ToDto(MessageLog m) => new()
    {
        Id = m.Id, Channel = m.Channel, ToNumber = m.ToNumber, Body = m.Body, Status = m.Status, ErrorMessage = m.ErrorMessage,
        LeadId = m.LeadId, CustomerId = m.CustomerId, SentByName = m.SentByName, CreatedAt = m.CreatedAt,
    };
}
