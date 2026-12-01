using backend.Authentication.Interfaces;
using backend.Configuration;
using backend.Data;
using backend.DTOs.Calls;
using backend.DTOs.Common;
using backend.Extensions;
using backend.Models.Entities;
using backend.Services.Implementations;
using backend.Services.Interfaces;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using System.Text.Json;

namespace backend.Controllers.SalesExecutive;

[ApiController]
[Route("api/sales-executive/calls")]
[Authorize(Roles = "sales_executive,company_admin,super_admin,irm,admin,ghl_admin")]
public class SalesExecutiveCallsController : ControllerBase
{
    private readonly ApplicationDbContext _context;
    private readonly ICurrentUserService _currentUser;
    private readonly ICallService _callService;
    private readonly IEmailService _emailService;
    private readonly ITwilioMessagingService _twilioMessaging;
    private readonly IOptions<TwilioSettings> _twilioOptions;
    private readonly IOptions<SmtpSettings> _smtpOptions;

    public SalesExecutiveCallsController(
        ApplicationDbContext context,
        ICurrentUserService currentUser,
        ICallService callService,
        IEmailService emailService,
        ITwilioMessagingService twilioMessaging,
        IOptions<TwilioSettings> twilioOptions,
        IOptions<SmtpSettings> smtpOptions)
    {
        _smtpOptions = smtpOptions;
        _context = context;
        _currentUser = currentUser;
        _callService = callService;
        _emailService = emailService;
        _twilioMessaging = twilioMessaging;
        _twilioOptions = twilioOptions;
    }

    [HttpGet]
    public async Task<ActionResult<ApiResponse<PagedResult<CallRecordResponseDto>>>> GetCalls(
        [FromQuery] string? search,
        [FromQuery] string? direction,
        [FromQuery] string? disposition,
        [FromQuery] int? leadId,
        [FromQuery] int? customerId,
        [FromQuery] DateTime? from,
        [FromQuery] DateTime? to,
        [FromQuery] int page = 1,
        [FromQuery] int pageSize = 20,
        CancellationToken ct = default)
    {
        var role = (_currentUser.Role ?? string.Empty).ToLowerInvariant();
        var agentId = _currentUser.UserId;
        var companyId = _currentUser.CompanyId;

        var query = _context.CallRecords.AsNoTracking()
            .Include(c => c.Agent)
                .ThenInclude(a => a!.Role)
            .AsQueryable();

        if (role != "super_admin" && companyId.HasValue)
        {
            query = query.Where(c => c.CompanyId == companyId.Value);
        }

        if ((role == "sales_executive" || role == "irm") && agentId.HasValue)
        {
            query = query.Where(c => c.AgentId == agentId.Value);
        }

        if (!string.IsNullOrWhiteSpace(search))
        {
            var s = search.Trim().ToLower();
            query = query.Where(c => c.ContactName.ToLower().Contains(s) || c.ContactPhone.Contains(s) || (c.Notes != null && c.Notes.ToLower().Contains(s)));
        }

        if (!string.IsNullOrWhiteSpace(direction))
        {
            var d = direction.Trim().ToLower();
            query = query.Where(c => c.Direction == d);
        }

        if (!string.IsNullOrWhiteSpace(disposition))
        {
            query = query.Where(c => c.Disposition == disposition);
        }

        if (leadId.HasValue)
        {
            query = query.Where(c => c.LeadId == leadId.Value);
        }

        if (customerId.HasValue)
        {
            query = query.Where(c => c.CustomerId == customerId.Value);
        }

        if (from.HasValue)
        {
            query = query.Where(c => c.Timestamp >= from.Value.ToUniversalTime());
        }

        if (to.HasValue)
        {
            query = query.Where(c => c.Timestamp <= to.Value.ToUniversalTime());
        }

        var totalCount = await query.CountAsync(ct);

        page = Math.Max(1, page);
        pageSize = Math.Clamp(pageSize, 1, 100);

        var rawItems = await query
            .OrderByDescending(c => c.Timestamp)
            .Skip((page - 1) * pageSize)
            .Take(pageSize)
            .ToListAsync(ct);

        Dictionary<int, Role>? rolesDict = null;
        try
        {
            rolesDict = await _context.Roles.AsNoTracking().ToDictionaryAsync(r => r.Id, r => r, ct);
        }
        catch
        {
            // Fallback for tests if Roles table is unseeded
        }

        var items = rawItems.Select(c => MapToResponseDto(c, rolesDict)).ToList();

        return Ok(ApiResponse<PagedResult<CallRecordResponseDto>>.SuccessResult(
            PagedResult<CallRecordResponseDto>.Create(items, totalCount, page, pageSize),
            "Call records retrieved successfully."));
    }

    [HttpGet("{id:int}")]
    public async Task<ActionResult<ApiResponse<CallRecordResponseDto>>> GetCallById(
        int id,
        CancellationToken ct = default)
    {
        var role = (_currentUser.Role ?? string.Empty).ToLowerInvariant();
        var agentId = _currentUser.UserId;
        var companyId = _currentUser.CompanyId;

        var call = await _context.CallRecords.AsNoTracking()
            .Include(c => c.Agent)
                .ThenInclude(a => a!.Role)
            .FirstOrDefaultAsync(c => c.Id == id, ct);

        if (call == null)
        {
            return NotFound(ApiResponse<CallRecordResponseDto>.FailureResult("Call record not found."));
        }

        if (role != "super_admin" && (!companyId.HasValue || call.CompanyId != companyId.Value))
        {
            return StatusCode(StatusCodes.Status403Forbidden,
                ApiResponse<CallRecordResponseDto>.FailureResult("Access denied: You cannot access calls from another company."));
        }

        if ((role == "sales_executive" || role == "irm") && agentId.HasValue && call.AgentId != agentId.Value)
        {
            return StatusCode(StatusCodes.Status403Forbidden,
                ApiResponse<CallRecordResponseDto>.FailureResult("Access denied: You are only authorized to view your own call records."));
        }

        Role? agentRoleEntity = null;
        if (call.Agent != null && call.Agent.RoleId > 0)
        {
            try
            {
                agentRoleEntity = await _context.Roles.AsNoTracking().FirstOrDefaultAsync(r => r.Id == call.Agent.RoleId, ct);
            }
            catch {}
        }

        var dto = MapToResponseDto(call, agentRoleEntity != null ? new Dictionary<int, Role> { { agentRoleEntity.Id, agentRoleEntity } } : null);

        return Ok(ApiResponse<CallRecordResponseDto>.SuccessResult(dto, "Call record retrieved successfully."));
    }

