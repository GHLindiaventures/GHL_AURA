using backend.Data;
using backend.DTOs.Common;
using backend.Models.Entities;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;
using System.Text.Json;
using System.Security.Cryptography;
using System.Text;
using backend.Helpers;

namespace backend.Controllers.Webhooks;

[ApiController]
[Route("api/[controller]")]
[EnableRateLimiting("public")]
public class WebhooksController : ControllerBase
{
    private readonly ApplicationDbContext _context;
    private readonly ILogger<WebhooksController> _logger;
    private readonly IConfiguration _configuration;
    private readonly backend.Services.Implementations.IReinvestmentRequestService _reinvestments;

    public WebhooksController(ApplicationDbContext context, ILogger<WebhooksController> logger, IConfiguration configuration,
        backend.Services.Implementations.IReinvestmentRequestService reinvestments)
    {
        _context = context;
        _logger = logger;
        _configuration = configuration;
        _reinvestments = reinvestments;
    }

    /// <summary>
    /// Website lead intake. Requires the shared secret in the X-Webhook-Key header
    /// (configuration "Webhooks:LeadApiKey"); leads go to company "Webhooks:LeadCompanyId" (default 1).
    /// </summary>
    [HttpPost("leads")]
    [Microsoft.AspNetCore.Authorization.AllowAnonymous]
    public async Task<ActionResult<ApiResponse<string>>> SubmitLead([FromBody] WebsiteLeadSubmissionDto request, CancellationToken ct)
    {
        var configuredKey = _configuration["Webhooks:LeadApiKey"];
        if (string.IsNullOrWhiteSpace(configuredKey))
        {
            return StatusCode(StatusCodes.Status503ServiceUnavailable, ApiResponse<string>.FailureResult("Webhook not configured."));
        }

        var suppliedKey = Request.Headers["X-Webhook-Key"].ToString();
        if (string.IsNullOrEmpty(suppliedKey) ||
            !CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(suppliedKey), Encoding.UTF8.GetBytes(configuredKey)))
        {
            _logger.LogWarning("Rejected website lead webhook call with missing/invalid key from {RemoteIp}", HttpContext.Connection.RemoteIpAddress);
            return Unauthorized(ApiResponse<string>.FailureResult("Invalid webhook key."));
        }

        if (request == null)
        {
            return BadRequest(ApiResponse<string>.FailureResult("Request body is required."));
        }

        var name = request.FullName?.Trim() ?? string.Empty;
        var email = request.Email?.Trim() ?? string.Empty;
        var phone = request.Phone?.Trim() ?? string.Empty;
        var errors = new List<string>();
        if (string.IsNullOrEmpty(name)) errors.Add("FullName is required.");
        if (name.Length > 150) errors.Add("FullName must be at most 150 characters.");
        if (string.IsNullOrEmpty(email) && string.IsNullOrEmpty(phone)) errors.Add("Phone or Email is required.");
        if (email.Length > 255) errors.Add("Email must be at most 255 characters.");
        if (!string.IsNullOrEmpty(email) && !new System.ComponentModel.DataAnnotations.EmailAddressAttribute().IsValid(email)) errors.Add("Email is invalid.");
        if (phone.Length > 50) errors.Add("Phone must be at most 50 characters.");
        if (!string.IsNullOrEmpty(phone) && ContactNormalizer.NormalizePhone(phone) == null) errors.Add("Phone is invalid.");
        if ((request.City?.Length ?? 0) > 150) errors.Add("City must be at most 150 characters.");
        if ((request.InvestmentAmount?.Length ?? 0) > 100) errors.Add("InvestmentAmount must be at most 100 characters.");
        if ((request.Message?.Length ?? 0) > 4000) errors.Add("Message must be at most 4000 characters.");
        if (errors.Count > 0)
        {
            return BadRequest(ApiResponse<string>.FailureResult("Validation failed", errors));
        }

        var companyId = _configuration.GetValue<int?>("Webhooks:LeadCompanyId") ?? 1;

        // Somebody the company already knows (investor, KYC in progress, customer) does not become a second lead:
        // the enquiry waits as a reinvestment request for the admin to hand to an IRM.
        var source = string.Equals(request.Source?.Trim(), "meta", StringComparison.OrdinalIgnoreCase) ||
                     string.Equals(request.Source?.Trim(), "meta ads", StringComparison.OrdinalIgnoreCase)
            ? "Meta Ads" : "Website";
        var known = await _reinvestments.RecordAsync(new backend.Services.Implementations.ReinvestmentEnquiry
        {
            CompanyId = companyId,
            Source = source,
            Name = name,
            Phone = phone,
            Email = email,
            City = request.City,
            InvestmentAmount = request.InvestmentAmount,
            Message = request.Message,
        }, ct);
        if (known != null)
        {
            _logger.LogInformation("Enquiry from existing contact recorded as reinvestment request {RequestId} (new: {IsNew}, kind: {Kind}).",
                known.Value.Request.Id, known.Value.IsNew, known.Value.Match.Kind);
            return Ok(ApiResponse<string>.SuccessResult("reinvestment:" + known.Value.Request.Id, "Existing investor enquiry recorded."));
        }

        // Dedupe by normalized phone / email within the company.
        var normPhone = ContactNormalizer.NormalizePhone(phone);
        var normEmail = ContactNormalizer.NormalizeEmail(email);
        var existingId = await _context.Leads.AsNoTracking()
            .Where(l => l.CompanyId == companyId &&
                        ((normPhone != null && l.NormalizedPhone == normPhone) ||
                         (normEmail != null && l.NormalizedEmail == normEmail)))
            .Select(l => (int?)l.Id)
            .FirstOrDefaultAsync(ct);
        if (existingId.HasValue)
        {
            _logger.LogInformation("Website lead matched existing lead {LeadId} in company {CompanyId}; not duplicated.", existingId.Value, companyId);
            return Ok(ApiResponse<string>.SuccessResult(existingId.Value.ToString(), "Lead already exists."));
        }

        // Website leads must land unassigned
        var newLead = new Lead
        {
            Name = name,
            Email = email,
            Phone = phone,
            Location = request.City?.Trim() ?? string.Empty,
            Source = "Website Inbound",
            Status = "New",
            Priority = "Medium",
            Notes = request.Message ?? string.Empty,
            CompanyId = companyId,
            AssignedAgentId = null,
            CreatedAt = DateTime.UtcNow,
            CustomFieldsJson = JsonSerializer.Serialize(new
            {
                investmentCapacity = request.InvestmentAmount,
                isAccredited = request.IsAccredited
            })
        };

        _context.Leads.Add(newLead);
        await _context.SaveChangesAsync(ct);

        _logger.LogInformation("Saved website lead {LeadId} for company {CompanyId}.", newLead.Id, companyId);

        return Ok(ApiResponse<string>.SuccessResult(newLead.Id.ToString(), "Lead captured successfully."));
    }
}

public class WebsiteLeadSubmissionDto
{
    public string FullName { get; set; } = string.Empty;
    public string Email { get; set; } = string.Empty;
    public string Phone { get; set; } = string.Empty;
    public string City { get; set; } = string.Empty;
    public string InvestmentAmount { get; set; } = string.Empty;
    public string Message { get; set; } = string.Empty;
    public bool IsAccredited { get; set; }
    /// <summary>Optional: "Meta Ads" when the form comes from a Meta lead ad (default Website).</summary>
    public string? Source { get; set; }
}
