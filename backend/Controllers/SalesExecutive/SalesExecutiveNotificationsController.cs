using backend.DTOs.Common;
using backend.DTOs.Notifications;
using backend.Services.Interfaces;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace backend.Controllers.SalesExecutive;

[ApiController, Authorize(Roles = "sales_executive,company_admin,super_admin,irm,admin"), Route("api/sales-executive/notifications")]
public class SalesExecutiveNotificationsController(INotificationService service) : ControllerBase
{
    [HttpGet]
    public async Task<IActionResult> Get(CancellationToken cancellationToken)
        => Ok(ApiResponse<IReadOnlyList<NotificationDto>>.SuccessResult(await service.GetAsync(cancellationToken)));

    [HttpPatch("{id:int}/read")]
    public async Task<IActionResult> Read(int id, CancellationToken cancellationToken)
        => await service.MarkReadAsync(id, cancellationToken)
            ? Ok(ApiResponse<object>.SuccessResult(new { }, "Notification marked as read"))
            : NotFound();

    [HttpPost("read-all")]
    public async Task<IActionResult> ReadAll(CancellationToken cancellationToken)
        => Ok(ApiResponse<int>.SuccessResult(await service.MarkAllReadAsync(cancellationToken), "Notifications marked as read"));

    [HttpPost("broadcast")]
    [Authorize(Roles = "company_admin,super_admin,admin")]
    public async Task<IActionResult> Broadcast([FromBody] BroadcastNotificationRequestDto request, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(request?.Title) || string.IsNullOrWhiteSpace(request.Message))
            return BadRequest(ApiResponse<object>.FailureResult("Title and message are required."));

        var result = await service.BroadcastAsync(request, cancellationToken);
        return Ok(ApiResponse<BroadcastNotificationResultDto>.SuccessResult(result, $"Notification sent to {result.Recipients} user(s)."));
    }

    [HttpGet("sent")]
    [Authorize(Roles = "company_admin,super_admin,admin")]
    public async Task<IActionResult> Sent(CancellationToken cancellationToken)
        => Ok(ApiResponse<IReadOnlyList<SentBroadcastDto>>.SuccessResult(await service.GetSentBroadcastsAsync(cancellationToken)));
}
