using System.Security.Claims;
using backend.Authentication.Interfaces;
using backend.DTOs.Common;
using backend.DTOs.WorkHandover;
using backend.Services.Interfaces;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace backend.Controllers.GhlAdmin;

[ApiController]
[Route("api/ghl/handover")]
[Authorize(Roles = "company_admin,super_admin,admin")]
public class WorkHandoverController : ControllerBase
{
    private readonly IWorkHandoverService _handoverService;
    private readonly ICurrentUserService _currentUser;
    private readonly ILogger<WorkHandoverController> _logger;

    public WorkHandoverController(IWorkHandoverService handoverService, ICurrentUserService currentUser, ILogger<WorkHandoverController> logger)
    {
        _handoverService = handoverService;
        _currentUser = currentUser;
        _logger = logger;
    }

    [HttpGet("candidates")]
    public async Task<IActionResult> GetCandidates([FromQuery] string role, CancellationToken ct)
    {
        var companyId = _currentUser.CompanyId;
        if (companyId == null) return Unauthorized();

        try
        {
            var candidates = await _handoverService.GetCandidatesAsync(companyId.Value, role, ct);
            return Ok(ApiResponse<List<WorkHandoverCandidateDto>>.SuccessResponse(candidates));
        }
        catch (ArgumentException ex)
        {
            return BadRequest(ApiResponse<List<WorkHandoverCandidateDto>>.ErrorResponse(ex.Message));
        }
    }

    [HttpGet("cover-suggestions")]
    public async Task<IActionResult> GetCoverSuggestions(
        [FromQuery] int fromUserId,
        [FromQuery] DateOnly? from,
        [FromQuery] DateOnly? to,
        CancellationToken ct)
    {
        var companyId = _currentUser.CompanyId;
        if (companyId == null) return Unauthorized();

        try
        {
            var suggestions = await _handoverService.GetCoverSuggestionsAsync(companyId.Value, fromUserId, from, to, ct);
            return Ok(ApiResponse<List<backend.DTOs.Admin.CoverSuggestionDto>>.SuccessResponse(suggestions));
        }
        catch (Exception ex) when (ex is ArgumentException or InvalidOperationException)
        {
            return BadRequest(ApiResponse<List<backend.DTOs.Admin.CoverSuggestionDto>>.ErrorResponse(ex.Message));
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Failed to get cover suggestions for user {FromUserId}", fromUserId);
            return StatusCode(StatusCodes.Status500InternalServerError, ApiResponse<List<backend.DTOs.Admin.CoverSuggestionDto>>.ErrorResponse("An error occurred while loading cover suggestions."));
        }
    }

    [HttpPost("preview")]
    public async Task<IActionResult> GetPreview([FromBody] StartWorkHandoverRequestDto request, CancellationToken ct)
    {
        var companyId = _currentUser.CompanyId;
        if (companyId == null) return Unauthorized();

        try
        {
            var preview = await _handoverService.GetPreviewAsync(companyId.Value, request.FromUserId, request.ToUserId, ct);
            return Ok(ApiResponse<WorkHandoverPreviewDto>.SuccessResponse(preview));
        }
        catch (Exception ex) when (ex is ArgumentException or InvalidOperationException)
        {
            return BadRequest(ApiResponse<WorkHandoverPreviewDto>.ErrorResponse(ex.Message));
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Failed to preview handover from {FromUserId} to {ToUserId}", request.FromUserId, request.ToUserId);
            return StatusCode(StatusCodes.Status500InternalServerError, ApiResponse<WorkHandoverPreviewDto>.ErrorResponse("An error occurred while previewing the handover."));
        }
    }

    [HttpPost("start")]
    public async Task<IActionResult> StartHandover([FromBody] StartWorkHandoverRequestDto request, CancellationToken ct)
    {
        var companyId = _currentUser.CompanyId;
        var actorId = _currentUser.UserId;
        if (companyId == null || actorId == null) return Unauthorized();

        var actorName = User.FindFirst(ClaimTypes.Name)?.Value ?? User.FindFirst("name")?.Value ?? "Administrator";
        var actorEmail = _currentUser.Email ?? "admin@ghl.com";

        try
        {
            var handover = await _handoverService.StartHandoverAsync(companyId.Value, actorId.Value, actorName, actorEmail, request, ct);
            return Ok(ApiResponse<WorkHandoverDto>.SuccessResponse(handover, "Work handover started successfully."));
        }
        catch (Exception ex) when (ex is ArgumentException or InvalidOperationException)
        {
            return BadRequest(ApiResponse<WorkHandoverDto>.ErrorResponse(ex.Message));
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Failed to execute work handover operation");
            return StatusCode(StatusCodes.Status500InternalServerError, ApiResponse<WorkHandoverDto>.ErrorResponse("An error occurred while processing the work handover."));
        }
    }

