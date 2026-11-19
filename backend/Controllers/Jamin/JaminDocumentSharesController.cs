using System.Security.Cryptography;
using System.Text.Json;
using backend.Authentication.Interfaces;
using backend.Data;
using backend.DTOs.Common;
using backend.DTOs.Jamin;
using backend.Models.Entities;
using backend.Services.Interfaces;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.StaticFiles;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace backend.Controllers.Jamin;

/// <summary>
/// Jamin Bazaar — share a plot's document pack (project legal docs + plot docs + cost sheet) with a
/// customer during a hold, and track the customer's verification (viewed / queries / verified).
/// </summary>
[ApiController]
[Route("api/jamin/document-shares")]
[Authorize]
public class JaminDocumentSharesController : JaminTenantControllerBase
{
    public const string ProjectDocEntityType = "jamin_project";
    public const string PlotDocEntityType = "jamin_plot";

    private static readonly HashSet<string> AllowedStatuses = new(StringComparer.OrdinalIgnoreCase)
    {
        "Shared", "Viewed", "Under Verification", "Queries Raised", "Verified", "Revoked"
    };

    private readonly ApplicationDbContext _db;
    private readonly ICurrentUserService _currentUser;
    private readonly IEmailService _email;
    private readonly IWebHostEnvironment _env;

    private const long MaxAttachmentBytes = 20L * 1024 * 1024; // keeps the mail under typical 25 MB provider limits

    public JaminDocumentSharesController(ApplicationDbContext db, ICurrentUserService currentUser, IEmailService email, IWebHostEnvironment env)
    {
        _db = db;
        _currentUser = currentUser;
        _email = email;
        _env = env;
    }

    /// <summary>All documents that can go into a plot's pack: the project's legal docs + the plot's own docs.</summary>
    [HttpGet("pack-documents")]
    public async Task<IActionResult> GetPackDocuments([FromQuery] int plotId, CancellationToken ct)
    {
        var plot = await _db.JaminPlots.AsNoTracking().FirstOrDefaultAsync(p => p.Id == plotId && p.CompanyId == JaminCompanyId, ct);
        if (plot == null) return NotFound(ApiResponse<List<PackDocumentDto>>.FailureResult("Plot not found."));
        var docs = await LoadPackDocumentsAsync(plot, ct);
        return Ok(ApiResponse<List<PackDocumentDto>>.SuccessResult(docs));
    }

    [HttpGet]
    public async Task<IActionResult> GetShares([FromQuery] int? projectId, [FromQuery] int? plotId, [FromQuery] int? leadId, CancellationToken ct)
    {
        var query = _db.PlotDocumentShares.AsNoTracking().Include(s => s.Plot).Where(s => s.CompanyId == JaminCompanyId);
        if (projectId.HasValue) query = query.Where(s => s.ProjectId == projectId.Value);
        if (plotId.HasValue) query = query.Where(s => s.PlotId == plotId.Value);
        if (leadId.HasValue) query = query.Where(s => s.LeadId == leadId.Value);
        var list = await query.OrderByDescending(s => s.SharedAt).Take(500).ToListAsync(ct);
        return Ok(ApiResponse<List<PlotDocumentShareDto>>.SuccessResult(list.Select(ToDto).ToList()));
    }

    [HttpPost]
    public async Task<IActionResult> CreateShare([FromBody] CreatePlotDocumentShareDto dto, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(dto.RecipientName) || string.IsNullOrWhiteSpace(dto.RecipientPhone))
            return BadRequest(ApiResponse<PlotDocumentShareDto>.FailureResult("Recipient name and phone are required."));

        var plot = await _db.JaminPlots.FirstOrDefaultAsync(p => p.Id == dto.PlotId && p.CompanyId == JaminCompanyId, ct);
        if (plot == null) return NotFound(ApiResponse<PlotDocumentShareDto>.FailureResult("Plot not found."));

        var available = await LoadPackDocumentsAsync(plot, ct);
        var availableIds = available.Select(d => d.Id).ToHashSet();
        var docIds = (dto.DocumentIds ?? new()).Distinct().Where(availableIds.Contains).ToList();
        if (docIds.Count == 0 && !dto.IncludeCostSheet)
            return BadRequest(ApiResponse<PlotDocumentShareDto>.FailureResult("Select at least one document or include the cost sheet."));

