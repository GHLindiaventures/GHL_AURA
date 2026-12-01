using backend.DTOs.Common;
using backend.Models.Entities;
using backend.Services.Interfaces;

namespace backend.Middleware;

/// <summary>
/// Server-side enforcement of account requirements that used to exist only as flags in the login response:
///  - MustChangePassword (temporary password issued by an admin / forced reset)
///  - MFA enrolment (always for platform super admins; for everyone when Global Configuration "Enforce MFA" is on)
/// While a requirement is open, only the endpoints needed to satisfy it (and sign out) are reachable.
/// Other API calls get 403 with header X-Account-Action: change_password | enroll_mfa.
/// </summary>
public class AccountGateMiddleware
{
    private static readonly string[] AlwaysAllowedPrefixes =
    {
        "/api/auth/logout",
        "/api/auth/me",
        "/api/auth/change-password",
        "/api/auth/mfa/",
        "/api/announcements/active",
        "/hubs/",
        "/health"
    };

    private readonly RequestDelegate _next;

    public AccountGateMiddleware(RequestDelegate next) => _next = next;

    public async Task InvokeAsync(HttpContext context, ISecurityPolicyProvider policyProvider)
    {
        if (context.Items.TryGetValue("ValidatedCurrentUser", out var obj) && obj is User user
            && context.GetEndpoint()?.Metadata.GetMetadata<Microsoft.AspNetCore.Authorization.IAllowAnonymous>() == null
            && !IsAllowed(context.Request.Path))
        {
            var policy = await policyProvider.GetAsync(context.RequestAborted);
            var action = RequiredAction(user, policy);
            if (action != null)
            {
                context.Response.StatusCode = StatusCodes.Status403Forbidden;
                context.Response.Headers["X-Account-Action"] = action;
                context.Response.Headers["Access-Control-Expose-Headers"] = "X-Account-Action";
                var message = action == "change_password"
                    ? "You must change your password before continuing."
                    : "You must set up two-factor authentication before continuing.";
                await context.Response.WriteAsJsonAsync(ApiResponse<object>.FailureResult(message, new List<string> { action }));
                return;
            }
        }

        await _next(context);
    }

    /// <summary>The first open requirement for this user, or null.</summary>
    public static string? RequiredAction(User user, SecurityPolicy policy)
    {
        if (user.MustChangePassword) return "change_password";
        if (MustEnrollMfa(user, policy)) return "enroll_mfa";
        return null;
    }

    /// <summary>Platform super admins (role id 1) always need MFA; everyone does when the platform enforces it.</summary>
    public static bool MustEnrollMfa(User user, SecurityPolicy policy) =>
        !user.IsTwoFactorEnabled && (user.RoleId == 1 || policy.EnforceMfa);

    private static bool IsAllowed(PathString path)
    {
        var value = path.Value ?? string.Empty;
        foreach (var prefix in AlwaysAllowedPrefixes)
        {
            if (value.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) return true;
        }
        // Non-API paths (static files, SPA) are not gated here.
        return !value.StartsWith("/api/", StringComparison.OrdinalIgnoreCase);
    }
}
