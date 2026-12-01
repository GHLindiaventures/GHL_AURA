using System.Text;
using backend.Configuration;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.Tokens;

namespace backend.Extensions;

public static class AuthenticationExtensions
{
    public static IServiceCollection AddJwtAuthentication(this IServiceCollection services, IConfiguration configuration, IHostEnvironment? environment = null)
    {
        var jwtSettings = configuration.GetSection(JwtSettings.SectionName).Get<JwtSettings>() 
                          ?? throw new InvalidOperationException("JwtSettings section is missing in configuration.");

        if (string.IsNullOrWhiteSpace(jwtSettings.SecretKey) || jwtSettings.SecretKey.Length < 32)
        {
            throw new InvalidOperationException("JwtSettings:SecretKey must be at least 32 characters long. Set it via the JwtSettings__SecretKey environment variable or a backend/.env file.");
        }

        var key = Encoding.UTF8.GetBytes(jwtSettings.SecretKey);

        services.AddAuthentication(options =>
        {
            options.DefaultAuthenticateScheme = JwtBearerDefaults.AuthenticationScheme;
            options.DefaultChallengeScheme = JwtBearerDefaults.AuthenticationScheme;
        })
        .AddJwtBearer(options =>
        {
            var issuer = string.IsNullOrWhiteSpace(jwtSettings.Issuer) ? "NexusSalesApi" : jwtSettings.Issuer;
            var audience = string.IsNullOrWhiteSpace(jwtSettings.Audience) ? "NexusSalesClient" : jwtSettings.Audience;

            // HTTPS metadata is only relaxed for local Development.
            options.RequireHttpsMetadata = !(environment?.IsDevelopment() ?? false);
            options.SaveToken = true;
            options.TokenValidationParameters = new TokenValidationParameters
            {
                ValidateIssuerSigningKey = true,
                IssuerSigningKey = new SymmetricSecurityKey(key),
                ValidateIssuer = true,
                ValidIssuer = issuer,
                ValidateAudience = true,
                ValidAudience = audience,
                ValidateLifetime = true,
                ClockSkew = TimeSpan.Zero
            };
            options.Events = new JwtBearerEvents
            {
                OnMessageReceived = context =>
                {
                    var accessToken = context.Request.Query["access_token"];
                    var path = context.HttpContext.Request.Path;
                    if (!string.IsNullOrEmpty(accessToken) && path.StartsWithSegments("/hubs"))
                    {
                        context.Token = accessToken;
                    }
                    return Task.CompletedTask;
                },
                OnTokenValidated = async context =>
                {
                    var userIdClaim = context.Principal?.FindFirst(System.Security.Claims.ClaimTypes.NameIdentifier)?.Value
                                      ?? context.Principal?.FindFirst("sub")?.Value
                                      ?? context.Principal?.FindFirst("userId")?.Value;

                    if (!string.IsNullOrEmpty(userIdClaim) && int.TryParse(userIdClaim, out var userId))
                    {
                        var dbContext = context.HttpContext.RequestServices.GetRequiredService<backend.Data.ApplicationDbContext>();
                        var user = await Microsoft.EntityFrameworkCore.EntityFrameworkQueryableExtensions.FirstOrDefaultAsync(
                            dbContext.Users.AsNoTracking()
                                .Include(u => u.Role)
                                .Include(u => u.Company),
                            u => u.Id == userId);

                        if (user == null || user.Status != backend.Models.Enums.UserStatus.Active)
                        {
                            context.Fail("Your account has been suspended or is inactive.");
                            return;
                        }

                        // Enforce Tenant Suspension: Non-super-admins cannot access if tenant is suspended
                        var roleCode = context.Principal?.FindFirst(System.Security.Claims.ClaimTypes.Role)?.Value?.ToLowerInvariant();
                        var isSuperAdminToken = context.Principal?.Claims.Any(c =>
                            c.Type == System.Security.Claims.ClaimTypes.Role && string.Equals(c.Value, "super_admin", StringComparison.OrdinalIgnoreCase)) == true;

                        // Tenant isolation choke point: every non-super-admin token must carry a company claim that
                        // matches the user's CURRENT company. Downstream "if (companyId.HasValue)" filters therefore
                        // can never be skipped, and a token minted before a user moved company stops working.
                        if (!isSuperAdminToken)
                        {
                            var companyClaim = context.Principal?.FindFirst("company_id")?.Value;
                            if (!user.CompanyId.HasValue
                                || !int.TryParse(companyClaim, out var claimedCompanyId)
                                || claimedCompanyId != user.CompanyId.Value)
                            {
                                context.Fail("Your session is not linked to a valid company. Please sign in again.");
                                return;
                            }
                        }
                        else if (!string.Equals(user.Role?.Code, "super_admin", StringComparison.OrdinalIgnoreCase))
                        {
                            // A super_admin claim on a user whose role is no longer super_admin (demoted after sign-in).
                            context.Fail("Your role has changed. Please sign in again.");
                            return;
                        }
                        if (user.CompanyId.HasValue && roleCode != "super_admin")
                        {
                            var tenant = user.Company;
                            if (tenant == null || !tenant.IsActive || tenant.Status == "Suspended")
                            {
                                context.Fail("Your organization account has been suspended or is inactive.");
                                return;
                            }
                        }

                        // Enforce Session Revocation: Check if this specific JWT Jti token was revoked (lean projection)
                        // Every token must map to an active session row (login, MFA and impersonation all create
                        // one), so any token can be revoked: logout, "sign out everywhere", password reset, admin kill.
                        var jti = context.Principal?.FindFirst(System.IdentityModel.Tokens.Jwt.JwtRegisteredClaimNames.Jti)?.Value;
                        if (string.IsNullOrEmpty(jti))
                        {
                            context.Fail("Invalid session. Please sign in again.");
                            return;
                        }

                        var session = await Microsoft.EntityFrameworkCore.EntityFrameworkQueryableExtensions.FirstOrDefaultAsync(
                            dbContext.UserSessions.AsNoTracking()
                                .Where(s => s.TokenId == jti && s.UserId == userId)
                                .Select(s => new { s.IsActive, s.RevokedAt, s.LastActivityAt }));

                        if (session == null || !session.IsActive || session.RevokedAt.HasValue)
                        {
                            context.Fail("This session has been revoked. Please sign in again.");
                            return;
                        }

                        // Idle timeout (Super Admin > Global Configuration > Session timeout).
                        var policy = context.HttpContext.RequestServices.GetRequiredService<backend.Services.Interfaces.ISecurityPolicyProvider>();
                        var idleMinutes = (await policy.GetAsync(context.HttpContext.RequestAborted)).SessionTimeoutMinutes;
                        if (idleMinutes > 0 && session.LastActivityAt < DateTime.UtcNow.AddMinutes(-idleMinutes))
                        {
                            await Microsoft.EntityFrameworkCore.RelationalQueryableExtensions.ExecuteUpdateAsync(
                                dbContext.UserSessions.Where(s => s.TokenId == jti),
                                set => set.SetProperty(s => s.IsActive, false)
                                          .SetProperty(s => s.RevokedAt, DateTime.UtcNow)
                                          .SetProperty(s => s.RevokedReason, "Idle timeout"));
                            context.Fail("Your session expired after a period of inactivity. Please sign in again.");
                            return;
                        }

                        // Touch LastActivityAt at most once a minute to keep write load low.
                        if (session.LastActivityAt < DateTime.UtcNow.AddMinutes(-1))
                        {
                            await Microsoft.EntityFrameworkCore.RelationalQueryableExtensions.ExecuteUpdateAsync(
                                dbContext.UserSessions.Where(s => s.TokenId == jti),
                                set => set.SetProperty(s => s.LastActivityAt, DateTime.UtcNow));
                        }

                        // Zero out sensitive credentials before caching in request scope
                        user.PasswordHash = string.Empty;
                        user.TwoFactorSecret = null;
                        user.TwoFactorRecoveryCodesJson = null;

                        // Store verified user for downstream reuse within this single HTTP request
                        context.HttpContext.Items["ValidatedCurrentUser"] = user;
                    }
                }
            };
        });

        return services;
    }
}