        var now = DateTime.UtcNow;
        DateTime expiresAt;
        if (dto.ExpiresAt.HasValue)
        {
            expiresAt = dto.ExpiresAt.Value.Kind == DateTimeKind.Unspecified
                ? DateTime.SpecifyKind(dto.ExpiresAt.Value, DateTimeKind.Utc)
                : dto.ExpiresAt.Value.ToUniversalTime();
        }
        else
        {
            expiresAt = plot.Status == "Hold" && plot.HoldExpiresAt.HasValue && plot.HoldExpiresAt.Value > now
                ? plot.HoldExpiresAt.Value
                : now.AddDays(7);
        }
        if (expiresAt <= now.AddMinutes(5)) return BadRequest(ApiResponse<PlotDocumentShareDto>.FailureResult("Link expiry must be in the future."));
        if (expiresAt > now.AddDays(60)) expiresAt = now.AddDays(60);

        var channel = (dto.Channel ?? "link").Trim().ToLowerInvariant();
        if (channel is not ("whatsapp" or "email" or "link")) channel = "link";

        var leadId = dto.LeadId ?? plot.HeldByLeadId;
        var customerId = dto.CustomerId ?? plot.HeldByCustomerId;

        var share = new PlotDocumentShare
        {
            CompanyId = JaminCompanyId,
            PlotId = plot.Id,
            ProjectId = plot.ProjectId,
            LeadId = leadId,
            CustomerId = customerId,
            RecipientName = dto.RecipientName.Trim(),
            RecipientPhone = dto.RecipientPhone.Trim(),
            RecipientEmail = string.IsNullOrWhiteSpace(dto.RecipientEmail) ? null : dto.RecipientEmail.Trim(),
            Channel = channel,
            Token = Convert.ToHexString(RandomNumberGenerator.GetBytes(24)).ToLowerInvariant(),
            DocumentIdsJson = JsonSerializer.Serialize(docIds),
            IncludeCostSheet = dto.IncludeCostSheet,
            Message = string.IsNullOrWhiteSpace(dto.Message) ? null : dto.Message.Trim(),
            SharedById = _currentUser.UserId,
            SharedByName = _currentUser.Name ?? "Sales Team",
            SharedAt = now,
            ExpiresAt = expiresAt,
            Status = "Shared",
        };
        _db.PlotDocumentShares.Add(share);

        AddAudit("DOCUMENTS_SHARED", share, plot.PlotNumber,
            $"Document pack for {plot.PlotNumber} ({docIds.Count} document(s){(dto.IncludeCostSheet ? " + cost sheet" : "")}) shared with {share.RecipientName} via {channel}. Link valid until {expiresAt:dd MMM yyyy, hh:mm tt} UTC.");

