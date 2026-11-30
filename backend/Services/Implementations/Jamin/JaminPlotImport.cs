using backend.Data;
using backend.DTOs.Jamin;
using backend.Models.Entities;
using Microsoft.EntityFrameworkCore;

namespace backend.Services.Implementations.Jamin;

/// <summary>
/// Sets up a project's plot grid and its positions on the layout drawing:
/// bulk create / update of plots from a list, and saving where each plot sits on the layout image.
/// </summary>
public static class JaminPlotImport
{
    public const int MaxRows = 2000;
    public const double SqFtPerSqM = 10.7639;

    private static string Clean(string? v) => (v ?? string.Empty).Trim();

    public static async Task<BulkPlotsResultDto> ImportAsync(
        ApplicationDbContext db, JaminProject project, BulkPlotsRequestDto request, CancellationToken ct)
    {
        var result = new BulkPlotsResultDto();
        var rows = request.Plots ?? new List<BulkPlotRowDto>();
        if (rows.Count > MaxRows)
        {
            result.Messages.Add($"At most {MaxRows} plots can be imported at once ({rows.Count} sent).");
            return result;
        }

        var existing = await db.JaminPlots
            .Where(p => p.ProjectId == project.Id && p.CompanyId == project.CompanyId)
            .ToListAsync(ct);
        var byNumber = existing.ToDictionary(p => p.PlotNumber.Trim(), StringComparer.OrdinalIgnoreCase);
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var lockedPriceSkips = 0;

        foreach (var row in rows)
        {
            var number = Clean(row.PlotNumber);
            if (number.Length == 0) { result.Skipped++; continue; }
            if (number.Length > 20) { result.Skipped++; result.Messages.Add($"Plot '{number[..20]}…' skipped: plot number is too long."); continue; }
            if (!seen.Add(number)) { result.Skipped++; result.Messages.Add($"Plot {number} appears more than once; only the first row was used."); continue; }

            // Area: sq.ft wins; otherwise convert from sq.m.
            int? areaSqFt = row.AreaSqFt is > 0 ? row.AreaSqFt : null;
            double? areaSqM = row.AreaSqM is > 0 ? row.AreaSqM : null;
            if (areaSqFt == null && areaSqM != null) areaSqFt = (int)Math.Round(areaSqM.Value * SqFtPerSqM);
            if (areaSqM == null && areaSqFt != null) areaSqM = Math.Round(areaSqFt.Value / SqFtPerSqM, 2);

            decimal? price = row.Price is > 0 ? row.Price : null;
            decimal? rate = row.PricePerSqft is > 0 ? row.PricePerSqft : null;
            if (price == null && rate != null && areaSqFt != null) price = Math.Round(rate.Value * areaSqFt.Value, 0);
            if (rate == null && price != null && areaSqFt is > 0) rate = Math.Round(price.Value / areaSqFt.Value, 2);

            if (byNumber.TryGetValue(number, out var plot))
            {
                if (!request.UpdateExisting) { result.Skipped++; continue; }
                if (areaSqFt != null) plot.AreaSqFt = areaSqFt.Value;
                if (areaSqM != null) plot.AreaSqM = areaSqM;
                if (Clean(row.Dimensions).Length > 0) plot.Dimensions = Clean(row.Dimensions);
                if (Clean(row.Facing).Length > 0) plot.Facing = Clean(row.Facing);
                if (row.Notes != null) plot.Notes = Clean(row.Notes).Length > 0 ? Clean(row.Notes) : plot.Notes;
                // A booked / held plot keeps the price it was reserved at.
                if (price != null)
                {
                    if (plot.Status == "Available") { plot.Price = price.Value; if (rate != null) plot.PricePerSqft = rate.Value; }
                    else lockedPriceSkips++;
                }
                ApplyPosition(plot, row);
                plot.UpdatedAt = DateTime.UtcNow;
                result.Updated++;
            }
            else
            {
                var created = new JaminPlot
                {
                    CompanyId = project.CompanyId,
                    ProjectId = project.Id,
                    PlotNumber = number,
                    AreaSqFt = areaSqFt ?? 0,
                    AreaSqM = areaSqM,
                    Dimensions = Clean(row.Dimensions),
                    Facing = Clean(row.Facing),
                    Price = price ?? 0,
                    PricePerSqft = rate ?? 0,
                    Notes = Clean(row.Notes).Length > 0 ? Clean(row.Notes) : null,
                    Status = "Available",
                    CreatedAt = DateTime.UtcNow,
                };
                ApplyPosition(created, row);
                db.JaminPlots.Add(created);
                byNumber[number] = created;
                result.Created++;
            }
        }
        if (lockedPriceSkips > 0)
            result.Messages.Add($"{lockedPriceSkips} price(s) were not changed because those plots are held or booked.");

        // Keep the project's counters in step with the plots.
        var all = byNumber.Values.ToList();
        project.TotalPlots = all.Count;
        project.BookedPlots = all.Count(p => p.Status is "Booked" or "Registered" or "Sold");
        project.AvailablePlots = all.Count - project.BookedPlots;
        project.UpdatedAt = DateTime.UtcNow;
        result.TotalPlots = all.Count;

        await db.SaveChangesAsync(ct);
        return result;
    }

