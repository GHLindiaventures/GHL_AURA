using backend.Data;
using backend.DTOs.Common;
using backend.DTOs.Irm;
using backend.Extensions;
using backend.Models.Entities;
using backend.Models.Enums;
using backend.Services.Implementations;
using backend.Services.Interfaces;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;
using System.Security.Claims;

namespace backend.Controllers.Irm;

[ApiController]
[Route("api/irm/kyc")]
// Staff KYC endpoints hold unmasked PAN / Aadhaar / bank details: IRMs and company/platform admins only.
// The customer-facing endpoints (public link, OTP, submit) are [AllowAnonymous] and unaffected.
[Authorize(Roles = "irm,company_admin,super_admin,admin,ghl_admin")]
public class IrmKycController : ControllerBase
{
    private readonly IKycService _kycService;
    private readonly IOtpService _otpService;
    private readonly ApplicationDbContext _db;
    private readonly ILogger<IrmKycController> _logger;

    public IrmKycController(IKycService kycService, IOtpService otpService, ApplicationDbContext db, ILogger<IrmKycController> logger)
    {
        _kycService = kycService;
        _otpService = otpService;
        _db = db;
        _logger = logger;
    }

    /// <summary>
    /// Compares the selfie / passport photo with the photo on the PAN and Aadhaar documents using a local Ollama vision model.
    /// The result is a suggestion for the verifier; it never changes the KYC status.
    /// </summary>
    [HttpPost("{id:int}/face-match")]
    public async Task<IActionResult> FaceMatch(int id, [FromServices] IFaceMatchService faceMatch, CancellationToken ct)
    {
        var role = (User.FindFirstValue(ClaimTypes.Role) ?? User.FindFirstValue("role") ?? "").ToLowerInvariant();
        var isPlatformAdmin = role == "admin" || role == "ghl_admin" || role == "super_admin" || role == "company_admin";
        var companyId = User.GetCompanyId(0);
        if (companyId <= 0 && isPlatformAdmin) companyId = 1;
        if (companyId <= 0)
            return Unauthorized();

        var kyc = await _kycService.GetByIdAsync(id, companyId, ct);
        if (!kyc.Success || kyc.Data == null)
            return NotFound(kyc);

        if (!isPlatformAdmin && kyc.Data.IrmId != User.GetUserId())
            return StatusCode(StatusCodes.Status403Forbidden, ApiResponse<FaceMatchResultDto>.FailureResult("Access denied: You can only check KYC records assigned to you."));

        var result = await faceMatch.CompareAsync(kyc.Data.PhotoUrl, kyc.Data.PanDocumentUrl, kyc.Data.AadhaarDocumentUrl, ct);
        return Ok(ApiResponse<FaceMatchResultDto>.SuccessResult(result));
    }

    /// <summary>
    /// Reads an uploaded PAN / Aadhaar / bank document (image) with the local OCR engine, says what kind of document it is
    /// and returns the details found, so the KYC form can be filled in automatically.
    /// </summary>
    [HttpPost("extract-document")]
    [RequestSizeLimit(12 * 1024 * 1024)]
    public async Task<IActionResult> ExtractDocument([FromForm] ExtractDocumentRequest req, [FromServices] IDocumentExtractionService extractor, CancellationToken ct)
    {
        var file = req.File;
        var docType = req.DocType;
        if (file == null || file.Length == 0)
            return BadRequest(ApiResponse<DocumentExtractionResultDto>.FailureResult("No file was uploaded."));
        var type = (docType ?? "").Trim().ToLowerInvariant();
        if (type is not ("pan" or "aadhaar" or "bank"))
            return BadRequest(ApiResponse<DocumentExtractionResultDto>.FailureResult("docType must be pan, aadhaar or bank."));
        var ext = Path.GetExtension(file.FileName).ToLowerInvariant();
        if (ext is not (".jpg" or ".jpeg" or ".png" or ".bmp" or ".webp"))
            return Ok(ApiResponse<DocumentExtractionResultDto>.SuccessResult(new DocumentExtractionResultDto
            {
                Available = false,
                Message = "Automatic reading works for photos (JPG / PNG). Please type the details in for PDFs.",
            }));

        using var ms = new MemoryStream();
        await file.CopyToAsync(ms, ct);
        var bytes = ms.ToArray();
        var result = await Task.Run(() => extractor.Extract(bytes, type), ct);
        return Ok(ApiResponse<DocumentExtractionResultDto>.SuccessResult(result));
    }

    private async Task<bool> HasKycVerifyPermissionAsync(int userId, int companyId, CancellationToken ct)
    {
        if (User.Claims.Any(c => c.Type == "permission" && c.Value == "kyc.verify"))
            return true;

        var dbUser = await _db.Users.Include(u => u.Role).FirstOrDefaultAsync(u => u.Id == userId && u.CompanyId == companyId, ct);
        return dbUser?.Role?.Permissions != null && dbUser.Role.Permissions.Contains("kyc.verify");
    }

    [HttpGet("{id:int}")]
    [Authorize]
    public async Task<IActionResult> GetById(int id, CancellationToken ct)
    {
        var role = (User.FindFirstValue(ClaimTypes.Role) ?? User.FindFirstValue("role") ?? "").ToLowerInvariant();
        var isPlatformAdmin = role == "admin" || role == "ghl_admin" || role == "super_admin" || role == "company_admin";
        var companyId = User.GetCompanyId(0);
        if (companyId <= 0 && isPlatformAdmin) companyId = 1;
        if (companyId <= 0)
            return Unauthorized();

        var result = await _kycService.GetByIdAsync(id, companyId, ct);
        if (!result.Success)
        {
            result = await _kycService.GetByInvestorIdAsync(id, companyId, ct);
        }

        if (!result.Success)
            return NotFound(result);

        if (!isPlatformAdmin)
        {
            var userId = User.GetUserId();
            // Non-admins only see KYC records explicitly assigned to them (unassigned records are admin-only).
            if (result.Data == null || result.Data.IrmId != userId)
            {
                return StatusCode(StatusCodes.Status403Forbidden, ApiResponse<KycDto>.ErrorResponse("Access denied: You can only view KYC records assigned to you."));
            }
        }

        return Ok(result);
    }

