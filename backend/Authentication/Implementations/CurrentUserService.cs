using System.Security.Claims;
using backend.Authentication.Interfaces;

namespace backend.Authentication.Implementations;

public class CurrentUserService : ICurrentUserService
{
    private readonly IHttpContextAccessor _httpContextAccessor;

    public CurrentUserService(IHttpContextAccessor httpContextAccessor)
    {
        _httpContextAccessor = httpContextAccessor;
    }

    private ClaimsPrincipal? User => _httpContextAccessor.HttpContext?.User;

    public bool IsAuthenticated => User?.Identity?.IsAuthenticated ?? false;

    public int? UserId
    {
        get
        {
            var idClaim = User?.FindFirst(ClaimTypes.NameIdentifier)?.Value
                          ?? User?.FindFirst("sub")?.Value;
            return int.TryParse(idClaim, out var id) ? id : null;
        }
    }

    public int? CompanyId
    {
        get
        {
            var compClaim = User?.FindFirst("company_id")?.Value;
            return int.TryParse(compClaim, out var id) ? id : null;
        }
    }

    public int RequireCompanyId(int superAdminFallback = 1)
    {
        if (CompanyId is int id && id > 0) return id;
        if (string.Equals(Role, "super_admin", StringComparison.OrdinalIgnoreCase)) return superAdminFallback;
        throw new backend.Middleware.ForbiddenAccessException("Your account is not linked to a company.");
    }

    public string? Role => User?.FindFirst(ClaimTypes.Role)?.Value;

    public string? Email => User?.FindFirst(ClaimTypes.Email)?.Value;

    public string? Name => User?.FindFirst(ClaimTypes.Name)?.Value ?? User?.FindFirst("name")?.Value;

    public backend.Models.Entities.User? ValidatedUser
    {
        get
        {
            if (_httpContextAccessor.HttpContext?.Items.TryGetValue("ValidatedCurrentUser", out var obj) == true && obj is backend.Models.Entities.User u)
            {
                return u;
            }
            return null;
        }
    }
}
