using System.Text.Json;
using backend.Authentication.Interfaces;
using backend.Data;
using backend.DTOs.Common;
using backend.Models.Entities;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace backend.Controllers;

public sealed class CompanyCallPolicyDto
{
    public bool AllowSalesExecutiveDecline { get; set; } = true;
    public bool AllowIrmDecline { get; set; } = true;
}

[ApiController]
[Route("api/company/call-policy")]
[Authorize]
public class CompanyCallPolicyController : ControllerBase
{
    private readonly ApplicationDbContext _db;
    private readonly ICurrentUserService _currentUser;

    public CompanyCallPolicyController(ApplicationDbContext db, ICurrentUserService currentUser)
    {
        _db = db;
        _currentUser = currentUser;
    }

    private string KeyFor(int companyId) => $"company_call_policy_{companyId}";

    [HttpGet]
    public async Task<ActionResult<ApiResponse<CompanyCallPolicyDto>>> Get(CancellationToken ct = default)
    {
        var companyId = _currentUser.CompanyId ?? 0;
        if (companyId <= 0)
        {
            return Ok(ApiResponse<CompanyCallPolicyDto>.SuccessResult(new CompanyCallPolicyDto()));
        }

        var row = await _db.PlatformSettings.AsNoTracking()
            .FirstOrDefaultAsync(s => s.Key == KeyFor(companyId), ct);

        if (row == null || string.IsNullOrWhiteSpace(row.Value))
        {
            return Ok(ApiResponse<CompanyCallPolicyDto>.SuccessResult(new CompanyCallPolicyDto()));
        }

        try
        {
            var policy = JsonSerializer.Deserialize<CompanyCallPolicyDto>(row.Value,
                new JsonSerializerOptions { PropertyNameCaseInsensitive = true }) ?? new CompanyCallPolicyDto();
            return Ok(ApiResponse<CompanyCallPolicyDto>.SuccessResult(policy));
        }
        catch
        {
            return Ok(ApiResponse<CompanyCallPolicyDto>.SuccessResult(new CompanyCallPolicyDto()));
        }
    }

    [HttpPut]
    [Authorize(Roles = "company_admin,super_admin,admin")]
    public async Task<ActionResult<ApiResponse<CompanyCallPolicyDto>>> Update(
        [FromBody] CompanyCallPolicyDto dto,
        CancellationToken ct = default)
    {
        var companyId = _currentUser.RequireCompanyId();
        var key = KeyFor(companyId);

        var normalized = new CompanyCallPolicyDto
        {
            AllowSalesExecutiveDecline = dto.AllowSalesExecutiveDecline,
            AllowIrmDecline = dto.AllowIrmDecline
        };
        var json = JsonSerializer.Serialize(normalized);

        var row = await _db.PlatformSettings.FirstOrDefaultAsync(s => s.Key == key, ct);
        if (row == null)
        {
            _db.PlatformSettings.Add(new PlatformSetting
            {
                Key = key,
                Value = json,
                Description = $"Call decline policy for company {companyId}",
                UpdatedAt = DateTime.UtcNow,
                UpdatedBy = _currentUser.Email ?? "Admin"
            });
        }
        else
        {
            row.Value = json;
            row.UpdatedAt = DateTime.UtcNow;
            row.UpdatedBy = _currentUser.Email ?? "Admin";
        }

        await _db.SaveChangesAsync(ct);
        return Ok(ApiResponse<CompanyCallPolicyDto>.SuccessResult(normalized, "Call policy updated."));
    }
}
