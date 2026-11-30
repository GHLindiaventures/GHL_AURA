using System.Security.Claims;

namespace backend.Extensions;

public static class ClaimsPrincipalExtensions
{
    public static int GetUserId(this ClaimsPrincipal principal)
    {
        var idClaim = principal.FindFirst(ClaimTypes.NameIdentifier)?.Value
                      ?? principal.FindFirst("sub")?.Value;

        return int.TryParse(idClaim, out var id) ? id : 0;
    }

    /// <summary>
    /// The caller's tenant id. Fails closed: a non-super-admin token without a company claim is rejected with 403
    /// instead of silently being scoped to a default tenant. Super admins (no company claim by design) get
    /// <paramref name="fallbackCompanyId"/>, which preserves the platform-console behaviour.
    /// </summary>
    public static int GetCompanyId(this ClaimsPrincipal principal, int fallbackCompanyId = 1)
    {
        var companyClaim = principal.FindFirst("company_id")?.Value;
        if (int.TryParse(companyClaim, out var id) && id > 0) return id;
        if (principal.IsSuperAdmin()) return fallbackCompanyId;
        throw new backend.Middleware.ForbiddenAccessException("Your account is not linked to a company.");
    }

    public static string GetUserRole(this ClaimsPrincipal principal)
    {
        return principal.FindFirst(ClaimTypes.Role)?.Value ?? string.Empty;
    }

    public static string GetUserName(this ClaimsPrincipal principal)
    {
        return principal.FindFirst(ClaimTypes.Name)?.Value
               ?? principal.FindFirst("name")?.Value
               ?? string.Empty;
    }

    public static string GetUserEmail(this ClaimsPrincipal principal)
    {
        return principal.FindFirst(ClaimTypes.Email)?.Value
               ?? principal.FindFirst("email")?.Value
               ?? string.Empty;
    }

    public static bool IsSuperAdmin(this ClaimsPrincipal principal)
    {
        var role = (principal.FindFirst(ClaimTypes.Role)?.Value
                    ?? principal.FindFirst("role")?.Value
                    ?? string.Empty).ToLowerInvariant();
        return role == "super_admin";
    }

    public static bool IsCompanyAdmin(this ClaimsPrincipal principal)
    {
        var role = (principal.FindFirst(ClaimTypes.Role)?.Value
                    ?? principal.FindFirst("role")?.Value
                    ?? string.Empty).ToLowerInvariant();
        return role == "admin" || role == "company_admin" || role == "super_admin";
    }

    public static bool IsGhlAdmin(this ClaimsPrincipal principal)
    {
        var role = (principal.FindFirst(ClaimTypes.Role)?.Value
                    ?? principal.FindFirst("role")?.Value
                    ?? string.Empty).ToLowerInvariant();

        return role == "admin" || role == "ghl_admin" || role == "company_admin" || role == "super_admin";
    }
}