        await _db.SaveChangesAsync(ct);
        share.Plot = plot;
        return Ok(ApiResponse<PlotDocumentShareDto>.SuccessResult(ToDto(share), "Document pack shared."));
    }

    /// <summary>
    /// Emails the uploaded documents themselves (as attachments, not a link) to the buyer, with the cost sheet in the mail body.
    /// The send is recorded as a share, so it shows in the plot's document history.
    /// </summary>
    [HttpPost("send-email")]
    public async Task<IActionResult> SendDocumentsByEmail([FromBody] SendDocumentsEmailDto dto, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(dto.RecipientEmail))
            return BadRequest(ApiResponse<SendDocumentsEmailResultDto>.FailureResult("The buyer's email address is required to send the documents."));

        var plot = await _db.JaminPlots.Include(p => p.Project).FirstOrDefaultAsync(p => p.Id == dto.PlotId && p.CompanyId == JaminCompanyId, ct);
        if (plot == null) return NotFound(ApiResponse<SendDocumentsEmailResultDto>.FailureResult("Plot not found."));

        var available = await LoadPackDocumentsAsync(plot, ct);
        var requested = dto.DocumentIds ?? new List<int>();
        var wanted = requested.Count == 0 ? available : available.Where(d => requested.Contains(d.Id)).ToList();
        if (wanted.Count == 0 && !dto.IncludeCostSheet)
            return BadRequest(ApiResponse<SendDocumentsEmailResultDto>.FailureResult("There are no uploaded documents for this plot yet. Upload them from the plot details first."));

        var webRoot = _env.WebRootPath ?? Path.Combine(Directory.GetCurrentDirectory(), "wwwroot");
        var types = new FileExtensionContentTypeProvider();
        var attachments = new List<EmailAttachment>();
        var sentDocIds = new List<int>();
        var skipped = new List<string>();
        var usedNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        long total = 0;
        foreach (var d in wanted)
        {
            var rel = d.FileUrl ?? string.Empty;
            var file = Path.GetFileName(rel.Replace('/', Path.DirectorySeparatorChar));
            var full = string.IsNullOrWhiteSpace(file) ? string.Empty : Path.Combine(webRoot, "uploads", file);
            if (string.IsNullOrWhiteSpace(file) || !System.IO.File.Exists(full)) { skipped.Add(d.Name); continue; }

            var bytes = await System.IO.File.ReadAllBytesAsync(full, ct);
            if (total + bytes.Length > MaxAttachmentBytes) { skipped.Add(d.Name + " (too large for one email)"); continue; }
            total += bytes.Length;

            var ext = Path.GetExtension(file);
            var baseName = string.Concat(d.Name.Where(ch => !Path.GetInvalidFileNameChars().Contains(ch))).Trim();
            if (string.IsNullOrWhiteSpace(baseName)) baseName = "document";
            var name = baseName.EndsWith(ext, StringComparison.OrdinalIgnoreCase) ? baseName : baseName + ext;
            var unique = name;
            var n = 2;
            while (!usedNames.Add(unique)) unique = Path.GetFileNameWithoutExtension(name) + " (" + n++ + ")" + ext;
            if (!types.TryGetContentType(file, out var mime)) mime = "application/octet-stream";
            attachments.Add(new EmailAttachment(unique, bytes, mime));
            sentDocIds.Add(d.Id);
        }
        if (attachments.Count == 0 && !dto.IncludeCostSheet)
            return BadRequest(ApiResponse<SendDocumentsEmailResultDto>.FailureResult("None of the selected documents could be attached (files missing or too large)."));

        string Enc(string? v) => System.Net.WebUtility.HtmlEncode(v ?? string.Empty);
        var sb = new System.Text.StringBuilder();
        var who = dto.RecipientName.Trim().Length > 0 ? dto.RecipientName.Trim() : "Sir/Madam";
        sb.Append($"<p>Hello {Enc(who)},</p>");
        sb.Append($"<p>Thank you for your interest in <strong>{Enc(plot.PlotNumber)}</strong> at <strong>{Enc(plot.Project?.Name)}</strong>. ");
        sb.Append(attachments.Count > 0
            ? $"Please find the {attachments.Count} legal document(s) attached for your (and your lawyer's / bank's) verification.</p>"
            : "The cost sheet is below.</p>");
        if (dto.IncludeCostSheet)
        {
            var stamp = Math.Round(plot.Price * 0.07m, 0);
            var reg = Math.Round(plot.Price * 0.02m, 0);
            var inr = new System.Globalization.CultureInfo("en-IN");
            sb.Append("<table style='border-collapse:collapse;font-size:14px'>");
            void Row(string k, string v) => sb.Append($"<tr><td style='padding:4px 14px 4px 0;color:#555'>{Enc(k)}</td><td style='padding:4px 0'><strong>{Enc(v)}</strong></td></tr>");
            Row("Plot", plot.PlotNumber);
            Row("Area", $"{plot.AreaSqFt} sq.ft");
            Row("Facing", plot.Facing ?? "-");
            Row("Rate", $"₹{plot.PricePerSqft.ToString("N0", inr)}/sq.ft");
            Row("Plot price", $"₹{plot.Price.ToString("N0", inr)}");
            Row("Stamp duty (est. 7%)", $"₹{stamp.ToString("N0", inr)}");
            Row("Registration (est. 2%)", $"₹{reg.ToString("N0", inr)}");
            sb.Append("</table><p style='font-size:12px;color:#777'>Indicative estimate. Stamp duty and registration are finally calculated on the government guideline value at registration.</p>");
        }
        if (!string.IsNullOrWhiteSpace(dto.Message)) sb.Append($"<p>{Enc(dto.Message)}</p>");
        sb.Append($"<p>Regards,<br/>{Enc(_currentUser.Name ?? "Jamin Bazaar")}<br/>Jamin Bazaar</p>");

        var subject = $"Legal documents — {plot.PlotNumber}{(plot.Project != null ? ", " + plot.Project.Name : string.Empty)}";
        var ok = await _email.SendEmailWithAttachmentsAsync(dto.RecipientEmail.Trim(), subject, sb.ToString(), attachments, ct);
        if (!ok)
            return BadRequest(ApiResponse<SendDocumentsEmailResultDto>.FailureResult(_email.LastError ?? "The email could not be sent."));

        var now = DateTime.UtcNow;
        var share = new PlotDocumentShare
        {
            CompanyId = JaminCompanyId,
            PlotId = plot.Id,
            ProjectId = plot.ProjectId,
            LeadId = dto.LeadId ?? plot.HeldByLeadId,
            CustomerId = dto.CustomerId ?? plot.HeldByCustomerId,
            RecipientName = dto.RecipientName.Trim(),
            RecipientPhone = (dto.RecipientPhone ?? string.Empty).Trim(),
            RecipientEmail = dto.RecipientEmail.Trim(),
            Channel = "email",
            Token = Convert.ToHexString(RandomNumberGenerator.GetBytes(24)).ToLowerInvariant(),
            DocumentIdsJson = JsonSerializer.Serialize(sentDocIds),
            IncludeCostSheet = dto.IncludeCostSheet,
            Message = string.IsNullOrWhiteSpace(dto.Message) ? "Documents sent as email attachments." : dto.Message.Trim(),
            SharedById = _currentUser.UserId,
            SharedByName = _currentUser.Name ?? "Sales Team",
            SharedAt = now,
            ExpiresAt = plot.Status == "Hold" && plot.HoldExpiresAt.HasValue && plot.HoldExpiresAt.Value > now ? plot.HoldExpiresAt.Value : now.AddDays(7),
            Status = "Shared",
        };
        _db.PlotDocumentShares.Add(share);
        AddAudit("DOCUMENTS_EMAILED", share, plot.PlotNumber,
            $"{attachments.Count} document(s) for {plot.PlotNumber} emailed as attachments to {share.RecipientName} ({share.RecipientEmail}).");
        await _db.SaveChangesAsync(ct);

        return Ok(ApiResponse<SendDocumentsEmailResultDto>.SuccessResult(new SendDocumentsEmailResultDto
        {
            AttachedCount = attachments.Count,
            AttachedNames = attachments.Select(a => a.FileName).ToList(),
            SkippedNames = skipped,
            SentTo = share.RecipientEmail ?? string.Empty,
        }, $"Documents emailed to {share.RecipientEmail}."));
    }

    [HttpPut("{id:int}/status")]
    public async Task<IActionResult> UpdateStatus(int id, [FromBody] UpdatePlotDocumentShareStatusDto dto, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(dto.Status) || !AllowedStatuses.Contains(dto.Status))
            return BadRequest(ApiResponse<PlotDocumentShareDto>.FailureResult("Invalid verification status."));

        var share = await _db.PlotDocumentShares.Include(s => s.Plot).FirstOrDefaultAsync(s => s.Id == id && s.CompanyId == JaminCompanyId, ct);
        if (share == null) return NotFound(ApiResponse<PlotDocumentShareDto>.FailureResult("Share not found."));

        var status = AllowedStatuses.First(s => s.Equals(dto.Status, StringComparison.OrdinalIgnoreCase));
        share.Status = status;
        share.StatusNote = string.IsNullOrWhiteSpace(dto.Note) ? share.StatusNote : dto.Note.Trim();
        share.StatusUpdatedAt = DateTime.UtcNow;
        share.StatusUpdatedByName = _currentUser.Name ?? "Sales Team";

        AddAudit(status == "Revoked" ? "DOCUMENTS_SHARE_REVOKED" : "DOCUMENTS_VERIFICATION_UPDATED", share, share.Plot?.PlotNumber ?? $"Plot #{share.PlotId}",
            $"Document verification for {share.Plot?.PlotNumber} ({share.RecipientName}) set to '{status}'{(string.IsNullOrWhiteSpace(dto.Note) ? "" : $": {dto.Note!.Trim()}")}.");

        await _db.SaveChangesAsync(ct);
        return Ok(ApiResponse<PlotDocumentShareDto>.SuccessResult(ToDto(share), "Verification status updated."));
    }

    /// <summary>Delete a share sent by mistake (admins only). The link stops working immediately.</summary>
    [HttpDelete("{id:int}")]
    [Authorize(Roles = "company_admin,super_admin,admin")]
    public async Task<IActionResult> DeleteShare(int id, CancellationToken ct)
    {
        var share = await _db.PlotDocumentShares.Include(s => s.Plot).FirstOrDefaultAsync(s => s.Id == id && s.CompanyId == JaminCompanyId, ct);
        if (share == null) return NotFound(ApiResponse<object>.FailureResult("Share not found."));
        AddAudit("DOCUMENTS_SHARE_DELETED", share, share.Plot?.PlotNumber ?? $"Plot #{share.PlotId}",
            $"Document share for {share.Plot?.PlotNumber} ({share.RecipientName}) was deleted.");
        _db.PlotDocumentShares.Remove(share);
        await _db.SaveChangesAsync(ct);
        return Ok(ApiResponse<object>.SuccessResult(new { }, "Share deleted."));
    }

    // ── helpers ──────────────────────────────────────────────────────────────

    private void AddAudit(string action, PlotDocumentShare share, string plotNumber, string details)
    {
        _db.AuditLogs.Add(new AuditLog
        {
            CompanyId = JaminCompanyId,
            Timestamp = DateTime.UtcNow,
            ActorName = _currentUser.Name ?? "Sales Team",
            ActorEmail = _currentUser.Email ?? string.Empty,
            Action = action,
            EntityType = "Plot",
            EntityId = share.PlotId.ToString(),
            LeadId = share.LeadId,
            Module = "Plots",
            Details = details,
            Status = "success"
        });
    }

    private async Task<List<PackDocumentDto>> LoadPackDocumentsAsync(JaminPlot plot, CancellationToken ct)
        => await LoadPackDocumentsAsync(_db, plot, ct);

    internal static async Task<List<PackDocumentDto>> LoadPackDocumentsAsync(ApplicationDbContext db, JaminPlot plot, CancellationToken ct)
    {
        var projectKey = plot.ProjectId.ToString();
        var plotKey = plot.Id.ToString();
        var docs = await db.Documents.AsNoTracking()
            .Where(d => (d.EntityType == ProjectDocEntityType && d.EntityId == projectKey) ||
                        (d.EntityType == PlotDocEntityType && d.EntityId == plotKey))
            .OrderBy(d => d.EntityType).ThenBy(d => d.Category).ThenByDescending(d => d.UploadedAt)
            .ToListAsync(ct);

        return docs.Select(d => new PackDocumentDto
        {
            Id = d.Id,
            Name = d.Name,
            Category = d.Category,
            Size = d.Size,
            Scope = d.EntityType == PlotDocEntityType ? "plot" : "project",
            FileUrl = ToRelativeUrl(d.FileUrl),
            UploadedAt = d.UploadedAt.ToString("dd MMM yyyy"),
        }).ToList();
    }

    /// <summary>Uploaded files are stored with an absolute URL of whichever host received the upload; serve them relative.</summary>
    internal static string? ToRelativeUrl(string? url)
    {
        if (string.IsNullOrWhiteSpace(url)) return url;
        if (Uri.TryCreate(url, UriKind.Absolute, out var uri) && uri.AbsolutePath.StartsWith("/uploads/", StringComparison.OrdinalIgnoreCase))
            return uri.AbsolutePath;
        return url;
    }

    internal static List<int> ParseIds(string json)
    {
        try { return JsonSerializer.Deserialize<List<int>>(json) ?? new(); }
        catch { return new(); }
    }

    private static PlotDocumentShareDto ToDto(PlotDocumentShare s)
    {
        var ids = ParseIds(s.DocumentIdsJson);
        return new PlotDocumentShareDto
        {
            Id = s.Id,
            PlotId = s.PlotId,
            PlotNumber = s.Plot?.PlotNumber ?? $"Plot #{s.PlotId}",
            ProjectId = s.ProjectId,
            LeadId = s.LeadId,
            CustomerId = s.CustomerId,
            RecipientName = s.RecipientName,
            RecipientPhone = s.RecipientPhone,
            RecipientEmail = s.RecipientEmail,
            Channel = s.Channel,
            Token = s.Token,
            SharePath = $"/docs/{s.Token}",
            DocumentIds = ids,
            DocumentCount = ids.Count,
            IncludeCostSheet = s.IncludeCostSheet,
            Message = s.Message,
            SharedByName = s.SharedByName,
            SharedAt = s.SharedAt,
            ExpiresAt = s.ExpiresAt,
            IsExpired = s.ExpiresAt <= DateTime.UtcNow,
            FirstViewedAt = s.FirstViewedAt,
            LastViewedAt = s.LastViewedAt,
            ViewCount = s.ViewCount,
            Status = s.Status,
            StatusNote = s.StatusNote,
            StatusUpdatedAt = s.StatusUpdatedAt,
            StatusUpdatedByName = s.StatusUpdatedByName,
        };
    }
}
