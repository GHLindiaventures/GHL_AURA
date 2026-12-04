using backend.Data;
using backend.Hubs;
using backend.DTOs.Notifications;
using backend.Services.Interfaces;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;

namespace backend.Services.BackgroundJobs;

/// <summary>
/// Every 30 minutes: tells the responsible IRM / sales agent about KYC records and leads that have been waiting too long.
/// Thresholds come from configuration (Reminders:KycPendingDays, Reminders:LeadIdleDays, Reminders:RepeatDays, Reminders:Enabled).
/// </summary>
public class PendingWorkReminderService : BackgroundService
{
    private static readonly TimeSpan Interval = TimeSpan.FromMinutes(30);
    private static readonly TimeSpan StartupDelay = TimeSpan.FromMinutes(1);

    private readonly IServiceScopeFactory _scopeFactory;
    private readonly IConfiguration _config;
    private readonly ILogger<PendingWorkReminderService> _logger;

    public PendingWorkReminderService(IServiceScopeFactory scopeFactory, IConfiguration config, ILogger<PendingWorkReminderService> logger)
    {
        _scopeFactory = scopeFactory;
        _config = config;
        _logger = logger;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!_config.GetValue("Reminders:Enabled", true))
        {
            _logger.LogInformation("PendingWorkReminderService is disabled (Reminders:Enabled=false).");
            return;
        }

        try { await Task.Delay(StartupDelay, stoppingToken); } catch (OperationCanceledException) { return; }

        while (!stoppingToken.IsCancellationRequested)
        {
            try { await RunOnceAsync(stoppingToken); }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                _logger.LogError(ex, "Error while sending pending KYC / lead reminders");
            }

            try { await Task.Delay(Interval, stoppingToken); } catch (OperationCanceledException) { return; }
        }
    }

    private async Task RunOnceAsync(CancellationToken ct)
    {
        var settings = new ReminderSettings
        {
            KycPendingDays = _config.GetValue("Reminders:KycPendingDays", 3),
            LeadIdleDays = _config.GetValue("Reminders:LeadIdleDays", 3),
            RepeatDays = _config.GetValue("Reminders:RepeatDays", 2),
        };

        await using var scope = _scopeFactory.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<ApplicationDbContext>();
        var clock = scope.ServiceProvider.GetRequiredService<ICompanyClock>();
        var hub = scope.ServiceProvider.GetService<IHubContext<PlatformHub, IPlatformHubClient>>();

        var companyIds = await db.Tenants.AsNoTracking().Where(t => t.IsActive).Select(t => t.Id).ToListAsync(ct);
        foreach (var companyId in companyIds)
        {
            try
            {
                var tz = await clock.GetTimeZoneAsync(companyId, ct);
                var created = await PendingWorkReminders.RunAsync(db, companyId, DateTime.UtcNow, tz, settings, ct);
                if (created.Count == 0) continue;
                _logger.LogInformation("Company {CompanyId}: {Count} pending KYC / lead reminder(s) sent.", companyId, created.Count);

                if (hub == null) continue;
                foreach (var n in created)
                {
                    await hub.Clients.Group($"user_{n.UserId}").NotificationReceived(new NotificationDto
                    {
                        Id = n.Id, Title = n.Title, Message = n.Message, Type = n.Type, Priority = n.Priority,
                        Link = n.Link, SenderName = n.SenderName, IsRead = false, CreatedAt = n.CreatedAt,
                    });
                }
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                _logger.LogError(ex, "Reminders failed for company {CompanyId}", companyId);
            }
        }
    }
}
