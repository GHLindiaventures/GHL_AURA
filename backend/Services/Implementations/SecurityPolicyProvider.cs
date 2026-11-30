using System.Text.Json;
using backend.Configuration;
using backend.Data;
using backend.DTOs.SuperAdmin;
using backend.Services.Interfaces;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Options;

namespace backend.Services.Implementations;

public sealed class SecurityPolicyProvider : ISecurityPolicyProvider
{
    public const string GlobalConfigKey = "global_platform_config";
    private const string CacheKey = "security_policy";
    private static readonly TimeSpan CacheFor = TimeSpan.FromSeconds(30);

    // Hard bounds so a typo in the console cannot lock everyone out or disable protections.
    private const int MinSessionTimeout = 5, MaxSessionTimeout = 24 * 60;
    private const int MinTokenMinutes = 15, MaxTokenMinutes = 24 * 60;
    private const int MinUploadMb = 1, MaxUploadMb = 100;
    private const int MinPasswordLength = 8, MaxPasswordLength = 128;

    private readonly IServiceScopeFactory _scopeFactory;
    private readonly IMemoryCache _cache;
    private readonly JwtSettings _jwt;

    public SecurityPolicyProvider(IServiceScopeFactory scopeFactory, IMemoryCache cache, IOptions<JwtSettings> jwt)
    {
        _scopeFactory = scopeFactory;
        _cache = cache;
        _jwt = jwt.Value;
    }

    public async Task<SecurityPolicy> GetAsync(CancellationToken ct = default)
    {
        if (_cache.TryGetValue(CacheKey, out SecurityPolicy? cached) && cached != null) return cached;

        using var scope = _scopeFactory.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<ApplicationDbContext>();
        var json = await db.PlatformSettings.AsNoTracking()
            .Where(s => s.Key == GlobalConfigKey)
            .Select(s => s.Value)
            .FirstOrDefaultAsync(ct);
        var retention = await db.CarrierSettings.AsNoTracking().OrderBy(c => c.Id)
            .Select(c => (int?)c.RecordingRetentionDays).FirstOrDefaultAsync(ct);
        return Store(Build(json, retention));
    }

    public SecurityPolicy Get()
    {
        if (_cache.TryGetValue(CacheKey, out SecurityPolicy? cached) && cached != null) return cached;

        using var scope = _scopeFactory.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<ApplicationDbContext>();
        var json = db.PlatformSettings.AsNoTracking()
            .Where(s => s.Key == GlobalConfigKey).Select(s => s.Value).FirstOrDefault();
        var retention = db.CarrierSettings.AsNoTracking().OrderBy(c => c.Id)
            .Select(c => (int?)c.RecordingRetentionDays).FirstOrDefault();
        return Store(Build(json, retention));
    }

    public void Invalidate() => _cache.Remove(CacheKey);

    private SecurityPolicy Store(SecurityPolicy policy)
    {
        _cache.Set(CacheKey, policy, CacheFor);
        return policy;
    }

    /// <summary>Defaults when nothing was saved: appsettings token lifetime, no idle timeout, 25 MB, MFA optional, 8 chars.</summary>
    internal SecurityPolicy Build(string? json, int? carrierRetentionDays)
    {
        GlobalConfigDto? cfg = null;
        if (!string.IsNullOrWhiteSpace(json))
        {
            try { cfg = JsonSerializer.Deserialize<GlobalConfigDto>(json, new JsonSerializerOptions { PropertyNameCaseInsensitive = true }); }
            catch (JsonException) { cfg = null; }
        }

        var defaultToken = Math.Clamp(_jwt.ExpirationMinutes > 0 ? _jwt.ExpirationMinutes : 480, MinTokenMinutes, MaxTokenMinutes);
        if (cfg == null)
        {
            return new SecurityPolicy(
                SessionTimeoutMinutes: 0, // no idle timeout until an admin sets one
                TokenExpirationMinutes: defaultToken,
                MaxUploadSizeMb: 25,
                EnforceMfa: false,
                PasswordMinLength: MinPasswordLength,
                RecordingRetentionDays: carrierRetentionDays ?? 90);
        }

        return new SecurityPolicy(
            SessionTimeoutMinutes: cfg.SessionTimeoutMinutes <= 0 ? 0 : Math.Clamp(cfg.SessionTimeoutMinutes, MinSessionTimeout, MaxSessionTimeout),
            TokenExpirationMinutes: cfg.TokenExpirationMinutes <= 0 ? defaultToken : Math.Clamp(cfg.TokenExpirationMinutes, MinTokenMinutes, MaxTokenMinutes),
            MaxUploadSizeMb: Math.Clamp(cfg.MaxUploadSizeMb <= 0 ? 25 : cfg.MaxUploadSizeMb, MinUploadMb, MaxUploadMb),
            EnforceMfa: cfg.EnforceMfa,
            PasswordMinLength: Math.Clamp(cfg.PasswordMinLength, MinPasswordLength, MaxPasswordLength),
            RecordingRetentionDays: carrierRetentionDays ?? (cfg.RecordingRetentionDays > 0 ? cfg.RecordingRetentionDays : 90));
    }
}