    [HttpGet("carrier-status")]
    public async Task<ActionResult<ApiResponse<object>>> GetCarrierStatus(CancellationToken ct = default)
    {
        var twilioConfigured = _twilioOptions.Value.IsConfigured;
        var carrier = await _context.CarrierSettings.AsNoTracking().FirstOrDefaultAsync(ct);
        var carrierConfigured = carrier != null && 
            !string.IsNullOrWhiteSpace(carrier.AccountSid) && 
            !string.IsNullOrWhiteSpace(carrier.AuthTokenEncrypted) &&
            carrier.Status == "Active";

        var isConfigured = twilioConfigured || carrierConfigured;
        var primaryCarrier = twilioConfigured ? "Twilio Programmable Voice" : (carrier?.PrimaryCarrier ?? "None");

        return Ok(ApiResponse<object>.SuccessResult(new
        {
            isConfigured,
            primaryCarrier,
            status = isConfigured ? "Connected" : "Not Configured / Unavailable",
            message = isConfigured 
                ? (twilioConfigured ? "Twilio Programmable Voice connected." : "Carrier trunk connected.") 
                : "No active carrier trunk (Twilio / Exotel) credentials configured on the backend server. Live telephony calls unavailable."
        }, "Carrier status retrieved."));
    }

    private static CallRecordResponseDto MapToResponseDto(CallRecord c, Dictionary<int, Role>? rolesDict = null)
    {
        Role? agentRoleObj = null;
        if (c.Agent != null)
        {
            if (rolesDict != null && rolesDict.TryGetValue(c.Agent.RoleId, out var r))
            {
                agentRoleObj = r;
            }
            else
            {
                agentRoleObj = c.Agent.Role;
            }
        }

        var roleCode = agentRoleObj?.Code?.ToLowerInvariant();
        var roleName = agentRoleObj?.Name?.ToLowerInvariant();
        var notes = c.Notes ?? string.Empty;

        // Categorize using the call's stored source, role of agent, and explicit markers
        var isIrm = roleCode == "irm"
            || (c.Agent != null && c.Agent.RoleId == 4)
            || (roleName != null && (roleName.Contains("irm") || roleName.Contains("investor relations")))
            || notes.Contains("Connect via IRM", StringComparison.OrdinalIgnoreCase)
            || notes.Contains("Connected to IRM", StringComparison.OrdinalIgnoreCase)
            || notes.Contains("[Source: irm]", StringComparison.OrdinalIgnoreCase);

        var callerType = isIrm ? "IRM" : "Agent";
        var agentRole = isIrm ? "IRM" : "Agent";
        var connectVia = isIrm ? "Connect via IRM" : "Connect via Agent";
        var source = isIrm ? "irm" : "agent";

        return new CallRecordResponseDto
        {
            Id = c.Id,
            CompanyId = c.CompanyId,
            AgentId = c.AgentId,
            AgentName = c.Agent?.Name,
            AgentRole = agentRole,
            CallerType = callerType,
            ConnectVia = connectVia,
            Source = source,
            ContactName = c.ContactName,
            ContactPhone = c.ContactPhone,
            Direction = c.Direction,
            Duration = c.Duration,
            Disposition = c.Disposition,
            Notes = c.Notes,
            Reason = c.Reason,
            CallModule = c.CallModule,
            LeadId = c.LeadId,
            CustomerId = c.CustomerId,
            Timestamp = c.Timestamp,
            CreatedAt = c.CreatedAt,
            RecordingUrl = c.RecordingUrl,
            Transcript = c.Transcript,
            TwilioCallSid = c.TwilioCallSid,
            LeadStatusAtCall = c.LeadStatusAtCall
        };
    }

    [HttpGet("messaging-channels")]
    public ActionResult<ApiResponse<List<MessagingChannelStatusDto>>> GetMessagingChannels()
    {
        var smtp = _smtpOptions.Value;
        var smtpConfigured = !string.IsNullOrWhiteSpace(smtp.Host)
            && !string.IsNullOrWhiteSpace(smtp.Username)
            && !string.IsNullOrWhiteSpace(smtp.Password);
        var channels = new List<MessagingChannelStatusDto>
        {
            new MessagingChannelStatusDto
            {
                Channel = "email",
                Name = "Email",
                Configured = smtpConfigured,
                Provider = smtpConfigured ? "SMTP" : "None",
                StatusMessage = smtpConfigured
                    ? "Active and configured via SMTP."
                    : "No SMTP email provider is configured on the backend server."
            },
            new MessagingChannelStatusDto
            {
                Channel = "sms",
                Name = "SMS",
                Configured = _twilioMessaging.SmsConfigured,
                Provider = _twilioMessaging.SmsConfigured ? "Twilio" : "None",
                StatusMessage = _twilioMessaging.SmsConfigured
                    ? "Active and configured via Twilio SMS."
                    : "No SMS gateway provider is configured on the backend server."
            },
            new MessagingChannelStatusDto
            {
                Channel = "whatsapp",
                Name = "WhatsApp",
                Configured = _twilioMessaging.WhatsAppConfigured,
                Provider = _twilioMessaging.WhatsAppConfigured ? "Twilio" : "None",
                StatusMessage = _twilioMessaging.WhatsAppConfigured
                    ? (_twilioMessaging.WhatsAppIsSandbox
                        ? "Active via Twilio WhatsApp Sandbox (recipients must join sandbox first)."
                        : "Active and configured via Twilio WhatsApp.")
                    : "No WhatsApp Business API provider is configured on the backend server."
            }
        };

        return Ok(ApiResponse<List<MessagingChannelStatusDto>>.SuccessResult(channels, "Messaging channels retrieved."));
    }

    private bool IsAdminCaller()
    {
        var role = (_currentUser.Role ?? User.GetUserRole()).ToLowerInvariant();
        if (role == "super_admin" || User.IsSuperAdmin()) return false;
        return role == "company_admin" || role == "admin" || role == "ghl_admin" || User.IsGhlAdmin();
    }

    [HttpPost("start")]
    [Authorize(Roles = "sales_executive,irm,super_admin")]
    public async Task<ActionResult<ApiResponse<CallRecordResponseDto>>> StartCall(
        [FromBody] LogCallDto dto,
        CancellationToken ct = default)
    {
        if (IsAdminCaller())
        {
            return StatusCode(StatusCodes.Status403Forbidden,
                ApiResponse<CallRecordResponseDto>.FailureResult("Access denied: Admin roles cannot place or start calls."));
        }

        return await LogCall(dto, ct);
    }

