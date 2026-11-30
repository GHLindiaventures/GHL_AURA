using backend.Data;
using backend.DTOs.Common;
using backend.DTOs.Jamin;
using backend.Extensions;
using backend.Models.Entities;
using backend.Services.Implementations.Jamin;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Infrastructure;
using Microsoft.EntityFrameworkCore;

namespace backend.Controllers.Jamin;

[ApiController]
[Route("api/jamin/plots")]
[Authorize]
public class JaminPlotsController : JaminTenantControllerBase
{
    private readonly ApplicationDbContext _db;
    public JaminPlotsController(ApplicationDbContext db) => _db = db;

    [HttpGet]
    public async Task<IActionResult> GetPlots(
        [FromQuery] int? projectId,
        [FromQuery] string? status,
        [FromQuery] string? facing,
        [FromQuery] int? minArea,
        [FromQuery] int? maxArea,
        [FromQuery] decimal? minPrice,
        [FromQuery] decimal? maxPrice,
        CancellationToken ct)
    {
        try
        {
            var companyId = JaminCompanyId;
            await ExpireOverdueHoldsAsync(companyId, ct);

            var query = _db.JaminPlots.AsNoTracking().Where(p => p.CompanyId == companyId);
            if (projectId.HasValue) query = query.Where(p => p.ProjectId == projectId.Value);
            if (!string.IsNullOrWhiteSpace(status) && status != "All") query = query.Where(p => p.Status == status);
            if (minArea.HasValue) query = query.Where(p => p.AreaSqFt >= minArea.Value);
            if (maxArea.HasValue) query = query.Where(p => p.AreaSqFt <= maxArea.Value);
            if (minPrice.HasValue) query = query.Where(p => p.Price >= minPrice.Value);
            if (maxPrice.HasValue) query = query.Where(p => p.Price <= maxPrice.Value);

            var rows = await query.OrderBy(p => p.ProjectId).ThenBy(p => p.PlotNumber).ToListAsync(ct);

            // Facing is free text ("North-East", "north east"), so match on a normalized key in memory.
            var facingKeys = (facing ?? string.Empty)
                .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                .Select(NormalizeFacing)
                .Where(k => k.Length > 0)
                .ToHashSet();
            if (facingKeys.Count > 0)
                rows = rows.Where(p => facingKeys.Contains(NormalizeFacing(p.Facing))).ToList();

            var plots = rows.Select(ToDto).ToList();
            return Ok(ApiResponse<List<JaminPlotResponseDto>>.SuccessResult(plots));
        }
        catch (Exception ex)
        {
            Console.WriteLine($"[JaminPlotsController GetPlots Error] {ex.Message}");
            return Ok(ApiResponse<List<JaminPlotResponseDto>>.SuccessResult(new List<JaminPlotResponseDto>()));
        }
    }


