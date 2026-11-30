namespace backend.DTOs.SuperAdmin;

public class MaintenanceModeDto
{
    public bool Enabled { get; set; }
    public string Message { get; set; } = "Platform under scheduled maintenance.";
    /// <summary>
    /// Secret for the X-Maintenance-Bypass login header. Empty means bypass is disabled.
    /// The legacy seeded value <see cref="LegacyDefaultBypassSecret"/> is treated as disabled too.
    /// </summary>
    public string BypassSecret { get; set; } = string.Empty;

    /// <summary>Publicly known default that older deployments seeded; never accepted as a bypass.</summary>
    public const string LegacyDefaultBypassSecret = "nexus-admin-2026";

    public static bool IsUsableBypassSecret(string? secret) =>
        !string.IsNullOrWhiteSpace(secret) && secret != LegacyDefaultBypassSecret;
    public DateTime? StartTime { get; set; }
    public DateTime? EndTime { get; set; }
}

public class UpdateMaintenanceModeRequestDto
{
    public bool Enabled { get; set; }
    public string? Message { get; set; }
    public string? BypassSecret { get; set; }
    public DateTime? StartTime { get; set; }
    public DateTime? EndTime { get; set; }
}
