using backend.Authentication.Interfaces;
using backend.DTOs.Common;
using backend.DTOs.WorkHandover;
using backend.Services.Interfaces;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace backend.Controllers;

[ApiController]
[Route("api/workhandover/my-status")]
[Authorize]
public class WorkHandoverUserController : ControllerBase
{
    private readonly IWorkHandoverService _handoverService;
    private readonly ICurrentUserService _currentUser;
    private readonly ILogger<WorkHandoverUserController> _logger;

    public WorkHandoverUserController(IWorkHandoverService handoverService, ICurrentUserService currentUser, ILogger<WorkHandoverUserController> logger)
    {
        _handoverService = handoverService;
        _currentUser = currentUser;
        _logger = logger;
    }

    [HttpGet]
    public async Task<IActionResult> GetMyStatus(CancellationToken ct)
    {
        var companyId = _currentUser.CompanyId;
        var userId = _currentUser.UserId;

        if (companyId == null || !userId.HasValue) return Unauthorized();

        try
        {
            var status = await _handoverService.GetMyStatusAsync(companyId.Value, userId.Value, ct);
            return Ok(ApiResponse<MyWorkHandoverStatusDto>.SuccessResponse(status));
        }
        catch (Exception ex) when (ex is ArgumentException or InvalidOperationException)
        {
            return BadRequest(ApiResponse<MyWorkHandoverStatusDto>.ErrorResponse(ex.Message));
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Failed to retrieve work handover status for user {UserId}", userId);
            return StatusCode(StatusCodes.Status500InternalServerError, ApiResponse<MyWorkHandoverStatusDto>.ErrorResponse("An error occurred while retrieving handover status."));
        }
    }
}