    /// <summary>
    /// Plots a lead has selected: the plot currently held for them, their bookings, and site visits tied to a plot.
    /// Access follows the normal lead scoping rules (the lead must be visible to the caller).
    /// </summary>
    [HttpGet("by-lead/{leadId:int}")]
    public async Task<IActionResult> GetPlotsForLead(int leadId, [FromServices] backend.Services.Interfaces.ILeadService leadService, CancellationToken ct)
    {
        var companyId = JaminCompanyId;
        var visible = await leadService.GetLeadByIdAsync(leadId, ct);
        if (!visible.Success || visible.Data == null || visible.Data.CompanyId != companyId)
            return NotFound(ApiResponse<List<LeadPlotSelectionDto>>.FailureResult("Lead not found."));

        await ExpireOverdueHoldsAsync(companyId, ct);

        var result = new List<LeadPlotSelectionDto>();

        var held = await _db.JaminPlots.AsNoTracking()
            .Where(p => p.CompanyId == companyId && p.HeldByLeadId == leadId && p.Status == "Hold")
            .ToListAsync(ct);
        foreach (var p in held)
            result.Add(new LeadPlotSelectionDto { PlotId = p.Id, ProjectId = p.ProjectId, PlotNumber = p.PlotNumber, Facing = p.Facing, AreaSqFt = p.AreaSqFt, Price = p.Price, PlotStatus = p.Status, Source = "Hold", SourceStatus = "Hold", HoldExpiresAt = p.HoldExpiresAt, SelectedAt = p.UpdatedAt ?? p.CreatedAt });

        var bookings = await _db.JaminBookings.AsNoTracking()
            .Include(b => b.Plot)
            .Where(b => b.CompanyId == companyId && b.LeadId == leadId && b.PlotId != null
                        && b.Status != "Cancelled" && b.Status != "Voided" && b.Status != "Hold Expired")
            .ToListAsync(ct);
        foreach (var b in bookings.Where(b => b.Plot != null))
        {
            var p = b.Plot!;
            result.Add(new LeadPlotSelectionDto { PlotId = p.Id, ProjectId = p.ProjectId, PlotNumber = p.PlotNumber, Facing = p.Facing, AreaSqFt = p.AreaSqFt, Price = p.Price, PlotStatus = p.Status, Source = "Booking", SourceStatus = b.Status, SelectedAt = b.CreatedAt });
        }

        // A site visit can cover several plots; list each one (older visits only have the single PlotId).
        var visits = await _db.SiteVisits.AsNoTracking()
            .Include(v => v.Plot)
            .Include(v => v.VisitPlots).ThenInclude(vp => vp.Plot)
            .Where(v => v.TenantId == companyId && v.LeadId == leadId && v.PlotId != null
                        && v.Status != "Cancelled")
            .ToListAsync(ct);
        foreach (var v in visits)
        {
            var plots = v.VisitPlots.Where(vp => vp.Plot != null).Select(vp => vp.Plot!).ToList();
            if (plots.Count == 0 && v.Plot != null) plots.Add(v.Plot);
            foreach (var p in plots)
                result.Add(new LeadPlotSelectionDto { PlotId = p.Id, ProjectId = p.ProjectId, PlotNumber = p.PlotNumber, Facing = p.Facing, AreaSqFt = p.AreaSqFt, Price = p.Price, PlotStatus = p.Status, Source = "SiteVisit", SourceStatus = v.Status, SelectedAt = v.CreatedAt });
        }

        var projectIds = result.Select(r => r.ProjectId).Distinct().ToList();
        var names = await _db.JaminProjects.AsNoTracking()
            .Where(pr => pr.CompanyId == companyId && projectIds.Contains(pr.Id))
            .ToDictionaryAsync(pr => pr.Id, pr => pr.Name, ct);
        foreach (var r in result) r.ProjectName = names.GetValueOrDefault(r.ProjectId);

        return Ok(ApiResponse<List<LeadPlotSelectionDto>>.SuccessResult(
            result.OrderByDescending(r => r.SelectedAt).ToList()));
    }

    private static string NormalizeFacing(string? value) =>
        new string((value ?? string.Empty).Where(char.IsLetter).ToArray()).ToLowerInvariant();

    [HttpGet("{id:int}")]
    public async Task<IActionResult> GetPlot(int id, CancellationToken ct)
    {
        await ExpireOverdueHoldsAsync(JaminCompanyId, ct);
        var plot = await _db.JaminPlots.AsNoTracking().FirstOrDefaultAsync(p => p.Id == id && p.CompanyId == JaminCompanyId, ct);
        return plot == null ? NotFound(ApiResponse<JaminPlotResponseDto>.FailureResult("Plot not found."))
            : Ok(ApiResponse<JaminPlotResponseDto>.SuccessResult(ToDto(plot)));
    }