    [HttpGet("by-investor/{investorId:int}")]
    [Authorize]
    public async Task<IActionResult> GetByInvestorId(int investorId, CancellationToken ct)
    {
        var role = (User.FindFirstValue(ClaimTypes.Role) ?? User.FindFirstValue("role") ?? "").ToLowerInvariant();
        var isPlatformAdmin = role == "admin" || role == "ghl_admin" || role == "super_admin" || role == "company_admin";
        var companyId = User.GetCompanyId(0);
        if (companyId <= 0 && isPlatformAdmin) companyId = 1;
        if (companyId <= 0)
            return Unauthorized();

        var result = await _kycService.GetByInvestorIdAsync(investorId, companyId, ct);
        if (!result.Success)
            return NotFound(result);

        if (!isPlatformAdmin)
        {
            var userId = User.GetUserId();
            // Non-admins only see KYC records explicitly assigned to them (unassigned records are admin-only).
            if (result.Data == null || result.Data.IrmId != userId)
            {
                return StatusCode(StatusCodes.Status403Forbidden, ApiResponse<KycDto>.ErrorResponse("Access denied: You can only view KYC records assigned to you."));
            }
        }

        return Ok(result);
    }

    [HttpGet("by-email")]
    [Authorize]
    public async Task<IActionResult> GetByEmail([FromQuery] string email, CancellationToken ct)
    {
        var role = (User.FindFirstValue(ClaimTypes.Role) ?? User.FindFirstValue("role") ?? "").ToLowerInvariant();
        var isPlatformAdmin = role == "admin" || role == "ghl_admin" || role == "super_admin" || role == "company_admin";
        var companyId = User.GetCompanyId(0);
        if (companyId <= 0 && isPlatformAdmin) companyId = 1;
        if (companyId <= 0)
            return Unauthorized();

        var result = await _kycService.GetByEmailAsync(email, companyId, ct);
        if (!result.Success)
            return NotFound(result);

        if (!isPlatformAdmin)
        {
            var userId = User.GetUserId();
            // Non-admins only see KYC records explicitly assigned to them (unassigned records are admin-only).
            if (result.Data == null || result.Data.IrmId != userId)
            {
                return StatusCode(StatusCodes.Status403Forbidden, ApiResponse<KycDto>.ErrorResponse("Access denied: You can only view KYC records assigned to you."));
            }
        }

        return Ok(result);
    }

    [HttpGet("by-phone")]
    [Authorize]
    public async Task<IActionResult> GetByPhone([FromQuery] string phone, CancellationToken ct)
    {
        var role = (User.FindFirstValue(ClaimTypes.Role) ?? User.FindFirstValue("role") ?? "").ToLowerInvariant();
        var isPlatformAdmin = role == "admin" || role == "ghl_admin" || role == "super_admin" || role == "company_admin";
        var companyId = User.GetCompanyId(0);
        if (companyId <= 0 && isPlatformAdmin) companyId = 1;
        if (companyId <= 0)
            return Unauthorized();

        var result = await _kycService.GetByPhoneAsync(phone, companyId, ct);
        if (!result.Success)
            return NotFound(result);

        if (!isPlatformAdmin)
        {
            var userId = User.GetUserId();
            // Non-admins only see KYC records explicitly assigned to them (unassigned records are admin-only).
            if (result.Data == null || result.Data.IrmId != userId)
            {
                return StatusCode(StatusCodes.Status403Forbidden, ApiResponse<KycDto>.ErrorResponse("Access denied: You can only view KYC records assigned to you."));
            }
        }

        return Ok(result);
    }

    [HttpGet("all")]
    [Authorize]
    public async Task<IActionResult> GetAllKycs([FromQuery] string? status, [FromQuery] int? companyId, CancellationToken ct)
    {
        var role = (User.FindFirstValue(ClaimTypes.Role) ?? User.FindFirstValue("role") ?? "").ToLowerInvariant();
        var isSuperAdmin = role == "super_admin";
        var isPlatformAdmin = role == "admin" || role == "ghl_admin" || role == "super_admin" || role == "company_admin";
        var userCompanyId = User.GetCompanyId(1);
        var effectiveCompanyId = (isSuperAdmin && companyId.HasValue && companyId.Value > 0)
            ? companyId.Value
            : userCompanyId;
        if (effectiveCompanyId <= 0)
            return Unauthorized();

        int? effectiveIrmId = null;
        if (!isPlatformAdmin)
        {
            var userId = User.GetUserId();
            if (userId <= 0)
                return Unauthorized();
            effectiveIrmId = userId;
        }

        var result = await _kycService.GetAllAsync(effectiveCompanyId, status, effectiveIrmId, ct);
        return Ok(result);
    }

    [HttpPost("send-link")]
    [Authorize]
    public async Task<IActionResult> SendKycLink([FromBody] SendKycLinkDto dto, CancellationToken ct)
    {
        if (User.IsGhlAdmin())
        {
            return StatusCode(StatusCodes.Status403Forbidden, ApiResponse<SendKycLinkResponseDto>.ErrorResponse("Access denied: GHL Admin has read-only access to IRM KYC records."));
        }

        var companyId = User.GetCompanyId(0);
        if (companyId <= 0)
            return Unauthorized();

        var irmId = User.GetUserId();
        if (irmId <= 0)
            return Unauthorized();

        var result = await _kycService.SendKycLinkAsync(companyId, irmId, dto, ct);
        if (!result.Success)
            return BadRequest(result);

        return Ok(result);
    }