    [HttpPost]
    [Authorize(Roles = "sales_executive,irm,super_admin")]
    public async Task<ActionResult<ApiResponse<CallRecordResponseDto>>> LogCall(
        [FromBody] LogCallDto dto,
        CancellationToken ct = default)
    {
        if (IsAdminCaller())
        {
            return StatusCode(StatusCodes.Status403Forbidden,
                ApiResponse<CallRecordResponseDto>.FailureResult("Access denied: Admin roles cannot place or log calls."));
        }

        var role = (_currentUser.Role ?? string.Empty).ToLowerInvariant();
        var agentId = _currentUser.UserId;
        if (!agentId.HasValue || agentId.Value <= 0)
            return Unauthorized(ApiResponse<CallRecordResponseDto>.FailureResult("Unauthorized: User ID is missing."));

        var companyId = _currentUser.CompanyId;
        if (!companyId.HasValue || companyId.Value <= 0)
            return Unauthorized(ApiResponse<CallRecordResponseDto>.FailureResult("Unauthorized: Company ID is missing."));

        var normalizedModule = (role == "irm") ? IrmOtherService.NormalizeModule(dto.Module) : null;
        if (role == "irm")
        {
            if (!string.IsNullOrWhiteSpace(normalizedModule))
            {
                if (!IrmOtherService.ModuleOutcomes.TryGetValue(normalizedModule, out var allowedOutcomes))
                {
                    return BadRequest(ApiResponse<CallRecordResponseDto>.FailureResult($"Invalid module '{dto.Module}'. Allowed IRM modules are: my_leads, follow_up, kyc, opportunities, investor_360, all_leads, other."));
                }

                var dispo = dto.Disposition?.Trim() ?? string.Empty;
                if (!allowedOutcomes.Any(o => o.Equals(dispo, StringComparison.OrdinalIgnoreCase)))
                {
                    return BadRequest(ApiResponse<CallRecordResponseDto>.FailureResult($"Disposition '{dto.Disposition}' is not valid for module '{dto.Module}'."));
                }
            }

            if (dto.Disposition != null && dto.Disposition.Trim().Equals("Other", StringComparison.OrdinalIgnoreCase))
            {
                var effectiveReason = (dto.Reason ?? dto.Notes)?.Trim();
                if (string.IsNullOrWhiteSpace(effectiveReason))
                {
                    return BadRequest(ApiResponse<CallRecordResponseDto>.FailureResult("Reason is required when disposition is Other."));
                }
            }
        }
        else
        {
            if (dto.Disposition != null && dto.Disposition.Trim().Equals("Other", StringComparison.OrdinalIgnoreCase))
            {
                var effectiveReason = (dto.Reason ?? dto.Notes)?.Trim();
                if (string.IsNullOrWhiteSpace(effectiveReason))
                {
                    return BadRequest(ApiResponse<CallRecordResponseDto>.FailureResult("Reason is required when disposition is Other."));
                }
            }
        }

        // Use actual provider results; do not mark simulated calls as connected or successful
        var hasTwilioSid = !string.IsNullOrWhiteSpace(dto.TwilioCallSid);
        var twilioConfigured = _twilioOptions.Value.IsConfigured;
        var carrier = await _context.CarrierSettings.AsNoTracking().FirstOrDefaultAsync(ct);
        var hasCarrier = carrier != null && 
            !string.IsNullOrWhiteSpace(carrier.AccountSid) && 
            !string.IsNullOrWhiteSpace(carrier.AuthTokenEncrypted) &&
            carrier.Status == "Active";

        var isSimulated = !hasTwilioSid && (!twilioConfigured && !hasCarrier || (dto.Notes != null && dto.Notes.Contains("Simulated", StringComparison.OrdinalIgnoreCase)));
        var effectiveDuration = isSimulated ? 0 : dto.Duration;
        var rawNotes = dto.Notes?.Trim() ?? string.Empty;

        var effectiveDisposition = dto.Disposition?.Trim() ?? string.Empty;
        if (isSimulated && (effectiveDisposition == "Interested" || effectiveDisposition == "Converted"))
        {
            effectiveDisposition = "No Response";
            if (!rawNotes.Contains("Simulated", StringComparison.OrdinalIgnoreCase))
            {
                rawNotes = string.IsNullOrWhiteSpace(rawNotes)
                    ? "[Provider Result: Simulated / Telephony Gateway Offline - Call not connected]"
                    : $"{rawNotes}\n[Provider Result: Simulated / Telephony Gateway Offline - Call not connected]";
            }
        }
        else if (isSimulated && !rawNotes.Contains("Simulated", StringComparison.OrdinalIgnoreCase))
        {
            rawNotes = string.IsNullOrWhiteSpace(rawNotes)
                ? "[Provider Result: Simulated / Carrier Not Connected]"
                : $"{rawNotes}\n[Provider Result: Simulated / Carrier Not Connected]";
        }

        if (role == "irm" && !rawNotes.Contains("[Source: irm]", StringComparison.OrdinalIgnoreCase))
        {
            rawNotes = $"{rawNotes} [Source: irm]".Trim();
        }

        string? storedReason = null;
        if (!string.IsNullOrWhiteSpace(dto.Reason))
        {
            storedReason = dto.Reason.Trim();
        }
        else if (dto.Disposition != null && (dto.Disposition.Trim().Equals("Other", StringComparison.OrdinalIgnoreCase) || dto.Disposition.Trim().Equals("Contacted", StringComparison.OrdinalIgnoreCase)))
        {
            storedReason = string.IsNullOrWhiteSpace(dto.Notes) ? null : dto.Notes.Trim();
        }

        int? validLeadId = dto.LeadId;
        if (validLeadId.HasValue)
        {
            if (validLeadId.Value <= 0)
            {
                validLeadId = null;
            }
            else if (!_context.Database.IsInMemory())
            {
                var leadExists = await _context.Leads.AnyAsync(l => l.Id == validLeadId.Value, ct);
                if (!leadExists) validLeadId = null;
            }
        }

        int? validCustomerId = dto.CustomerId;
        if (validCustomerId.HasValue)
        {
            if (validCustomerId.Value <= 0)
            {
                validCustomerId = null;
            }
            else if (!_context.Database.IsInMemory())
            {
                var customerExists = await _context.Customers.AnyAsync(c => c.Id == validCustomerId.Value, ct);
                if (!customerExists) validCustomerId = null;
            }
        }

        CallRecord? call = null;
        var isNewRecord = false;
        if (!string.IsNullOrWhiteSpace(dto.TwilioCallSid))
        {
            call = await _context.CallRecords.FirstOrDefaultAsync(c =>
                c.CompanyId == companyId.Value && c.TwilioCallSid == dto.TwilioCallSid, ct);
        }

        if (call == null)
        {
            isNewRecord = true;
            call = new CallRecord
            {
                CompanyId = companyId.Value,
                AgentId = agentId.Value,
                ContactName = dto.ContactName.Trim(),
                ContactPhone = dto.ContactPhone.Trim(),
                Direction = string.IsNullOrWhiteSpace(dto.Direction) ? "outbound" : dto.Direction.Trim().ToLower(),
                Duration = effectiveDuration,
                Disposition = effectiveDisposition,
                Notes = rawNotes,
                Reason = storedReason,
                CallModule = normalizedModule,
                LeadId = validLeadId,
                CustomerId = validCustomerId,
                TwilioCallSid = dto.TwilioCallSid,
                Timestamp = DateTime.UtcNow,
                CreatedAt = DateTime.UtcNow
            };
        }
        else
        {
            call.ContactName = string.IsNullOrWhiteSpace(call.ContactName) ? dto.ContactName.Trim() : call.ContactName;
            call.ContactPhone = string.IsNullOrWhiteSpace(call.ContactPhone) ? dto.ContactPhone.Trim() : call.ContactPhone;
            call.Direction = string.IsNullOrWhiteSpace(dto.Direction) ? call.Direction : dto.Direction.Trim().ToLower();
            if (effectiveDuration > 0 || call.Duration == 0) call.Duration = effectiveDuration;
            if (!string.IsNullOrWhiteSpace(effectiveDisposition)) call.Disposition = effectiveDisposition;
            if (!string.IsNullOrWhiteSpace(rawNotes)) call.Notes = rawNotes;
            if (!string.IsNullOrWhiteSpace(storedReason)) call.Reason = storedReason;
            if (!string.IsNullOrWhiteSpace(normalizedModule)) call.CallModule = normalizedModule;
            if (validLeadId.HasValue) call.LeadId = validLeadId;
            if (validCustomerId.HasValue) call.CustomerId = validCustomerId;
        }

        int? resolvedLeadId = dto.LeadId;
        if ((!resolvedLeadId.HasValue || resolvedLeadId.Value <= 0) && !string.IsNullOrWhiteSpace(dto.ContactPhone))
        {
            var cleanPhone = dto.ContactPhone.Trim();
            var phoneDigits = System.Text.RegularExpressions.Regex.Replace(cleanPhone, @"\D", "");
            if (phoneDigits.Length >= 10)
            {
                var last10 = phoneDigits.Substring(phoneDigits.Length - 10);
                var matchingLead = await _context.Leads.FirstOrDefaultAsync(l =>
                    l.CompanyId == companyId.Value &&
                    (l.Phone.Contains(last10) || (l.NormalizedPhone != null && l.NormalizedPhone.Contains(last10))), ct);
                if (matchingLead != null)
                {
                    resolvedLeadId = matchingLead.Id;
                    call.LeadId = matchingLead.Id;
                }
            }
        }

        string? leadStatusBeforeUpdate = null;
        if (resolvedLeadId.HasValue && resolvedLeadId.Value > 0)
        {
            var lead = await _context.Leads.FirstOrDefaultAsync(l => l.Id == resolvedLeadId.Value && l.CompanyId == companyId.Value, ct);
            if (lead != null)
            {
                leadStatusBeforeUpdate = lead.Status;

                // A call placed by typing a number is logged as "Direct Outbound Call". When that number belongs to a
                // lead, show the lead's name in the call history instead of the generic label.
                var currentName = call.ContactName?.Trim() ?? string.Empty;
                if (!string.IsNullOrWhiteSpace(lead.Name) &&
                    (currentName.Length == 0 || currentName.Equals("Direct Outbound Call", StringComparison.OrdinalIgnoreCase)))
                {
                    call.ContactName = lead.Name;
                }
                var dispo = dto.Disposition?.Trim() ?? string.Empty;
                if (string.Equals(dispo, "Follow-up Required", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(dispo, "Follow Up Required", StringComparison.OrdinalIgnoreCase))
                {
                    lead.Status = "Follow-up Required";
                }
                else if (string.Equals(dispo, "Interested", StringComparison.OrdinalIgnoreCase))
                {
                    lead.Status = "Interested";

                    // Qualified lead: remove its open sales follow-ups (lead stays in leads) (same SaveChanges).
                    await backend.Services.Implementations.InterestedLeadConversion.RemoveSalesFollowupsAsync(_context, lead, ct);
                }
                else if (string.Equals(dispo, "Not Interested", StringComparison.OrdinalIgnoreCase))
                {
                    lead.Status = "Not Interested";
                    lead.UpdatedAt = DateTime.UtcNow;
                    await backend.Services.Implementations.InterestedLeadConversion.RemoveSalesFollowupsAsync(_context, lead, ct);
                    var cf = DeserializeCustomFields(lead.CustomFieldsJson);
                    cf["dispositionReason"] = !string.IsNullOrWhiteSpace(dto.Notes) ? dto.Notes : "Not Interested";
                    lead.CustomFieldsJson = JsonSerializer.Serialize(cf);
                    if (!string.IsNullOrWhiteSpace(dto.Notes))
                    {
                        lead.Notes = string.IsNullOrWhiteSpace(lead.Notes)
                            ? $"[{DateTime.UtcNow:yyyy-MM-dd}] Not Interested: {dto.Notes}"
                            : $"{lead.Notes}\n\n[{DateTime.UtcNow:yyyy-MM-dd}] Not Interested: {dto.Notes}";
                    }
                }
                else if (string.Equals(dispo, "Call Back", StringComparison.OrdinalIgnoreCase) ||
                         string.Equals(dispo, "Callback", StringComparison.OrdinalIgnoreCase))
                {
                    lead.Status = "Callback";
                    lead.UpdatedAt = DateTime.UtcNow;
                    if (!string.IsNullOrWhiteSpace(dto.Notes))
                    {
                        lead.Notes = string.IsNullOrWhiteSpace(lead.Notes)
                            ? $"[{DateTime.UtcNow:yyyy-MM-dd}] Call Back: {dto.Notes}"
                            : $"{lead.Notes}\n\n[{DateTime.UtcNow:yyyy-MM-dd}] Call Back: {dto.Notes}";
                    }
                }
                else if (string.Equals(dispo, "No Response", StringComparison.OrdinalIgnoreCase))
                {
                    lead.Status = "No Response";
                    lead.UpdatedAt = DateTime.UtcNow;
                    if (!string.IsNullOrWhiteSpace(dto.Notes))
                    {
                        lead.Notes = string.IsNullOrWhiteSpace(lead.Notes)
                            ? $"[{DateTime.UtcNow:yyyy-MM-dd}] No Response: {dto.Notes}"
                            : $"{lead.Notes}\n\n[{DateTime.UtcNow:yyyy-MM-dd}] No Response: {dto.Notes}";
                    }
                }
                else if (string.Equals(dispo, "Wrong Number", StringComparison.OrdinalIgnoreCase))
                {
                    lead.Status = "Junk";
                    lead.UpdatedAt = DateTime.UtcNow;
                    await backend.Services.Implementations.InterestedLeadConversion.RemoveSalesFollowupsAsync(_context, lead, ct);
                    var cf = DeserializeCustomFields(lead.CustomFieldsJson);
                    cf["dispositionReason"] = !string.IsNullOrWhiteSpace(dto.Notes) ? dto.Notes : "Wrong Number";
                    lead.CustomFieldsJson = JsonSerializer.Serialize(cf);
                    if (!string.IsNullOrWhiteSpace(dto.Notes))
                    {
                        lead.Notes = string.IsNullOrWhiteSpace(lead.Notes)
                            ? $"[{DateTime.UtcNow:yyyy-MM-dd}] Wrong Number: {dto.Notes}"
                            : $"{lead.Notes}\n\n[{DateTime.UtcNow:yyyy-MM-dd}] Wrong Number: {dto.Notes}";
                    }
                }
                else if (string.Equals(dispo, "Other", StringComparison.OrdinalIgnoreCase))
                {
                    lead.Status = "Other";

                    // Reclassified to Other: complete its pending follow-ups so they leave the Follow-ups page
                    var leadIdStr = lead.Id.ToString();
                    var leadPrefixedStr = $"lead-{lead.Id}";
                    var cleanLeadPhone = lead.Phone ?? dto.ContactPhone ?? string.Empty;
                    var phoneDigits = System.Text.RegularExpressions.Regex.Replace(cleanLeadPhone, @"\D", "");
                    var last10 = phoneDigits.Length >= 10 ? phoneDigits.Substring(phoneDigits.Length - 10) : phoneDigits;

                    var pendingFollowups = await _context.Followups
                        .Where(f => f.CompanyId == lead.CompanyId &&
                                    f.Status == backend.Models.Enums.FollowupStatus.Pending &&
                                    (f.ContactId == leadIdStr ||
                                     f.ContactId == leadPrefixedStr ||
                                     (!string.IsNullOrEmpty(last10) && f.ContactPhone.Contains(last10))))
                        .ToListAsync(ct);
                    foreach (var pf in pendingFollowups)
                    {
                        pf.Status = backend.Models.Enums.FollowupStatus.Completed;
                        pf.OutcomeNotes = $"Reclassified to Other: {storedReason ?? "Marked as Other"}";
                        pf.UpdatedAt = DateTime.UtcNow;
                    }
                }
            }
        }

        // Close pending follow-ups for Other by Customer or Phone even if no lead matched
        if (string.Equals(dto.Disposition?.Trim(), "Other", StringComparison.OrdinalIgnoreCase))
        {
            var cleanPhone = dto.ContactPhone ?? string.Empty;
            var phoneDigits = System.Text.RegularExpressions.Regex.Replace(cleanPhone, @"\D", "");
            var last10 = phoneDigits.Length >= 10 ? phoneDigits.Substring(phoneDigits.Length - 10) : "";

            var pendingFollowupsToClose = await _context.Followups
                .Where(f => f.CompanyId == companyId.Value &&
                            f.Status == backend.Models.Enums.FollowupStatus.Pending &&
                            ((dto.CustomerId.HasValue && f.InvestorId == dto.CustomerId.Value) ||
                             (!string.IsNullOrEmpty(last10) && f.ContactPhone.Contains(last10))))
                .ToListAsync(ct);

            foreach (var pf in pendingFollowupsToClose)
            {
                pf.Status = backend.Models.Enums.FollowupStatus.Completed;
                pf.OutcomeNotes = $"Reclassified to Other: {storedReason ?? "Marked as Other"}";
                pf.UpdatedAt = DateTime.UtcNow;
            }
        }

        if (string.IsNullOrWhiteSpace(call.LeadStatusAtCall))
        {
            call.LeadStatusAtCall = leadStatusBeforeUpdate 
                ?? (!string.IsNullOrWhiteSpace(effectiveDisposition) ? effectiveDisposition : "Completed");
        }

        if (isNewRecord)
        {
            _context.CallRecords.Add(call);
        }
        await _context.SaveChangesAsync(ct);

        try
        {
            await _context.Entry(call).Reference(c => c.Agent).Query().Include(a => a.Role).LoadAsync(ct);
        }
        catch
        {
            // Suppress if navigation is already loaded or in test contexts
        }

        var callerName = call.Agent?.Name ?? User.FindFirst("name")?.Value ?? "Agent";
        var callerEmail = call.Agent?.Email ?? _currentUser.Email ?? "agent@ghl.com";
        var isIrmCaller = role == "irm" || (call.Agent?.Role?.Code == "irm");
        var callerRoleTitle = isIrmCaller ? "IRM" : "Sales Executive";

        var minutes = call.Duration / 60;
        var seconds = call.Duration % 60;
        var detailsMsg = $"{callerRoleTitle} {callerName} logged {call.Direction} call ({minutes}m {seconds}s) with lead '{call.ContactName}' ({call.ContactPhone}) - Disposition: '{call.Disposition}'" +
                         (!string.IsNullOrWhiteSpace(call.Notes) ? $", Notes: {call.Notes}" : "") +
                         (!string.IsNullOrWhiteSpace(call.Reason) ? $", Reason: {call.Reason}" : "");

        _context.AuditLogs.Add(new AuditLog
        {
            CompanyId = call.CompanyId,
            Timestamp = DateTime.UtcNow,
            ActorName = callerName,
            ActorEmail = callerEmail,
            Action = "CALL_LOGGED",
            EntityType = "CallRecord",
            EntityId = call.Id.ToString(),
            LeadId = call.LeadId,
            CustomerId = call.CustomerId,
            Module = isIrmCaller ? "IRM" : "Leads",
            Details = detailsMsg,
            Status = "success"
        });
        await _context.SaveChangesAsync(ct);

        var response = MapToResponseDto(call);

        return Ok(ApiResponse<CallRecordResponseDto>.SuccessResult(response, "Call record logged successfully."));
    }

    [HttpPost("disposition")]
    [Authorize(Roles = "sales_executive,irm,super_admin")]
    public async Task<ActionResult<ApiResponse<CallRecordDto>>> ProcessDisposition(
        [FromBody] CallDispositionDto request,
        CancellationToken ct = default)
    {
        if (IsAdminCaller())
        {
            return StatusCode(StatusCodes.Status403Forbidden,
                ApiResponse<CallRecordDto>.FailureResult("Access denied: Admin roles cannot submit call dispositions."));
        }

        var role = (_currentUser.Role ?? string.Empty).ToLowerInvariant();

        if (role == "irm")
        {
            var normalizedModule = IrmOtherService.NormalizeModule(request.Module);
            if (!string.IsNullOrWhiteSpace(normalizedModule))
            {
                if (!IrmOtherService.ModuleOutcomes.TryGetValue(normalizedModule, out var allowedOutcomes))
                {
                    return BadRequest(ApiResponse<CallRecordDto>.FailureResult($"Invalid module '{request.Module}'. Allowed IRM modules are: my_leads, follow_up, kyc, opportunities, investor_360, all_leads, other."));
                }

                var dispo = request.Disposition?.Trim() ?? string.Empty;
                if (!allowedOutcomes.Any(o => o.Equals(dispo, StringComparison.OrdinalIgnoreCase)))
                {
                    return BadRequest(ApiResponse<CallRecordDto>.FailureResult($"Disposition '{request.Disposition}' is not valid for module '{request.Module}'."));
                }
            }

            if (request.Disposition != null && request.Disposition.Trim().Equals("Other", StringComparison.OrdinalIgnoreCase))
            {
                var effectiveReason = (request.Reason ?? request.Notes)?.Trim();
                if (string.IsNullOrWhiteSpace(effectiveReason))
                {
                    return BadRequest(ApiResponse<CallRecordDto>.FailureResult("Reason is required when disposition is Other."));
                }
            }
        }
        else
        {
            request.Module = null;
            if (request.Disposition != null && request.Disposition.Trim().Equals("Other", StringComparison.OrdinalIgnoreCase))
            {
                var effectiveReason = (request.Reason ?? request.Notes)?.Trim();
                if (string.IsNullOrWhiteSpace(effectiveReason))
                {
                    return BadRequest(ApiResponse<CallRecordDto>.FailureResult("Reason is required when disposition is Other."));
                }
            }
        }

        var result = await _callService.ProcessDispositionAsync(request, ct);
        if (!result.Success)
        {
            if (result.Message.StartsWith("Unauthorized"))
                return Unauthorized(result);
            return BadRequest(result);
        }

        var callerDispoName = User.FindFirst("name")?.Value ?? "Agent";
        var callerDispoEmail = _currentUser.Email ?? "agent@ghl.com";
        var isIrmDispoCaller = role == "irm";
        var callerDispoRoleTitle = isIrmDispoCaller ? "IRM" : "Sales Executive";
        if (result.Data != null)
        {
            _context.AuditLogs.Add(new AuditLog
            {
                CompanyId = result.Data.CompanyId,
                Timestamp = DateTime.UtcNow,
                ActorName = callerDispoName,
                ActorEmail = callerDispoEmail,
                Action = "CALL_DISPOSITION",
                EntityType = "CallRecord",
                EntityId = result.Data.Id.ToString(),
                LeadId = result.Data.LeadId,
                CustomerId = result.Data.CustomerId,
                Module = isIrmDispoCaller ? "IRM" : "Leads",
                Details = $"{callerDispoRoleTitle} {callerDispoName} processed call disposition '{result.Data.Disposition}' for lead/contact '{result.Data.ContactName}'" +
                          (!string.IsNullOrWhiteSpace(result.Data.Notes) ? $", Notes: {result.Data.Notes}" : "") +
                          (!string.IsNullOrWhiteSpace(result.Data.Reason) ? $", Reason: {result.Data.Reason}" : ""),
                Status = "success"
            });
            await _context.SaveChangesAsync(ct);
        }

        return Ok(result);
    }

    [HttpGet("other")]
    public async Task<IActionResult> GetOtherRecords(
        [FromServices] IIrmOtherService otherService,
        [FromQuery] string? module,
        [FromQuery] string? search,
        [FromQuery] int? irmId,
        CancellationToken ct = default)
    {
        var companyId = _currentUser.CompanyId ?? User.GetCompanyId();
        var role = (_currentUser.Role ?? User.GetUserRole()).ToLowerInvariant();
        int? effectiveIrmId = (role == "irm") ? (_currentUser.UserId ?? User.GetUserId()) : irmId;

        var result = await otherService.GetOtherRecordsAsync(companyId, effectiveIrmId, module, search, ct);
        return Ok(result);
    }

    [HttpPost("other/{callId:int}/move")]
    [Authorize(Roles = "sales_executive,irm,super_admin")]
    public async Task<IActionResult> MoveOtherRecord(
        int callId,
        [FromQuery] string? targetModule,
        [FromServices] IIrmOtherService otherService,
        CancellationToken ct = default)
    {
        if (IsAdminCaller())
        {
            return StatusCode(StatusCodes.Status403Forbidden,
                ApiResponse<object>.FailureResult("Access denied: Admin roles cannot move call records."));
        }

        var companyId = _currentUser.CompanyId ?? User.GetCompanyId();
        var result = await otherService.MoveOtherRecordAsync(companyId, callId, targetModule, ct);
        if (!result.Success) return BadRequest(result);
        return Ok(result);
    }

    [HttpGet("outcomes")]
    [HttpGet("call-outcomes")]
    public IActionResult GetCallOutcomes(
        [FromServices] IIrmOtherService otherService,
        [FromQuery] string? module)
    {
        var role = (_currentUser.Role ?? User.GetUserRole()).ToLowerInvariant();
        if (role == "sales_executive")
        {
            var salesExecOutcomes = new List<string>
            {
                "Interested",
                "Follow-up Required",
                "Call Back",
                "Not Interested",
                "Wrong Number",
                "No Response"
            };
            return Ok(ApiResponse<List<string>>.SuccessResponse(salesExecOutcomes, "Sales Executive call outcomes retrieved successfully."));
        }

        if (!string.IsNullOrWhiteSpace(module))
        {
            var normalized = IrmOtherService.NormalizeModule(module);
            if (normalized != null)
            {
                var irmOutcomes = otherService.GetCallOutcomes();
                if (irmOutcomes.Data != null && irmOutcomes.Data.TryGetValue(normalized, out var list))
                {
                    return Ok(ApiResponse<List<string>>.SuccessResponse(list, $"Call outcomes for module {normalized} retrieved."));
                }
            }
        }

        if (role == "irm")
        {
            return Ok(otherService.GetCallOutcomes());
        }

        var defaultOutcomes = new List<string>
        {
            "Interested",
            "Follow-up Required",
            "Call Back",
            "Not Interested",
            "Wrong Number",
            "No Response"
        };
        return Ok(ApiResponse<List<string>>.SuccessResponse(defaultOutcomes, "Sales Executive call outcomes retrieved successfully."));
    }

    [HttpPost("send-customer-message")]
    [Authorize(Roles = "sales_executive,irm,super_admin")]
    public async Task<ActionResult<ApiResponse<SendCustomerMessageResponseDto>>> SendCustomerMessage(
        [FromBody] SendCustomerMessageRequestDto dto,
        CancellationToken ct = default)
    {
        if (IsAdminCaller())
        {
            return StatusCode(StatusCodes.Status403Forbidden,
                ApiResponse<SendCustomerMessageResponseDto>.FailureResult("Access denied: Admin roles cannot send customer follow-up messages."));
        }

        var role = (_currentUser.Role ?? string.Empty).ToLowerInvariant();
        var agentId = _currentUser.UserId;
        if (!agentId.HasValue || agentId.Value <= 0)
            return Unauthorized(ApiResponse<SendCustomerMessageResponseDto>.FailureResult("Unauthorized: User ID is missing."));

        var companyId = _currentUser.CompanyId;
        if (!companyId.HasValue || companyId.Value <= 0)
            return Unauthorized(ApiResponse<SendCustomerMessageResponseDto>.FailureResult("Unauthorized: Company ID is missing."));

        var user = await _context.Users.FindAsync(new object[] { agentId.Value }, ct);
        var senderName = user?.Name ?? "IRM Advisor";
        var senderRole = _currentUser.Role == "irm" ? "Investor Relations Manager" : (_currentUser.Role ?? "Sales Executive");

        var channel = string.IsNullOrWhiteSpace(dto.Channel) ? "email" : dto.Channel.Trim().ToLowerInvariant();

        // All referenced records must belong to the caller's company.
        Customer? targetCustomer = null;
        Lead? targetLead = null;
        GhlDeal? targetDeal = null;
        if (dto.CustomerId.HasValue)
        {
            targetCustomer = await _context.Customers.FirstOrDefaultAsync(c => c.Id == dto.CustomerId.Value && c.CompanyId == companyId.Value, ct);
            if (targetCustomer == null)
                return NotFound(ApiResponse<SendCustomerMessageResponseDto>.FailureResult("Customer not found."));
        }
        if (dto.LeadId.HasValue)
        {
            targetLead = await _context.Leads.FirstOrDefaultAsync(l => l.Id == dto.LeadId.Value && l.CompanyId == companyId.Value, ct);
            if (targetLead == null)
                return NotFound(ApiResponse<SendCustomerMessageResponseDto>.FailureResult("Lead not found."));
        }
        if (dto.DealId.HasValue)
        {
            targetDeal = await _context.GhlDeals.FirstOrDefaultAsync(d => d.Id == dto.DealId.Value && d.CompanyId == companyId.Value, ct);
            if (targetDeal == null)
                return NotFound(ApiResponse<SendCustomerMessageResponseDto>.FailureResult("Deal not found."));
        }
        if (targetCustomer == null && targetLead == null && targetDeal == null)
            return BadRequest(ApiResponse<SendCustomerMessageResponseDto>.FailureResult("A customer, lead or deal must be specified."));
        if (targetCustomer == null && targetDeal?.CustomerId != null)
        {
            targetCustomer = await _context.Customers.FirstOrDefaultAsync(c => c.Id == targetDeal.CustomerId.Value && c.CompanyId == companyId.Value, ct);
        }

        // The recipient is always a contact on file: a supplied email/phone must match the record (or be omitted).
        var knownEmails = new[] { targetCustomer?.Email, targetLead?.Email }
            .Where(e => !string.IsNullOrWhiteSpace(e)).Select(e => e!.Trim()).ToList();
        var knownPhones = new[] { targetCustomer?.Phone, targetLead?.Phone }
            .Where(ph => !string.IsNullOrWhiteSpace(ph)).Select(ph => ph!.Trim()).ToList();

        var recipientEmail = dto.RecipientEmail?.Trim();
        if (!string.IsNullOrWhiteSpace(recipientEmail))
        {
            var match = knownEmails.FirstOrDefault(e => string.Equals(e, recipientEmail, StringComparison.OrdinalIgnoreCase));
            if (match == null)
                return BadRequest(ApiResponse<SendCustomerMessageResponseDto>.FailureResult("Recipient email must match the email on file for this contact."));
            recipientEmail = match;
        }
        else
        {
            recipientEmail = knownEmails.FirstOrDefault();
        }

        var recipientPhone = dto.RecipientPhone?.Trim();
        if (!string.IsNullOrWhiteSpace(recipientPhone))
        {
            var norm = backend.Helpers.ContactNormalizer.NormalizePhone(recipientPhone);
            var match = knownPhones.FirstOrDefault(ph => norm != null && backend.Helpers.ContactNormalizer.NormalizePhone(ph) == norm);
            if (match == null)
                return BadRequest(ApiResponse<SendCustomerMessageResponseDto>.FailureResult("Recipient phone must match the phone on file for this contact."));
            recipientPhone = match;
        }
        else
        {
            recipientPhone = knownPhones.FirstOrDefault();
        }

        bool delivered = false;
        string deliveryResult;
        string? effectiveRecipient = null;

        // Channel-specific processing and provider verification
        if (channel == "email")
        {
            effectiveRecipient = recipientEmail;
            if (string.IsNullOrWhiteSpace(recipientEmail))
            {
                delivered = false;
                deliveryResult = "Message delivery unavailable: No email address on file for this contact. SMS and WhatsApp gateways are not configured on the server.";
            }
            else if (!recipientEmail.Contains('@') || !recipientEmail.Contains('.'))
            {
                delivered = false;
                deliveryResult = $"Message delivery failed: '{recipientEmail}' is not a valid email address.";
            }
            else
            {
                var recipientDisplayName = string.IsNullOrWhiteSpace(dto.RecipientName) ? "Valued Client" : dto.RecipientName.Trim();
                var subject = $"Follow-up from GHL India Ventures - {recipientDisplayName}";
                var encodedBody = System.Net.WebUtility.HtmlEncode(dto.Message).Replace("\n", "<br/>");

                var htmlContent = $@"
<!DOCTYPE html>
<html>
<body style=""font-family: Arial, sans-serif; background-color: #f8fafc; padding: 24px; color: #1e293b;"">
  <div style=""max-width: 600px; margin: 0 auto; background: #ffffff; border-radius: 8px; border: 1px solid #e2e8f0; overflow: hidden;"">
    <div style=""background: #0f172a; padding: 20px 24px; border-bottom: 3px solid #0284c7;"">
      <h2 style=""margin: 0; color: #ffffff; font-size: 18px;"">GHL India Ventures</h2>
      <p style=""margin: 4px 0 0; color: #94a3b8; font-size: 12px;"">Institutional Wealth & Investor Relations</p>
    </div>
    <div style=""padding: 24px; line-height: 1.6; font-size: 14px;"">
      <p style=""margin-top: 0;"">Dear {recipientDisplayName},</p>
      <div style=""background: #f1f5f9; padding: 16px; border-radius: 6px; border-left: 4px solid #0284c7; margin: 16px 0;"">
        {encodedBody}
      </div>
      <p style=""margin-bottom: 0; color: #64748b; font-size: 13px;"">
        If you have any questions or wish to reschedule our discussion, please reply directly to this email.
      </p>
    </div>
    <div style=""padding: 16px 24px; background: #f8fafc; border-top: 1px solid #e2e8f0; font-size: 12px; color: #64748b;"">
      <strong>{senderName}</strong><br/>
      {senderRole} • GHL India Ventures
    </div>
  </div>
</body>
</html>";

                var sendOk = await _emailService.SendEmailAsync(recipientEmail, subject, htmlContent, ct);
                if (sendOk)
                {
                    delivered = true;
                    deliveryResult = $"Delivered successfully to {recipientEmail} via Email (SMTP)";
                }
                else
                {
                    delivered = false;
                    deliveryResult = $"Email dispatch failed: {_emailService.LastError ?? "SMTP server connection error"}";
                }
            }
        }
        else if (channel == "sms" || channel == "whatsapp")
        {
            effectiveRecipient = recipientPhone;
            var normalized = _twilioMessaging.NormalizeNumber(recipientPhone);
            if (string.IsNullOrWhiteSpace(recipientPhone) || normalized == null)
            {
                delivered = false;
                deliveryResult = $"{channel.ToUpperInvariant()} delivery unavailable: No valid phone number on file for this contact.";
            }
            else
            {
                var sent = await _twilioMessaging.SendAsync(channel, normalized, dto.Message, ct);
                _context.MessageLogs.Add(new MessageLog
                {
                    CompanyId = companyId.Value,
                    Channel = channel,
                    ToNumber = normalized,
                    FromNumber = sent.FromNumber ?? string.Empty,
                    Body = dto.Message,
                    Status = sent.Success ? sent.Status : "failed",
                    TwilioSid = sent.Sid,
                    ErrorCode = sent.ErrorCode,
                    ErrorMessage = sent.ErrorMessage,
                    LeadId = dto.LeadId,
                    CustomerId = dto.CustomerId,
                    SentById = _currentUser.UserId,
                    SentByName = senderName,
                    CreatedAt = DateTime.UtcNow
                });
                delivered = sent.Success;
                deliveryResult = sent.Success
                    ? $"{channel.ToUpperInvariant()} queued via Twilio (SID: {sent.Sid})."
                    : $"{channel.ToUpperInvariant()} dispatch failed: {sent.ErrorMessage ?? "Twilio error"}";
            }
        }
        else
        {
            delivered = false;
            deliveryResult = $"Message delivery failed: Unsupported channel '{channel}'.";
        }

        // Record communication activity in Customer and/or Lead notes & deals, attributed to signed-in IRM
        var activityTimestamp = DateTime.UtcNow;
        var channelTag = channel.ToUpperInvariant();
        var activityLogSnippet = $"[{activityTimestamp:yyyy-MM-dd HH:mm:ss} UTC] [No Response Follow-up Message via {channelTag} - {(delivered ? "Delivered" : "Delivery Failed")}] By {senderName} ({senderRole}):\nRecipient: {effectiveRecipient ?? "None"}\nMessage: {dto.Message}\nStatus: {deliveryResult}";

        if (dto.CustomerId.HasValue)
        {
            var customer = targetCustomer;
            if (customer != null)
            {
                customer.Notes = string.IsNullOrWhiteSpace(customer.Notes)
                    ? activityLogSnippet
                    : $"{customer.Notes}\n\n{activityLogSnippet}";
                customer.LastContactedAt = activityTimestamp;
            }
        }

        if (dto.LeadId.HasValue)
        {
            var lead = targetLead;
            if (lead != null)
            {
                lead.Notes = string.IsNullOrWhiteSpace(lead.Notes)
                    ? activityLogSnippet
                    : $"{lead.Notes}\n\n{activityLogSnippet}";
            }
        }

        // If deal is referenced or identifiable, record GhlDealActivity
        GhlDeal? deal = null;
        if (dto.DealId.HasValue)
        {
            deal = targetDeal;
        }
        else if (dto.CustomerId.HasValue)
        {
            deal = await _context.GhlDeals
                .Where(d => d.CompanyId == companyId.Value && d.CustomerId == dto.CustomerId.Value)
                .OrderByDescending(d => d.CreatedAt)
                .FirstOrDefaultAsync(ct);
        }

        if (deal != null)
        {
            _context.GhlDealActivities.Add(new GhlDealActivity
            {
                DealId = deal.Id,
                CompanyId = companyId.Value,
                Type = channel,
                Text = $"[No Response Message ({channelTag}) - {(delivered ? "Sent" : "Failed")} to {effectiveRecipient}]: {dto.Message} (Result: {deliveryResult})",
                LoggedByName = senderName,
                LoggedByRole = senderRole,
                Timestamp = activityTimestamp,
                CreatedAt = activityTimestamp
            });
        }

        await _context.SaveChangesAsync(ct);

        var response = new SendCustomerMessageResponseDto
        {
            Success = delivered,
            Delivered = delivered,
            Channel = channel,
            Recipient = effectiveRecipient,
            Message = dto.Message,
            DeliveryResult = deliveryResult,
            SentAt = activityTimestamp,
            SentByName = senderName,
            SentByRole = senderRole
        };

        if (!delivered)
        {
            return Ok(ApiResponse<SendCustomerMessageResponseDto>.FailureResult(
                deliveryResult,
                response));
        }

        return Ok(ApiResponse<SendCustomerMessageResponseDto>.SuccessResult(
            response, 
            "Customer message dispatched successfully."));
    }

    private static Dictionary<string, string> DeserializeCustomFields(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return new Dictionary<string, string>();
        try
        {
            return JsonSerializer.Deserialize<Dictionary<string, string>>(json) ?? new Dictionary<string, string>();
        }
        catch
        {
            return new Dictionary<string, string>();
        }
    }
}