    private static bool InUnit(double? v) => v is >= 0 and <= 1;

    private static void ApplyPosition(JaminPlot plot, BulkPlotRowDto row)
    {
        if (InUnit(row.LayoutX) && InUnit(row.LayoutY))
        {
            plot.LayoutX = row.LayoutX; plot.LayoutY = row.LayoutY;
            plot.LayoutW = InUnit(row.LayoutW) ? row.LayoutW : plot.LayoutW;
            plot.LayoutH = InUnit(row.LayoutH) ? row.LayoutH : plot.LayoutH;
        }
    }

    /// <summary>Saves where each plot sits on the layout image (fractions of the image width / height).</summary>
    public static async Task<SaveLayoutPositionsResultDto> SavePositionsAsync(
        ApplicationDbContext db, JaminProject project, SaveLayoutPositionsDto request, CancellationToken ct)
    {
        var result = new SaveLayoutPositionsResultDto();
        var plots = await db.JaminPlots
            .Where(p => p.ProjectId == project.Id && p.CompanyId == project.CompanyId)
            .ToListAsync(ct);
        var byNumber = plots.ToDictionary(p => p.PlotNumber.Trim(), StringComparer.OrdinalIgnoreCase);
        var byId = plots.ToDictionary(p => p.Id);
        var touched = new HashSet<int>();

        foreach (var pos in request.Positions ?? new List<LayoutPositionDto>())
        {
            JaminPlot? plot = null;
            if (pos.PlotId.HasValue) byId.TryGetValue(pos.PlotId.Value, out plot);
            if (plot == null && !string.IsNullOrWhiteSpace(pos.PlotNumber)) byNumber.TryGetValue(pos.PlotNumber.Trim(), out plot);
            if (plot == null) { result.NotFound++; result.Messages.Add($"Plot {pos.PlotNumber ?? pos.PlotId?.ToString()} is not in this project."); continue; }
            if (!InUnit(pos.LayoutX) || !InUnit(pos.LayoutY)) { result.Invalid++; result.Messages.Add($"Plot {plot.PlotNumber}: position must be between 0 and 1."); continue; }

            plot.LayoutX = pos.LayoutX; plot.LayoutY = pos.LayoutY;
            plot.LayoutW = InUnit(pos.LayoutW) && pos.LayoutW > 0 ? pos.LayoutW : null;
            plot.LayoutH = InUnit(pos.LayoutH) && pos.LayoutH > 0 ? pos.LayoutH : null;
            plot.UpdatedAt = DateTime.UtcNow;
            touched.Add(plot.Id);
            result.Saved++;
        }

        if (request.ClearUnlisted)
        {
            foreach (var p in plots.Where(p => !touched.Contains(p.Id) && p.LayoutX != null))
            {
                p.LayoutX = null; p.LayoutY = null; p.LayoutW = null; p.LayoutH = null;
                result.Cleared++;
            }
        }
        await db.SaveChangesAsync(ct);
        return result;
    }
}