    [HttpGet("public/{token}")]
    [AllowAnonymous]
    [EnableRateLimiting("public")]
    public async Task<IActionResult> GetByToken(string token, CancellationToken ct)
    {
        var result = await _kycService.GetByTokenAsync(token, ct);
        if (!result.Success)
            return NotFound(result);

        return Ok(result);
    }

    [HttpPost("submit")]
    [AllowAnonymous]
    [EnableRateLimiting("public")]
    public async Task<IActionResult> SubmitKyc([FromBody] SubmitKycDto dto, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(dto.Token))
            return BadRequest(ApiResponse<KycDto>.ErrorResponse("Token is required"));

        var rawToken = dto.Token.Trim().Split('?').First().Split('/').Last();
        var hash = KycService.HashToken(rawToken);

        var kyc = await _db.InvestorKycs.FirstOrDefaultAsync(k =>
            (k.KycLinkToken == rawToken || (k.KycTokenHash != null && k.KycTokenHash == hash)), ct);

        if (kyc == null || kyc.IsRevoked || (kyc.KycLinkExpiresAt.HasValue && kyc.KycLinkExpiresAt.Value <= DateTime.UtcNow))
            return BadRequest(ApiResponse<KycDto>.ErrorResponse("Invalid or expired KYC token"));

        if (kyc.Status == KycStatus.Approved || (kyc.SubmittedAt != null && kyc.Status == KycStatus.PendingReview))
            return BadRequest(ApiResponse<KycDto>.ErrorResponse("This KYC link has already been used"));

        // Server-side OTP verification check before accepting submission
        var isOtpVerified = await _otpService.HasVerifiedOtpAsync(rawToken, kyc.Email, ct);
        if (!isOtpVerified)
        {
            return BadRequest(ApiResponse<KycDto>.ErrorResponse("Email OTP verification is required before submitting KYC. Please verify your OTP code."));
        }

        // Derive companyId from the KYC record found by the token, not a hardcoded 1
        var companyId = kyc.CompanyId;

        // Ensure submit only touches the record that matches the token
        dto.InvestorId = kyc.InvestorId;
        dto.Email = kyc.Email;
        dto.Token = kyc.KycLinkToken ?? rawToken;

        var result = await _kycService.SubmitKycAsync(companyId, dto, ct);
        if (!result.Success)
            return BadRequest(result);

        // Only invalidate OTP on final successful submission so draft sessions can continue
        if (dto.IsFinalSubmit)
        {
            await _otpService.InvalidateOtpAsync(rawToken, kyc.Email, ct);
        }