    [HttpPost]
    [Authorize(Roles = "company_admin,super_admin")]
    public async Task<IActionResult> CreatePlot([FromBody] CreateJaminPlotDto dto, CancellationToken ct)
    {
        var companyId = JaminCompanyId;
        if (dto.ProjectId <= 0 || string.IsNullOrWhiteSpace(dto.PlotNumber) || dto.AreaSqFt <= 0 || dto.Price < 0)
            return BadRequest(ApiResponse<JaminPlotResponseDto>.FailureResult("Project, plot number, positive area, and non-negative price are required."));
        var project = await _db.JaminProjects.FirstOrDefaultAsync(p => p.Id == dto.ProjectId && p.CompanyId == companyId, ct);
        if (project == null) return BadRequest(ApiResponse<JaminPlotResponseDto>.FailureResult("Project not found."));
        var duplicate = await _db.JaminPlots.AnyAsync(p => p.ProjectId == dto.ProjectId && p.PlotNumber == dto.PlotNumber.Trim(), ct);
        if (duplicate) return Conflict(ApiResponse<JaminPlotResponseDto>.FailureResult("This plot number already exists in the project."));

        var plot = new JaminPlot
        {
            CompanyId = companyId, ProjectId = project.Id, PlotNumber = dto.PlotNumber.Trim(),
            Dimensions = dto.Dimensions?.Trim() ?? "30 x 40", AreaSqFt = dto.AreaSqFt,
            Facing = dto.Facing?.Trim() ?? "East", Status = "Available", Price = dto.Price,
            Notes = dto.Notes?.Trim(), CreatedAt = DateTime.UtcNow
        };
        _db.JaminPlots.Add(plot);
        project.TotalPlots++;
        project.AvailablePlots++;
        project.UpdatedAt = DateTime.UtcNow;
        await _db.SaveChangesAsync(ct);
        return CreatedAtAction(nameof(GetPlot), new { id = plot.Id }, ApiResponse<JaminPlotResponseDto>.SuccessResult(ToDto(plot), "Plot created."));
    }

    [HttpPut("{id:int}")]
    [Authorize(Roles = "company_admin,super_admin")]
    public async Task<IActionResult> UpdatePlot(int id, [FromBody] UpdateJaminPlotDto dto, CancellationToken ct)
    {
        var plot = await _db.JaminPlots.FirstOrDefaultAsync(p => p.Id == id && p.CompanyId == JaminCompanyId, ct);
        if (plot == null) return NotFound(ApiResponse<JaminPlotResponseDto>.FailureResult("Plot not found."));
        if (dto.AreaSqFt is <= 0 || dto.Price is < 0 || dto.PlotNumber != null && string.IsNullOrWhiteSpace(dto.PlotNumber))
            return BadRequest(ApiResponse<JaminPlotResponseDto>.FailureResult("Plot number, area, or price is invalid."));
        if (dto.Status != null && dto.Status is not ("Available" or "Hold" or "Booked" or "Registered" or "Sold"))
            return BadRequest(ApiResponse<JaminPlotResponseDto>.FailureResult("Invalid plot status."));
        if (dto.Status is "Hold" or "Booked" or "Registered" or "Sold")
            return BadRequest(ApiResponse<JaminPlotResponseDto>.FailureResult("Use the hold or booking workflow to change this plot status."));
        if (dto.Status == "Available" && !string.Equals(plot.Status, "Available", StringComparison.OrdinalIgnoreCase))
        {
            var hasActiveBooking = await _db.JaminBookings.AnyAsync(b => b.PlotId == id && b.CompanyId == plot.CompanyId && b.Status != "Cancelled", ct);
            if (hasActiveBooking)
                return Conflict(ApiResponse<JaminPlotResponseDto>.FailureResult("This plot has an active booking and cannot be made available. Cancel the booking first."));
            if (plot.Status is "Registered" or "Sold")
                return Conflict(ApiResponse<JaminPlotResponseDto>.FailureResult("A registered or sold plot cannot be made available again."));
        }
        if (dto.PlotNumber != null) plot.PlotNumber = dto.PlotNumber.Trim();
        if (dto.Dimensions != null) plot.Dimensions = dto.Dimensions.Trim();
        if (dto.AreaSqFt.HasValue) plot.AreaSqFt = dto.AreaSqFt.Value;
        if (dto.Facing != null) plot.Facing = dto.Facing.Trim();
        if (dto.Price.HasValue) plot.Price = dto.Price.Value;
        if (dto.Notes != null) plot.Notes = dto.Notes.Trim();
        if (dto.Status != null && dto.Status != plot.Status)
        {
            if (dto.Status == "Available" && plot.Status == "Hold")
            {
                await JaminHoldLedger.CloseActiveAsync(_db, plot.Id, "Released", Actor(), DateTime.UtcNow, "Set to Available by an admin.", ct);
                JaminHoldLedger.ReleasePlot(plot, DateTime.UtcNow);
            }
            else plot.Status = dto.Status;
            var project = await _db.JaminProjects.FirstOrDefaultAsync(p => p.Id == plot.ProjectId && p.CompanyId == plot.CompanyId, ct);
            if (project != null) await RecalculateInventoryAsync(project, ct);
        }
        if (dto.HeldByCustomerId.HasValue) plot.HeldByCustomerId = dto.HeldByCustomerId;
        if (dto.HeldByCustomerName != null) plot.HeldByCustomerName = dto.HeldByCustomerName.Trim();
        if (dto.HeldByCustomerPhone != null) plot.HeldByCustomerPhone = dto.HeldByCustomerPhone.Trim();
        if (dto.HoldByAgent != null) plot.HoldByAgent = dto.HoldByAgent.Trim();
        plot.UpdatedAt = DateTime.UtcNow;
        await _db.SaveChangesAsync(ct);
        return Ok(ApiResponse<JaminPlotResponseDto>.SuccessResult(ToDto(plot), "Plot updated."));
    }

