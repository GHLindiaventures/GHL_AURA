namespace backend.Services.Interfaces;

/// <summary>
/// Effective platform security policy: Super Admin &gt; Global Configuration, falling back to appsettings.
/// Values are cached briefly; <see cref="Invalidate"/> is called when the configuration is saved.
/// </summary>
public interface ISecurityPolicyProvider
{
    Task<SecurityPolicy> GetAsync(CancellationToken ct = default);

    /// <summary>Synchronous read for code paths that cannot await (token minting). Uses the same cache.</summary>
    SecurityPolicy Get();

    void Invalidate();
}

public sealed record SecurityPolicy(
    int SessionTimeoutMinutes,
    int TokenExpirationMinutes,
    int MaxUploadSizeMb,
    bool EnforceMfa,
    int PasswordMinLength,
    int RecordingRetentionDays)
{
    public long MaxUploadBytes => (long)MaxUploadSizeMb * 1024 * 1024;
}