        return Ok(result);
    }

    [HttpPost("assisted-draft")]
    [Authorize]
    public async Task<IActionResult> SaveAssistedDraft([FromBody] SubmitKycDto dto, CancellationToken ct)
    {
        try
        {
            if (User.IsGhlAdmin())
            {
                return StatusCode(StatusCodes.Status403Forbidden, ApiResponse<KycDto>.ErrorResponse("Access denied: GHL Admin has read-only access to IRM KYC records."));
            }

            var role = (User.FindFirstValue(ClaimTypes.Role) ?? User.FindFirstValue("role") ?? "").ToLowerInvariant();
            var isPlatformAdmin = role == "admin" || role == "ghl_admin" || role == "super_admin" || role == "company_admin";
            var companyId = User.GetCompanyId(0);
            if (companyId <= 0 && isPlatformAdmin) companyId = 1;
            if (companyId <= 0)
                return Unauthorized();

            var userId = User.GetUserId();
            if (userId <= 0)
                return Unauthorized();

            dto.IsFinalSubmit = false;
            var result = await _kycService.SaveAssistedKycAsync(companyId, userId, dto, ct);
            if (!result.Success)
                return BadRequest(result);

            if (result.Data != null)
            {
                var kycId = result.Data.Id;
                try
                {
                    GhlDeal? deal = null;
                    if (dto.DealId.HasValue && dto.DealId.Value > 0)
                    {
                        deal = await _db.GhlDeals.FirstOrDefaultAsync(d => d.Id == dto.DealId.Value && d.CompanyId == companyId, ct);
                    }
                    if (deal == null && kycId > 0)
                    {
                        deal = await _db.GhlDeals.FirstOrDefaultAsync(d => d.KycId == kycId && d.CompanyId == companyId, ct);
                    }
                    if (deal == null && dto.InvestorId > 0)
                    {
                        deal = await _db.GhlDeals.FirstOrDefaultAsync(d => d.CustomerId == dto.InvestorId && d.CompanyId == companyId, ct);
                    }
                    if (deal != null && deal.KycId == null)
                    {
                        deal.KycId = kycId;
                        deal.UpdatedAt = DateTime.UtcNow;
                        await _db.SaveChangesAsync(ct);
                    }
                }
                catch (Exception ex)
                {
                    _logger.LogWarning(ex, "[SaveAssistedDraft] Deal link warning");
                }
            }

            return Ok(result);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "[SaveAssistedDraft] Error saving assisted KYC draft");
            return StatusCode(StatusCodes.Status500InternalServerError, ApiResponse<KycDto>.ErrorResponse("An error occurred while saving the assisted KYC draft."));
        }
    }

    [HttpPost("assisted-submit")]
    [Authorize]
    public async Task<IActionResult> SubmitAssistedKyc([FromBody] SubmitKycDto dto, CancellationToken ct)
    {
        try
        {
            if (User.IsGhlAdmin())
            {
                return StatusCode(StatusCodes.Status403Forbidden, ApiResponse<KycDto>.ErrorResponse("Access denied: GHL Admin has read-only access to IRM KYC records."));
            }

            var role = (User.FindFirstValue(ClaimTypes.Role) ?? User.FindFirstValue("role") ?? "").ToLowerInvariant();
            var isPlatformAdmin = role == "admin" || role == "ghl_admin" || role == "super_admin" || role == "company_admin";
            var companyId = User.GetCompanyId(0);
            if (companyId <= 0 && isPlatformAdmin) companyId = 1;
            if (companyId <= 0)
                return Unauthorized();

            var userId = User.GetUserId();
            if (userId <= 0)
                return Unauthorized();

            if (!dto.CustomerConsentObtained)
            {
                return BadRequest(ApiResponse<KycDto>.ErrorResponse(
                    "Customer consent is required before submitting assisted KYC. Please obtain and confirm customer consent."));
            }

            dto.IsFinalSubmit = true;
            var result = await _kycService.SaveAssistedKycAsync(companyId, userId, dto, ct);
            if (!result.Success)
                return BadRequest(result);

            // Also update linked deal if present
            if (result.Data != null)
            {
                var kycId = result.Data.Id;
                try
                {
                    GhlDeal? deal = null;
                    if (dto.DealId.HasValue && dto.DealId.Value > 0)
                    {
                        deal = await _db.GhlDeals.FirstOrDefaultAsync(d => d.Id == dto.DealId.Value && d.CompanyId == companyId, ct);
                    }
                    if (deal == null && kycId > 0)
                    {
                        deal = await _db.GhlDeals.FirstOrDefaultAsync(d => d.KycId == kycId && d.CompanyId == companyId, ct);
                    }
                    if (deal == null && dto.InvestorId > 0)
                    {
                        deal = await _db.GhlDeals.FirstOrDefaultAsync(d => d.CustomerId == dto.InvestorId && d.CompanyId == companyId, ct);
                    }
                    if (deal != null)
                    {
                        deal.KycId = kycId;
                        if (deal.KycStatus != "Verified" && deal.KycStatus != "Approved" && result.Data?.Status != "Approved")
                        {
                            deal.KycStatus = "Assisted KYC – Submitted for Verification";
                        }
                        deal.UpdatedAt = DateTime.UtcNow;
                        await _db.SaveChangesAsync(ct);
                    }
                }
                catch (Exception ex)
                {
                    _logger.LogWarning(ex, "[SubmitAssistedKyc] Deal link warning");
                }
            }

            return Ok(result);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "[SubmitAssistedKyc] Error submitting assisted KYC");
            return StatusCode(StatusCodes.Status500InternalServerError, ApiResponse<KycDto>.ErrorResponse("An error occurred while submitting assisted KYC."));
        }
    }


    [HttpPost("{id:int}/revoke-link")]
    [Authorize]
    public async Task<IActionResult> RevokeLink(int id, CancellationToken ct)
    {
        if (User.IsGhlAdmin())
        {
            return StatusCode(StatusCodes.Status403Forbidden, ApiResponse<bool>.ErrorResponse("Access denied: GHL Admin has read-only access to IRM KYC records."));
        }

        var role = (User.FindFirstValue(ClaimTypes.Role) ?? User.FindFirstValue("role") ?? "").ToLowerInvariant();
        var isPlatformAdmin = role == "admin" || role == "ghl_admin" || role == "super_admin" || role == "company_admin";
        var companyId = User.GetCompanyId(0);
        if (companyId <= 0 && isPlatformAdmin) companyId = 1;
        if (companyId <= 0)
            return Unauthorized();

        var userId = User.GetUserId();
        var result = await _kycService.RevokeKycLinkAsync(id, companyId, isPlatformAdmin ? null : userId, ct);
        if (!result.Success)
            return BadRequest(result);

        return Ok(result);
    }

    public class ReverifyKycRequest
    {
        /// <summary>true: reuse the earlier details and documents and send them for verification again; false: start a fresh KYC.</summary>
        public bool UseExisting { get; set; }

        /// <summary>The deal (reinvestment round) that is waiting for this decision.</summary>
        public int? DealId { get; set; }
    }

    /// <summary>Reinvestment: decide whether the earlier approved KYC data / documents are reused. Never verifies by itself.</summary>
    [HttpPost("{id:int}/reverify")]
    [Authorize]
    public async Task<IActionResult> Reverify(int id, [FromBody] ReverifyKycRequest request, CancellationToken ct)
    {
        if (User.IsGhlAdmin())
        {
            return StatusCode(StatusCodes.Status403Forbidden, ApiResponse<bool>.ErrorResponse("Access denied: GHL Admin has read-only access to IRM KYC records."));
        }

        var role = (User.FindFirstValue(ClaimTypes.Role) ?? User.FindFirstValue("role") ?? "").ToLowerInvariant();
        var isPlatformAdmin = role == "admin" || role == "ghl_admin" || role == "super_admin" || role == "company_admin";
        var companyId = User.GetCompanyId(0);
        if (companyId <= 0 && isPlatformAdmin) companyId = 1;
        if (companyId <= 0)
            return Unauthorized();

        var userId = User.GetUserId();
        var result = await _kycService.RequestReverificationAsync(id, companyId, isPlatformAdmin ? null : userId, request?.UseExisting ?? false, request?.DealId, ct);
        if (!result.Success)
            return BadRequest(result);

        return Ok(result);
    }

    [HttpPost("otp/send")]
    [AllowAnonymous]
    [EnableRateLimiting("otp")]
    public async Task<IActionResult> SendOtp([FromBody] SendKycOtpRequestDto dto, CancellationToken ct)
    {
        var result = await _otpService.SendKycOtpAsync(dto, ct);
        if (!result.Success)
            return BadRequest(result);

        return Ok(result);
    }

    [HttpPost("otp/verify")]
    [AllowAnonymous]
    [EnableRateLimiting("otp")]
    public async Task<IActionResult> VerifyOtp([FromBody] VerifyKycOtpRequestDto dto, CancellationToken ct)
    {
        var result = await _otpService.VerifyKycOtpAsync(dto, ct);
        if (!result.Success)
            return BadRequest(result);

        return Ok(result);
    }

    [HttpPatch("{id:int}/status")]
    [Authorize]
    public async Task<IActionResult> UpdateKycStatus(int id, [FromBody] UpdateKycStatusDto dto, CancellationToken ct)
    {
        if (User.IsGhlAdmin())
        {
            return StatusCode(StatusCodes.Status403Forbidden, ApiResponse<bool>.ErrorResponse("Access denied: GHL Admin has read-only access to IRM KYC records."));
        }

        var role = (User.FindFirstValue(ClaimTypes.Role) ?? User.FindFirstValue("role") ?? "").ToLowerInvariant();
        var isPlatformAdmin = role == "admin" || role == "ghl_admin" || role == "super_admin" || role == "company_admin";
        var companyId = User.GetCompanyId(0);
        if (companyId <= 0 && isPlatformAdmin) companyId = 1;
        if (companyId <= 0)
            return Unauthorized();

        var userId = User.GetUserId();
        if (userId <= 0)
            return Unauthorized();

        // Server-side permission check: user must have kyc.verify
        if (!await HasKycVerifyPermissionAsync(userId, companyId, ct))
        {
            return StatusCode(StatusCodes.Status403Forbidden, ApiResponse<bool>.ErrorResponse("Forbidden: User lacks kyc.verify permission."));
        }

        // Enforce record lookup and ownership
        var kyc = await _db.InvestorKycs.FirstOrDefaultAsync(k => k.Id == id && k.CompanyId == companyId, ct);
        if (kyc == null)
            return NotFound(ApiResponse<bool>.ErrorResponse("KYC record not found."));

        if (!isPlatformAdmin && kyc.IrmId.HasValue && kyc.IrmId.Value != userId)
        {
            return StatusCode(StatusCodes.Status403Forbidden, ApiResponse<bool>.ErrorResponse("Access denied: You can only update KYC records assigned to you."));
        }

        var targetStatus = dto.Status?.Trim();
        if (string.Equals(targetStatus, "Needs Correction", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(targetStatus, "ReuploadRequested", StringComparison.OrdinalIgnoreCase))
        {
            targetStatus = "Wrong";
        }

        if (string.IsNullOrWhiteSpace(targetStatus) || 
            (targetStatus != "Pending" && targetStatus != "Wrong" && targetStatus != "Verified"))
        {
            return BadRequest(ApiResponse<bool>.ErrorResponse("Invalid status. Allowed values: Pending, Wrong, Verified."));
        }

        if (targetStatus == "Verified")
        {
            bool hasRealSubmission = kyc.SubmittedAt != null 
                || kyc.Status == KycStatus.PendingReview 
                || (kyc.IsAssisted && kyc.CustomerConsentObtained);

            if (!hasRealSubmission)
            {
                return StatusCode(StatusCodes.Status409Conflict, ApiResponse<bool>.ErrorResponse("Cannot confirm KYC: No genuine customer submission exists for this record."));
            }

            bool hasNominees = !string.IsNullOrWhiteSpace(kyc.NomineesJson) && kyc.NomineesJson.Trim() != "[]";
            if (dto.Checklist == null || !dto.Checklist.IsValid(hasNominees))
            {
                return BadRequest(ApiResponse<bool>.ErrorResponse("Required checklist items (Identity, Bank, Documents, Demat" + (hasNominees ? ", Nominee" : "") + ") must be manually verified and confirmed."));
            }
        }
        else if (targetStatus == "Wrong")
        {
            if (string.IsNullOrWhiteSpace(dto.Comment))
            {
                return BadRequest(ApiResponse<bool>.ErrorResponse("Comment is mandatory when marking KYC as Wrong."));
            }
        }

        // Set VerifiedBy & VerifiedAt from authenticated user
        var currentDbUser = await _db.Users.FirstOrDefaultAsync(u => u.Id == userId, ct);
        var actorEmail = User.FindFirst(ClaimTypes.Email)?.Value
            ?? User.FindFirst("email")?.Value
            ?? currentDbUser?.Email
            ?? "irm@ghl.com";
        var actorName = User.FindFirst(ClaimTypes.Name)?.Value
            ?? User.FindFirst("name")?.Value
            ?? currentDbUser?.Name
            ?? actorEmail;

        var oldStatus = kyc.Status.ToString();

        if (targetStatus == "Verified")
        {
            kyc.VerifiedBy = actorEmail;
            kyc.VerifiedAt = DateTime.UtcNow;
            kyc.Status = KycStatus.Approved;
            kyc.Remarks = dto.Comment;
            kyc.ReviewRemarks = dto.Comment;
            kyc.FlaggedSectionsJson = null;
        }
        else if (targetStatus == "Wrong")
        {
            kyc.VerifiedBy = null;
            kyc.VerifiedAt = null;
            kyc.Status = KycStatus.ReuploadRequested;
            kyc.Remarks = dto.Comment;
            kyc.ReviewRemarks = dto.Comment;
            kyc.FlaggedSectionsJson = dto.FlaggedSections != null ? string.Join(",", dto.FlaggedSections) : null;
        }
        else // Pending
        {
            kyc.VerifiedBy = null;
            kyc.VerifiedAt = null;
            kyc.Status = KycStatus.PendingReview;
            kyc.Remarks = null;
            kyc.ReviewRemarks = null;
            kyc.FlaggedSectionsJson = null;
        }

        kyc.UpdatedAt = DateTime.UtcNow;

        // Write AuditLog
        var audit = new AuditLog
        {
            CompanyId = companyId,
            Timestamp = DateTime.UtcNow,
            ActorName = actorName,
            ActorEmail = actorEmail,
            Action = "UPDATE",
            EntityType = "InvestorKyc",
            EntityId = kyc.Id.ToString(),
            Details = $"KYC status updated to {targetStatus}. Old status: {oldStatus}. Comment: {dto.Comment}. Flagged: {(dto.FlaggedSections != null ? string.Join(", ", dto.FlaggedSections) : "none")}",
            Module = "KYC",
            Status = "success"
        };
        _db.AuditLogs.Add(audit);

        // Update linked GhlDeal if one exists
        var deal = await _db.GhlDeals.Include(d => d.Customer).FirstOrDefaultAsync(d => 
            (d.KycId == kyc.Id || 
             (kyc.InvestorId > 0 && d.CustomerId == kyc.InvestorId) || 
             (d.Customer != null && !string.IsNullOrEmpty(kyc.Email) && d.Customer.Email == kyc.Email)) && 
            d.CompanyId == companyId, ct);
        if (deal != null)
        {
            deal.KycId = kyc.Id;
            deal.KycStatus = targetStatus;
            deal.VerifiedBy = kyc.VerifiedBy;
            deal.VerifiedAt = kyc.VerifiedAt;
            deal.Remarks = kyc.Remarks;
            deal.FlaggedSections = kyc.FlaggedSectionsJson;
            deal.UpdatedAt = DateTime.UtcNow;
        }

        await _db.SaveChangesAsync(ct);

        return Ok(ApiResponse<object>.SuccessResponse(new
        {
            id = kyc.Id,
            status = targetStatus,
            customerKycStatus = kyc.Status == KycStatus.Approved ? "Verified" : kyc.Status == KycStatus.ReuploadRequested ? "Needs Correction" : "Submitted",
            verifiedBy = kyc.VerifiedBy,
            verifiedAt = kyc.VerifiedAt,
            remarks = kyc.Remarks,
            flaggedSections = dto.FlaggedSections,
            dealId = deal?.Id
        }, $"KYC status updated to {targetStatus}"));
    }

    /// <summary>
    /// PATCH api/irm/kyc/{id}/verification
    /// Saves a per-section draft (aadhaar / pan / bank mark + reason).
    /// Does NOT change the KycStatus — that is done via PATCH {id}/status.
    /// Requires kyc.verify permission.
    /// </summary>
    [HttpPatch("{id:int}/verification")]
    [Authorize]
    public async Task<IActionResult> SaveVerificationDraft(
        int id, [FromBody] SaveVerificationDraftDto dto, CancellationToken ct)
    {
        if (User.IsGhlAdmin())
        {
            return StatusCode(StatusCodes.Status403Forbidden, ApiResponse<bool>.ErrorResponse("Access denied: GHL Admin has read-only access to IRM KYC records."));
        }

        var companyId = User.GetCompanyId(0);
        if (companyId <= 0)
            return Unauthorized();

        var userId    = User.GetUserId();
        if (userId <= 0)
            return Unauthorized();

        var role = (User.FindFirstValue(ClaimTypes.Role) ?? User.FindFirstValue("role") ?? "").ToLowerInvariant();
        var isPlatformAdmin = role == "admin" || role == "ghl_admin" || role == "super_admin" || role == "company_admin";

        // Permission check — same as status endpoint
        if (!await HasKycVerifyPermissionAsync(userId, companyId, ct))
        {
            return StatusCode(StatusCodes.Status403Forbidden,
                ApiResponse<bool>.ErrorResponse("Forbidden: User lacks kyc.verify permission."));
        }

        var kyc = await _db.InvestorKycs
            .FirstOrDefaultAsync(k => k.Id == id && k.CompanyId == companyId, ct);
        if (kyc == null)
            return NotFound(ApiResponse<bool>.ErrorResponse("KYC record not found."));

        if (!isPlatformAdmin && kyc.IrmId.HasValue && kyc.IrmId.Value != userId)
        {
            return StatusCode(StatusCodes.Status403Forbidden,
                ApiResponse<bool>.ErrorResponse("Access denied: You can only update KYC records assigned to you."));
        }

        // Validate section statuses
        string[] validStatuses = ["unchecked", "verified", "wrong"];
        if (dto.Aadhaar != null && !validStatuses.Contains(dto.Aadhaar.Status))
            return BadRequest(ApiResponse<bool>.ErrorResponse("Invalid aadhaar status."));
        if (dto.Pan != null && !validStatuses.Contains(dto.Pan.Status))
            return BadRequest(ApiResponse<bool>.ErrorResponse("Invalid pan status."));
        if (dto.Bank != null && !validStatuses.Contains(dto.Bank.Status))
            return BadRequest(ApiResponse<bool>.ErrorResponse("Invalid bank status."));

        if (dto.Demat != null && !validStatuses.Contains(dto.Demat.Status))
            return BadRequest(ApiResponse<bool>.ErrorResponse("Invalid demat status."));
        if (dto.Nominee != null && !validStatuses.Contains(dto.Nominee.Status))
            return BadRequest(ApiResponse<bool>.ErrorResponse("Invalid nominee status."));
        if (dto.Liveness != null && !validStatuses.Contains(dto.Liveness.Status))
            return BadRequest(ApiResponse<bool>.ErrorResponse("Invalid liveness status."));

        // Wrong sections require a non-empty reason
        if (dto.Demat?.Status == "wrong" && string.IsNullOrWhiteSpace(dto.Demat.Reason))
            return BadRequest(ApiResponse<bool>.ErrorResponse("Reason is required when marking demat as wrong."));
        if (dto.Nominee?.Status == "wrong" && string.IsNullOrWhiteSpace(dto.Nominee.Reason))
            return BadRequest(ApiResponse<bool>.ErrorResponse("Reason is required when marking nominee as wrong."));
        if (dto.Liveness?.Status == "wrong" && string.IsNullOrWhiteSpace(dto.Liveness.Reason))
            return BadRequest(ApiResponse<bool>.ErrorResponse("Reason is required when marking liveness as wrong."));
        if (dto.Aadhaar?.Status == "wrong" && string.IsNullOrWhiteSpace(dto.Aadhaar.Reason))
            return BadRequest(ApiResponse<bool>.ErrorResponse("Reason is required when marking aadhaar as wrong."));
        if (dto.Pan?.Status == "wrong" && string.IsNullOrWhiteSpace(dto.Pan.Reason))
            return BadRequest(ApiResponse<bool>.ErrorResponse("Reason is required when marking pan as wrong."));
        if (dto.Bank?.Status == "wrong" && string.IsNullOrWhiteSpace(dto.Bank.Reason))
            return BadRequest(ApiResponse<bool>.ErrorResponse("Reason is required when marking bank as wrong."));

        // Persist as JSON blob — does NOT change KycStatus
        var currentDbUser = await _db.Users.FirstOrDefaultAsync(u => u.Id == userId, ct);
        var actorEmail = User.FindFirst(System.Security.Claims.ClaimTypes.Email)?.Value
            ?? User.FindFirst("email")?.Value 
            ?? currentDbUser?.Email 
            ?? "irm@ghl.com";
        var actorName = User.FindFirst(System.Security.Claims.ClaimTypes.Name)?.Value
            ?? User.FindFirst("name")?.Value
            ?? currentDbUser?.Name
            ?? actorEmail;

        kyc.SectionVerificationsJson = System.Text.Json.JsonSerializer.Serialize(new
        {
            aadhaar = dto.Aadhaar != null ? new { dto.Aadhaar.Status, dto.Aadhaar.Reason, reviewedBy = actorEmail, reviewedAt = DateTime.UtcNow } : null,
            pan     = dto.Pan     != null ? new { dto.Pan.Status,     dto.Pan.Reason,     reviewedBy = actorEmail, reviewedAt = DateTime.UtcNow } : null,
            bank    = dto.Bank    != null ? new { dto.Bank.Status,    dto.Bank.Reason,    reviewedBy = actorEmail, reviewedAt = DateTime.UtcNow } : null,
            demat    = dto.Demat    != null ? new { dto.Demat.Status,    dto.Demat.Reason,    reviewedBy = actorEmail, reviewedAt = DateTime.UtcNow } : null,
            nominee  = dto.Nominee  != null ? new { dto.Nominee.Status,  dto.Nominee.Reason,  reviewedBy = actorEmail, reviewedAt = DateTime.UtcNow } : null,
            liveness = dto.Liveness != null ? new { dto.Liveness.Status, dto.Liveness.Reason, reviewedBy = actorEmail, reviewedAt = DateTime.UtcNow } : null,
        }, new System.Text.Json.JsonSerializerOptions { PropertyNamingPolicy = System.Text.Json.JsonNamingPolicy.CamelCase });
        kyc.UpdatedAt = DateTime.UtcNow;

        // Audit entry
        _db.AuditLogs.Add(new AuditLog
        {
            CompanyId  = companyId,
            Timestamp  = DateTime.UtcNow,
            ActorEmail = actorEmail,
            ActorName  = actorName,
            Action     = "UPDATE",
            EntityType = "InvestorKyc",
            EntityId   = kyc.Id.ToString(),
            Details    = $"Section verification draft saved. Aadhaar:{dto.Aadhaar?.Status} Pan:{dto.Pan?.Status} Bank:{dto.Bank?.Status}",
            Module     = "KYC",
            Status     = "success"
        });

        await _db.SaveChangesAsync(ct);

        return Ok(ApiResponse<object>.SuccessResponse(new
        {
            id         = kyc.Id,
            aadhaar    = dto.Aadhaar?.Status,
            pan        = dto.Pan?.Status,
            bank       = dto.Bank?.Status,
            reviewedBy = actorEmail,
            savedAt    = DateTime.UtcNow
        }, "Verification draft saved."));
    }

    /// <summary>
    /// PATCH api/irm/kyc/{id}/details
    /// Directly updates/corrects specific KYC details (e.g. when marked Wrong during verification).
    /// </summary>
    [HttpPatch("{id:int}/details")]
    [Authorize]
    public async Task<IActionResult> UpdateKycDetails(int id, [FromBody] UpdateKycDetailsDto dto, CancellationToken ct)
    {
        if (User.IsGhlAdmin())
        {
            return StatusCode(StatusCodes.Status403Forbidden, ApiResponse<bool>.ErrorResponse("Access denied: GHL Admin has read-only access."));
        }

        var role = (User.FindFirstValue(ClaimTypes.Role) ?? User.FindFirstValue("role") ?? "").ToLowerInvariant();
        var isPlatformAdmin = role == "admin" || role == "ghl_admin" || role == "super_admin" || role == "company_admin";
        var companyId = User.GetCompanyId(0);
        if (companyId <= 0 && isPlatformAdmin) companyId = 1;
        if (companyId <= 0) return Unauthorized();

        var userId = User.GetUserId();
        if (userId <= 0) return Unauthorized();

        if (!await HasKycVerifyPermissionAsync(userId, companyId, ct))
        {
            return StatusCode(StatusCodes.Status403Forbidden, ApiResponse<bool>.ErrorResponse("Forbidden: User lacks kyc.verify permission."));
        }

        var kyc = await _db.InvestorKycs.FirstOrDefaultAsync(k => k.Id == id && k.CompanyId == companyId, ct);
        if (kyc == null)
            return NotFound(ApiResponse<bool>.ErrorResponse("KYC record not found."));

        if (kyc.Status == KycStatus.Approved)
        {
            return BadRequest(ApiResponse<bool>.ErrorResponse("Cannot modify KYC details: This record has already been verified and approved."));
        }

        if (!isPlatformAdmin && kyc.IrmId.HasValue && kyc.IrmId.Value != userId)
        {
            return StatusCode(StatusCodes.Status403Forbidden, ApiResponse<bool>.ErrorResponse("Access denied: You can only update KYC records assigned to you."));
        }

        if (!string.IsNullOrWhiteSpace(dto.PanNumber) && !KycService.IsValidPan(dto.PanNumber))
        {
            return BadRequest(ApiResponse<bool>.ErrorResponse("Invalid PAN number format. Format must be 5 uppercase letters, 4 digits, 1 uppercase letter (e.g. ABCDE1234F)."));
        }

        if (!string.IsNullOrWhiteSpace(dto.AadhaarNumber) && !KycService.IsValidAadhaar(dto.AadhaarNumber))
        {
            return BadRequest(ApiResponse<bool>.ErrorResponse("Invalid Aadhaar number format. Must be 12 numeric digits."));
        }

        if (!string.IsNullOrWhiteSpace(dto.IfscCode) && !KycService.IsValidIfsc(dto.IfscCode))
        {
            return BadRequest(ApiResponse<bool>.ErrorResponse("Invalid IFSC code format (e.g. HDFC0001234)."));
        }

        if (!string.IsNullOrWhiteSpace(dto.Email))
        {
            try
            {
                _ = new System.Net.Mail.MailAddress(dto.Email.Trim());
            }
            catch
            {
                return BadRequest(ApiResponse<bool>.ErrorResponse("Invalid email address format."));
            }
        }

        // Apply provided field updates
        if (dto.InvestorName != null) kyc.InvestorName = dto.InvestorName.Trim();
        if (dto.Phone != null) kyc.Phone = dto.Phone.Trim();
        if (dto.Email != null) kyc.Email = dto.Email.Trim();
        if (dto.FatherName != null) kyc.FatherName = dto.FatherName.Trim();
        if (dto.DateOfBirth != null) kyc.DateOfBirth = dto.DateOfBirth.Trim();
        if (dto.NameAsPerPan != null) kyc.NameAsPerPan = dto.NameAsPerPan.Trim();
        if (dto.Gender != null) kyc.Gender = dto.Gender.Trim();
        if (dto.InvestorType != null) kyc.InvestorType = dto.InvestorType.Trim();
        if (dto.ResidentType != null) kyc.ResidentType = dto.ResidentType.Trim();
        if (dto.Occupation != null) kyc.Occupation = dto.Occupation.Trim();

        if (dto.PanNumber != null) kyc.PanNumber = dto.PanNumber.Trim().ToUpperInvariant();
        if (dto.AadhaarNumber != null) kyc.AadhaarNumber = dto.AadhaarNumber.Trim();
        if (dto.AddressLine1 != null) kyc.AddressLine1 = dto.AddressLine1.Trim();
        if (dto.AddressLine2 != null) kyc.AddressLine2 = dto.AddressLine2.Trim();
        if (dto.City != null) kyc.City = dto.City.Trim();
        if (dto.State != null) kyc.State = dto.State.Trim();
        if (dto.Pincode != null) kyc.Pincode = dto.Pincode.Trim();
        if (dto.Country != null) kyc.Country = dto.Country.Trim();

        if (dto.BankName != null) kyc.BankName = dto.BankName.Trim();
        if (dto.AccountNumber != null) kyc.AccountNumber = dto.AccountNumber.Trim();
        if (dto.IfscCode != null) kyc.IfscCode = dto.IfscCode.Trim().ToUpperInvariant();
        if (dto.AccountType != null) kyc.AccountType = dto.AccountType.Trim();

        if (dto.DematAccountNumber != null) kyc.DematAccountNumber = dto.DematAccountNumber.Trim();
        if (dto.DpId != null) kyc.DpId = dto.DpId.Trim();

        if (dto.NomineesJson != null) kyc.NomineesJson = dto.NomineesJson.Trim();

        kyc.UpdatedAt = DateTime.UtcNow;

        // If linked Investor exists, sync name/phone/email
        if (kyc.InvestorId > 0)
        {
            var inv = await _db.Investors.FirstOrDefaultAsync(i => i.Id == kyc.InvestorId && i.CompanyId == companyId, ct);
            if (inv != null)
            {
                if (dto.InvestorName != null) inv.Name = dto.InvestorName.Trim();
                if (dto.Phone != null) inv.Phone = dto.Phone.Trim();
                if (dto.Email != null) inv.Email = dto.Email.Trim();
            }
        }

        // Audit entry
        var currentDbUser = await _db.Users.FirstOrDefaultAsync(u => u.Id == userId, ct);
        var actorEmail = User.FindFirst(ClaimTypes.Email)?.Value ?? User.FindFirst("email")?.Value ?? currentDbUser?.Email ?? "irm@ghl.com";
        var actorName = User.FindFirst(ClaimTypes.Name)?.Value ?? User.FindFirst("name")?.Value ?? currentDbUser?.Name ?? actorEmail;

        _db.AuditLogs.Add(new AuditLog
        {
            CompanyId = companyId,
            Timestamp = DateTime.UtcNow,
            ActorEmail = actorEmail,
            ActorName = actorName,
            Action = "UPDATE_DETAILS",
            EntityType = "InvestorKyc",
            EntityId = kyc.Id.ToString(),
            Details = $"KYC details corrected for {kyc.InvestorName}. Section: {dto.CorrectedSection ?? "General"}",
            Module = "KYC",
            Status = "success"
        });

        await _db.SaveChangesAsync(ct);

        return Ok(ApiResponse<object>.SuccessResponse(new
        {
            id = kyc.Id,
            investorName = kyc.InvestorName,
            phone = kyc.Phone,
            email = kyc.Email,
            panNumber = kyc.PanNumber,
            nameAsPerPan = kyc.NameAsPerPan,
            fatherName = kyc.FatherName,
            aadhaarNumber = kyc.AadhaarNumber,
            dob = kyc.DateOfBirth,
            addressLine1 = kyc.AddressLine1,
            city = kyc.City,
            state = kyc.State,
            pincode = kyc.Pincode,
            bankName = kyc.BankName,
            accountNumber = kyc.AccountNumber,
            ifscCode = kyc.IfscCode,
            accountType = kyc.AccountType,
            dpId = kyc.DpId,
            dematAccountNumber = kyc.DematAccountNumber,
            nomineesJson = kyc.NomineesJson,
            updatedAt = kyc.UpdatedAt
        }, "KYC details updated successfully."));
    }
}

public class ExtractDocumentRequest
{
    public IFormFile? File { get; set; }
    public string? DocType { get; set; }
}