    private bool IsAdminUser => User.IsInRole("company_admin") || User.IsInRole("super_admin") || User.IsInRole("admin") || User.IsInRole("sales_manager");

    private HoldActor Actor()
    {
        var name = User.GetUserName();
        return new HoldActor(User.GetUserId(), string.IsNullOrWhiteSpace(name) ? "Staff" : name, IsAdminUser);
    }

    private const string PlotRaceMessage = "Plot was just held/booked by someone else. Please refresh and try again.";

    /// <summary>
    /// Runs a plot mutation inside a retriable SERIALIZABLE transaction, the same pattern
    /// JaminBookingsController uses. Serialization failures / unique violations become 409.
    /// The body re-reads the plot inside the transaction, so status checks are not stale.
    /// The transaction is committed only when the body returns a 2xx result.
    /// </summary>
    private async Task<IActionResult> InPlotTransactionAsync(Func<Task<IActionResult>> body, CancellationToken ct)
    {
        var strategy = _db.Database.CreateExecutionStrategy();
        try
        {
            return await strategy.ExecuteAsync<IActionResult>(async () =>
            {
                _db.ChangeTracker.Clear();
                await using var tx = await _db.Database.BeginTransactionAsync(System.Data.IsolationLevel.Serializable, ct);
                var result = await body();
                if (result is IStatusCodeActionResult { StatusCode: >= 200 and < 300 })
                    await tx.CommitAsync(ct);
                else
                    await tx.RollbackAsync(ct);
                return result;
            });
        }
        catch (Exception ex) when (IsConcurrencyConflict(ex))
        {
            _db.ChangeTracker.Clear();
            return Conflict(ApiResponse<JaminPlotResponseDto>.FailureResult(PlotRaceMessage));
        }
    }