    [HttpGet("active")]
    public async Task<IActionResult> GetActiveHandovers(CancellationToken ct)
    {
        var companyId = _currentUser.CompanyId;
        if (companyId == null) return Unauthorized();

        var list = await _handoverService.GetActiveHandoversAsync(companyId.Value, ct);
        return Ok(ApiResponse<List<WorkHandoverDto>>.SuccessResponse(list));
    }

    [HttpGet("history")]
    public async Task<IActionResult> GetHandoverHistory(CancellationToken ct)
    {
        var companyId = _currentUser.CompanyId;
        if (companyId == null) return Unauthorized();

        var list = await _handoverService.GetHandoverHistoryAsync(companyId.Value, ct);
        return Ok(ApiResponse<List<WorkHandoverDto>>.SuccessResponse(list));
    }

    [HttpGet("{id}")]
    public async Task<IActionResult> GetHandoverById(int id, CancellationToken ct)
    {
        var companyId = _currentUser.CompanyId;
        if (companyId == null) return Unauthorized();

        var handover = await _handoverService.GetHandoverByIdAsync(companyId.Value, id, ct);
        if (handover == null)
            return NotFound(ApiResponse<WorkHandoverDto>.ErrorResponse("Handover record not found."));

        return Ok(ApiResponse<WorkHandoverDto>.SuccessResponse(handover));
    }

    [HttpPost("{id}/end")]
    public async Task<IActionResult> EndHandover(int id, CancellationToken ct)
    {
        var companyId = _currentUser.CompanyId;
        var actorId = _currentUser.UserId;
        if (companyId == null || actorId == null) return Unauthorized();

        var actorName = User.FindFirst(ClaimTypes.Name)?.Value ?? User.FindFirst("name")?.Value ?? "Administrator";
        var actorEmail = _currentUser.Email ?? "admin@ghl.com";

        try
        {
            var handover = await _handoverService.EndHandoverAsync(companyId.Value, id, actorId.Value, actorName, actorEmail, ct);
            return Ok(ApiResponse<WorkHandoverDto>.SuccessResponse(handover, "Work handover ended and records returned successfully."));
        }
        catch (Exception ex) when (ex is ArgumentException or InvalidOperationException)
        {
            return BadRequest(ApiResponse<WorkHandoverDto>.ErrorResponse(ex.Message));
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Failed to execute work handover operation");
            return StatusCode(StatusCodes.Status500InternalServerError, ApiResponse<WorkHandoverDto>.ErrorResponse("An error occurred while processing the work handover."));
        }
    }

    [HttpPost("{id}/return-items")]
    public async Task<IActionResult> ReturnSelectedItems(int id, [FromBody] ReturnSelectedItemsRequestDto request, CancellationToken ct)
    {
        var companyId = _currentUser.CompanyId;
        var actorId = _currentUser.UserId;
        if (companyId == null || actorId == null) return Unauthorized();

        var actorName = User.FindFirst(ClaimTypes.Name)?.Value ?? User.FindFirst("name")?.Value ?? "Administrator";
        var actorEmail = _currentUser.Email ?? "admin@ghl.com";

        try
        {
            var handover = await _handoverService.ReturnSelectedItemsAsync(companyId.Value, id, request.ItemIds, actorId.Value, actorName, actorEmail, ct);
            return Ok(ApiResponse<WorkHandoverDto>.SuccessResponse(handover, "Selected items returned successfully."));
        }
        catch (Exception ex) when (ex is ArgumentException or InvalidOperationException)
        {
            return BadRequest(ApiResponse<WorkHandoverDto>.ErrorResponse(ex.Message));
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Failed to execute work handover operation");
            return StatusCode(StatusCodes.Status500InternalServerError, ApiResponse<WorkHandoverDto>.ErrorResponse("An error occurred while processing the work handover."));
        }
    }
}
