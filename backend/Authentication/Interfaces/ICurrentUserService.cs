namespace backend.Authentication.Interfaces;

public interface ICurrentUserService
{
    int? UserId { get; }
    int? CompanyId { get; }
    string? Role { get; }
    string? Email { get; }
    string? Name { get; }
    bool IsAuthenticated { get; }
    backend.Models.Entities.User? ValidatedUser { get; }

    /// <summary>
    /// Tenant id for data scoping. Fails closed (403) when a non-super-admin token has no company claim;
    /// super admins get <paramref name="superAdminFallback"/>.
    /// </summary>
    int RequireCompanyId(int superAdminFallback = 1);
}