    [HttpPost("{id:int}/hold")]
    public Task<IActionResult> HoldPlot(int id, [FromBody] HoldPlotRequestDto dto, CancellationToken ct) => InPlotTransactionAsync(async () =>
    {
        var plot = await _db.JaminPlots.FirstOrDefaultAsync(p => p.Id == id && p.CompanyId == JaminCompanyId, ct);
        if (plot == null) return NotFound(ApiResponse<JaminPlotResponseDto>.FailureResult("Plot not found."));
        var now = DateTime.UtcNow;
        // An overdue hold is released first, so the plot can be held again.
        if (await JaminHoldLedger.ExpireIfDueAsync(_db, plot, now, ct)) await _db.SaveChangesAsync(ct);

        var (error, _) = await JaminHoldLedger.PlaceAsync(_db, plot, dto, Actor(), now, ct);
        if (error != null)
            return error.StartsWith("Only available") ? Conflict(ApiResponse<JaminPlotResponseDto>.FailureResult(error))
                : error.StartsWith("You can hold") ? StatusCode(403, ApiResponse<JaminPlotResponseDto>.FailureResult(error))
                : BadRequest(ApiResponse<JaminPlotResponseDto>.FailureResult(error));

        var holdProject = await _db.JaminProjects.FirstOrDefaultAsync(p => p.Id == plot.ProjectId && p.CompanyId == plot.CompanyId, ct);
        if (holdProject != null) await RecalculateInventoryAsync(holdProject, ct);
        await _db.SaveChangesAsync(ct);
        return Ok(ApiResponse<JaminPlotResponseDto>.SuccessResult(ToDto(plot), "Plot placed on hold."));
    }, ct);

    /// <summary>Extend or change a hold's expiry (responsible agent or admin).</summary>
    [HttpPost("{id:int}/hold/extend")]
    public async Task<IActionResult> ExtendHold(int id, [FromBody] ExtendHoldRequestDto dto, CancellationToken ct)
    {
        var expired = false;
        var result = await InPlotTransactionAsync(async () =>
        {
            expired = false;
            var plot = await _db.JaminPlots.FirstOrDefaultAsync(p => p.Id == id && p.CompanyId == JaminCompanyId, ct);
            if (plot == null) return NotFound(ApiResponse<JaminPlotResponseDto>.FailureResult("Plot not found."));
            var now = DateTime.UtcNow;
            if (await JaminHoldLedger.ExpireIfDueAsync(_db, plot, now, ct))
            {
                // Persist the expiry (committed as a 2xx inner result) and then report the conflict.
                await _db.SaveChangesAsync(ct);
                expired = true;
                return Ok(null);
            }
            var error = await JaminHoldLedger.ExtendAsync(_db, plot, dto, Actor(), now, ct);
            if (error != null)
                return error.StartsWith("Only the agent") ? StatusCode(403, ApiResponse<JaminPlotResponseDto>.FailureResult(error))
                    : BadRequest(ApiResponse<JaminPlotResponseDto>.FailureResult(error));
            await _db.SaveChangesAsync(ct);
            return Ok(ApiResponse<JaminPlotResponseDto>.SuccessResult(ToDto(plot), "Hold updated."));
        }, ct);
        return expired ? Conflict(ApiResponse<JaminPlotResponseDto>.FailureResult("This hold has already expired.")) : result;
    }

    /// <summary>Finance / admin verifies or rejects the hold payment.</summary>
    [HttpPost("{id:int}/hold/verify-payment")]
    public Task<IActionResult> VerifyHoldPayment(int id, [FromBody] VerifyHoldPaymentRequestDto dto, CancellationToken ct) => InPlotTransactionAsync(async () =>
    {
        var plot = await _db.JaminPlots.FirstOrDefaultAsync(p => p.Id == id && p.CompanyId == JaminCompanyId, ct);
        if (plot == null) return NotFound(ApiResponse<JaminPlotResponseDto>.FailureResult("Plot not found."));
        var error = await JaminHoldLedger.VerifyPaymentAsync(_db, plot, dto.Approve, dto.Notes, Actor(), DateTime.UtcNow, ct);
        if (error != null)
            return error.StartsWith("Only finance") ? StatusCode(403, ApiResponse<JaminPlotResponseDto>.FailureResult(error))
                : BadRequest(ApiResponse<JaminPlotResponseDto>.FailureResult(error));
        await _db.SaveChangesAsync(ct);
        return Ok(ApiResponse<JaminPlotResponseDto>.SuccessResult(ToDto(plot), dto.Approve ? "Hold payment verified." : "Hold payment rejected."));
    }, ct);

