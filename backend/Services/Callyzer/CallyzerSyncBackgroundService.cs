using backend.Configuration;
using Microsoft.Extensions.Options;

namespace backend.Services.Callyzer;

/// <summary>
/// Safety net for the webhook: every Callyzer__SyncIntervalMinutes it pulls the last
/// Callyzer__SyncLookbackHours of calls from the history API and stores any that are missing
/// (webhook down, server restarted, phone synced late). Off when the interval is 0.
/// </summary>
public class CallyzerSyncBackgroundService : BackgroundService
{
    private readonly IServiceScopeFactory _scopes;
    private readonly IOptionsMonitor<CallyzerSettings> _settings;
    private readonly ILogger<CallyzerSyncBackgroundService> _logger;

    public CallyzerSyncBackgroundService(IServiceScopeFactory scopes, IOptionsMonitor<CallyzerSettings> settings, ILogger<CallyzerSyncBackgroundService> logger)
    {
        _scopes = scopes;
        _settings = settings;
        _logger = logger;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        // Let the app finish starting (and the schema updates run) first.
        try { await Task.Delay(TimeSpan.FromMinutes(1), stoppingToken); } catch (OperationCanceledException) { return; }

        while (!stoppingToken.IsCancellationRequested)
        {
            var s = _settings.CurrentValue;
            var interval = s.SyncIntervalMinutes;
            if (interval > 0 && s.HasApi)
            {
                try
                {
                    using var scope = _scopes.CreateScope();
                    var api = scope.ServiceProvider.GetRequiredService<CallyzerApiClient>();
                    var ingest = scope.ServiceProvider.GetRequiredService<CallyzerIngestionService>();
                    var to = DateTime.UtcNow;
                    var from = to.AddHours(-Math.Clamp(s.SyncLookbackHours, 1, 72));
                    var calls = await api.FetchHistoryAsync(from, to, stoppingToken);
                    var result = await ingest.IngestAsync(calls, stoppingToken);
                    if (result.Created > 0 || result.Updated > 0)
                        _logger.LogInformation("Callyzer sync: {Created} new, {Updated} updated, {NoRep} without a matching rep", result.Created, result.Updated, result.SkippedNoRep);
                }
                catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { return; }
                catch (Exception ex)
                {
                    _logger.LogWarning(ex, "Callyzer periodic sync failed; will retry next interval");
                }
            }

            try { await Task.Delay(TimeSpan.FromMinutes(Math.Max(interval, 5)), stoppingToken); }
            catch (OperationCanceledException) { return; }
        }
    }
}
