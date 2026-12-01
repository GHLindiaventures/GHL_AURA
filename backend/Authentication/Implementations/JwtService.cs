using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using System.Text;
using backend.Authentication.Interfaces;
using backend.Configuration;
using backend.Models.Entities;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.Tokens;

namespace backend.Authentication.Implementations;

public class JwtService : IJwtService
{
    private readonly JwtSettings _jwtSettings;
    private readonly backend.Services.Interfaces.ISecurityPolicyProvider _policy;

    public JwtService(IOptions<JwtSettings> jwtOptions, backend.Services.Interfaces.ISecurityPolicyProvider policy)
    {
        _jwtSettings = jwtOptions.Value;
        _policy = policy;
    }

    public string GenerateToken(User user)
    {
        return GenerateTokenWithDetails(user).Token;
    }

    public (string Token, string Jti, DateTime ExpiresAt) GenerateTokenWithDetails(User user, TimeSpan? lifetime = null)
    {
        var tokenHandler = new JwtSecurityTokenHandler();
        var key = Encoding.UTF8.GetBytes(_jwtSettings.SecretKey);
        var jti = Guid.NewGuid().ToString();

        var claims = new List<Claim>
        {
            new(JwtRegisteredClaimNames.Sub, user.Id.ToString()),
            new(JwtRegisteredClaimNames.Email, user.Email),
            new(JwtRegisteredClaimNames.Jti, jti),
            new(ClaimTypes.NameIdentifier, user.Id.ToString()),
            new(ClaimTypes.Name, user.Name),
            new(ClaimTypes.Email, user.Email),
            new("userId", user.Id.ToString()),
            new("must_change_password", user.MustChangePassword.ToString().ToLowerInvariant())
        };

        // Role claims. Data-scoping code reads the FIRST role claim, so for custom roles the most restrictive
        // built-in capability role must come first (sales_executive > irm > company_admin); otherwise a custom
        // "leads.*" role would be treated as unscoped and see every agent's records. The custom role code is
        // still emitted (last) so [Authorize(Roles=...)] and permission checks keep working.
        var capabilityRoles = new List<string>();
        if (user.Role is { IsSystemRole: false, Permissions.Count: > 0 })
        {
            var perms = user.Role.Permissions;
            if (perms.Any(p => p.StartsWith("leads.") || p.StartsWith("calls.") || p.StartsWith("consultations.") || p.StartsWith("reports.") || p.StartsWith("customers.")))
                capabilityRoles.Add("sales_executive");
            if (perms.Any(p => p.StartsWith("investors.") || p.StartsWith("opportunities.") || p.StartsWith("kyc.") || p.StartsWith("deals.")))
                capabilityRoles.Add("irm");
            if (perms.Any(p => p.StartsWith("users.") || p.StartsWith("companies.") || p.StartsWith("audit.")))
                capabilityRoles.Add("company_admin");
        }
        foreach (var capability in capabilityRoles)
        {
            claims.Add(new Claim(ClaimTypes.Role, capability));
        }
        claims.Add(new Claim(ClaimTypes.Role, user.Role!.Code));

        if (user.CompanyId.HasValue)
        {
            claims.Add(new Claim("company_id", user.CompanyId.Value.ToString()));
            claims.Add(new Claim("companyId", user.CompanyId.Value.ToString()));
        }

        if (user.Role?.Permissions != null)
        {
            foreach (var perm in user.Role.Permissions)
            {
                claims.Add(new Claim("permission", perm));
            }
        }

        if (!string.IsNullOrEmpty(user.Company?.Slug))
        {
            claims.Add(new Claim("company_slug", user.Company.Slug));
        }

        // Lifetime: Super Admin > Global Configuration > Token expiration (falls back to JwtSettings:ExpirationMinutes).
        var expiresAt = DateTime.UtcNow.Add(lifetime ?? TimeSpan.FromMinutes(_policy.Get().TokenExpirationMinutes));
        var issuer = string.IsNullOrWhiteSpace(_jwtSettings.Issuer) ? "NexusSalesApi" : _jwtSettings.Issuer;
        var audience = string.IsNullOrWhiteSpace(_jwtSettings.Audience) ? "NexusSalesClient" : _jwtSettings.Audience;

        var tokenDescriptor = new SecurityTokenDescriptor
        {
            Subject = new ClaimsIdentity(claims),
            Expires = expiresAt,
            Issuer = issuer,
            Audience = audience,
            SigningCredentials = new SigningCredentials(new SymmetricSecurityKey(key), SecurityAlgorithms.HmacSha256Signature)
        };

        var token = tokenHandler.CreateToken(tokenDescriptor);
        return (tokenHandler.WriteToken(token), jti, expiresAt);
    }
}