    /// <summary>Every hold this plot has had, with payment details and a timeline of each.</summary>
    [HttpGet("{id:int}/hold-history")]
    public async Task<IActionResult> GetHoldHistory(int id, CancellationToken ct)
    {
        if (!await _db.JaminPlots.AnyAsync(p => p.Id == id && p.CompanyId == JaminCompanyId, ct))
            return NotFound(ApiResponse<List<PlotHoldDto>>.FailureResult("Plot not found."));
        return Ok(ApiResponse<List<PlotHoldDto>>.SuccessResult(await JaminHoldLedger.HistoryAsync(_db, id, JaminCompanyId, ct)));
    }

    [HttpPost("{id:int}/release")]
    public async Task<IActionResult> ReleasePlotHold(int id, CancellationToken ct)
    {
        var companyId = JaminCompanyId;
        var currentUserName = User.GetUserName();
        if (string.IsNullOrWhiteSpace(currentUserName)) currentUserName = "Staff";

        return await InPlotTransactionAsync(async () =>
        {
            var plot = await _db.JaminPlots.FirstOrDefaultAsync(p => p.Id == id && p.CompanyId == companyId, ct);
            if (plot == null) return NotFound(ApiResponse<JaminPlotResponseDto>.FailureResult("Plot not found."));
            if (plot.Status != "Hold") return Conflict(ApiResponse<JaminPlotResponseDto>.FailureResult("Plot is not on hold."));

            var activeHold = await JaminHoldLedger.GetActiveAsync(_db, plot.Id, ct);
            if (!JaminHoldLedger.CanManage(activeHold, Actor()))
                return StatusCode(403, ApiResponse<JaminPlotResponseDto>.FailureResult("Only the agent responsible for this hold (or an admin) can release it."));

            await JaminHoldLedger.CloseActiveAsync(_db, plot.Id, "Released", Actor(), DateTime.UtcNow, null, ct);
            JaminHoldLedger.ReleasePlot(plot, DateTime.UtcNow);

            var activeHoldBookings = await _db.JaminBookings
                .Where(b => b.CompanyId == companyId && b.PlotId == plot.Id && b.Status == "Hold")
                .ToListAsync(ct);

            foreach (var b in activeHoldBookings)
            {
                b.Status = "Hold Expired";
                b.UpdatedAt = DateTime.UtcNow;
                var releaseNote = $"[Hold released manually by {currentUserName} on {DateTime.UtcNow:yyyy-MM-dd HH:mm} UTC]";
                b.Notes = string.IsNullOrWhiteSpace(b.Notes) ? releaseNote : $"{b.Notes}\n{releaseNote}";
            }

            var releaseProject = await _db.JaminProjects.FirstOrDefaultAsync(p => p.Id == plot.ProjectId && p.CompanyId == companyId, ct);
            if (releaseProject != null) await RecalculateInventoryAsync(releaseProject, ct);

            await _db.SaveChangesAsync(ct);

            return Ok(ApiResponse<JaminPlotResponseDto>.SuccessResult(ToDto(plot), "Plot hold released and reservation updated."));
        }, ct);
    }

    [HttpDelete("{id:int}")]
    [Authorize(Roles = "company_admin,super_admin")]
    public async Task<IActionResult> DeletePlot(int id, CancellationToken ct)
    {
        var plot = await _db.JaminPlots.FirstOrDefaultAsync(p => p.Id == id && p.CompanyId == JaminCompanyId, ct);
        if (plot == null) return NotFound(ApiResponse<bool>.FailureResult("Plot not found."));

        // Bookings and holds (with their payment records) are financial history: a plot that has
        // ever been held or booked cannot be deleted, because deletion would cascade them away.
        var hasBookings = await _db.JaminBookings.AnyAsync(b => b.PlotId == id && b.CompanyId == JaminCompanyId, ct);
        if (hasBookings)
        {
            return Conflict(ApiResponse<bool>.FailureResult("Cannot delete a plot that has bookings (including cancelled ones). Mark it unavailable instead."));
        }
        var hasHolds = await _db.JaminPlotHolds.AnyAsync(h => h.PlotId == id, ct);
        if (hasHolds)
        {
            return Conflict(ApiResponse<bool>.FailureResult("Cannot delete a plot that has hold history (holds and their payment records are kept). Mark it unavailable instead."));
        }

        var project = await _db.JaminProjects.FirstOrDefaultAsync(p => p.Id == plot.ProjectId && p.CompanyId == plot.CompanyId, ct);
        if (project != null)
        {
            project.TotalPlots = Math.Max(0, project.TotalPlots - 1);
            await RecalculateInventoryAsync(project, ct, plot.Id);
            project.UpdatedAt = DateTime.UtcNow;
        }

        _db.JaminPlots.Remove(plot);
        await _db.SaveChangesAsync(ct);
        return Ok(ApiResponse<bool>.SuccessResult(true, "Plot deleted successfully."));
    }

