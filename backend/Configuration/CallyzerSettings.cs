namespace backend.Configuration;

/// <summary>
/// Callyzer settings. Callyzer is an Android app on the reps' own phones that syncs their SIM calls
/// (and recordings) to callyzer.co; we pull those calls into call_records so they show in the app
/// next to Twilio calls.
///
/// Keys (environment / User Secrets, never committed):
///   Callyzer__Enabled          true to accept webhooks and run the periodic sync
///   Callyzer__CompanyId        tenant id the Callyzer account belongs to (GHL = 1)
///   Callyzer__BaseUrl          sandbox https://sandbox.api.callyzer.co/api/v2.3/ or
///                              production https://api1.callyzer.co/api/v2.3/
///   Callyzer__ApiToken         token from Callyzer: Connectors > API &amp; Webhook > API Config
///   Callyzer__WebhookToken     long random string; the webhook URL given to Callyzer is
///                              {public backend}/api/integrations/callyzer/webhook/{WebhookToken}
///   Callyzer__SyncIntervalMinutes  0 = off; otherwise re-pulls the last few hours every N minutes
///                              so calls missed by the webhook still arrive
/// </summary>
public class CallyzerSettings
{
    public const string SectionName = "Callyzer";

    public bool Enabled { get; set; }
    public int CompanyId { get; set; } = 1;
    public string BaseUrl { get; set; } = "https://sandbox.api.callyzer.co/api/v2.3/";
    public string ApiToken { get; set; } = string.Empty;
    public string WebhookToken { get; set; } = string.Empty;
    public int SyncIntervalMinutes { get; set; }

    /// <summary>How far back each periodic sync looks.</summary>
    public int SyncLookbackHours { get; set; } = 6;

    /// <summary>Time zone Callyzer reports call_date / call_time in (the account's time zone).</summary>
    public string TimeZone { get; set; } = "Asia/Kolkata";

    public bool HasApi => Enabled && !string.IsNullOrWhiteSpace(ApiToken) && !string.IsNullOrWhiteSpace(BaseUrl);
}