    private static JaminPlotResponseDto ToDto(JaminPlot p) => new()
    {
        Id = p.Id, CompanyId = p.CompanyId, ProjectId = p.ProjectId, PlotNumber = p.PlotNumber,
        Dimensions = p.Dimensions, AreaSqFt = p.AreaSqFt, AreaSqM = p.AreaSqM, LayoutX = p.LayoutX, LayoutY = p.LayoutY, LayoutW = p.LayoutW, LayoutH = p.LayoutH, Facing = p.Facing, Status = p.Status,
        Price = p.Price, PricePerSqft = p.PricePerSqft, HeldByCustomerId = p.HeldByCustomerId, HeldByCustomerName = p.HeldByCustomerName, HeldByCustomerPhone = p.HeldByCustomerPhone, HeldByLeadId = p.HeldByLeadId, HoldByAgent = p.HoldByAgent,
        HoldExpiresAt = p.HoldExpiresAt, HoldAgentId = p.HoldAgentId, HoldAmount = p.HoldAmount, HoldPaymentStatus = p.HoldPaymentStatus, HoldConfirmed = p.HoldPaymentStatus == "Verified", Notes = p.Notes, CreatedAt = p.CreatedAt, UpdatedAt = p.UpdatedAt
    };

    private static bool IsBooked(string status) => status is "Booked" or "Registered" or "Sold";

    private async Task RecalculateInventoryAsync(JaminProject project, CancellationToken ct, int? excludedPlotId = null)
    {
        var plots = await _db.JaminPlots.Where(p => p.ProjectId == project.Id && p.CompanyId == project.CompanyId && (!excludedPlotId.HasValue || p.Id != excludedPlotId.Value)).ToListAsync(ct);
        project.BookedPlots = plots.Count(p => IsBooked(p.Status));
        project.AvailablePlots = plots.Count(p => p.Status == "Available");
        project.UpdatedAt = DateTime.UtcNow;
    }

    private async Task ExpireOverdueHoldsAsync(int companyId, CancellationToken ct)
    {
        var now = DateTime.UtcNow;
        var expiredPlots = await _db.JaminPlots
            .Where(p => p.CompanyId == companyId && p.Status == "Hold" && p.HoldExpiresAt != null && p.HoldExpiresAt <= now)
            .ToListAsync(ct);

        if (expiredPlots.Any())
        {
            var projectIds = expiredPlots.Select(p => p.ProjectId).Distinct().ToList();
            foreach (var p in expiredPlots)
                await JaminHoldLedger.ExpireIfDueAsync(_db, p, now, ct);

            // Also expire any corresponding JaminBookings that were on temporary Hold
            var plotIds = expiredPlots.Select(p => p.Id).ToList();
            var expiredBookings = await _db.JaminBookings
                .Where(b => b.CompanyId == companyId && b.PlotId != null && plotIds.Contains(b.PlotId.Value) && b.Status == "Hold")
                .ToListAsync(ct);
            foreach (var b in expiredBookings)
            {
                b.Status = "Hold Expired";
                b.UpdatedAt = now;
            }

            await _db.SaveChangesAsync(ct);

            foreach (var projId in projectIds)
            {
                var project = await _db.JaminProjects.FirstOrDefaultAsync(pr => pr.Id == projId && pr.CompanyId == companyId, ct);
                if (project != null) await RecalculateInventoryAsync(project, ct);
            }
        }
    }
}

