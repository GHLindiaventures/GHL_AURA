using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace backend.Models.Entities;

public class CallRecord
{
    public int Id { get; set; }

    public int CompanyId { get; set; }
    public Tenant? Company { get; set; }

    public int AgentId { get; set; }
    public User? Agent { get; set; }

    public string ContactName { get; set; } = string.Empty;
    public string ContactPhone { get; set; } = string.Empty;
    public string Direction { get; set; } = "outbound"; // "inbound" | "outbound"
    public int Duration { get; set; } // seconds

    [NotMapped]
    public int DurationSeconds
    {
        get => Duration;
        set => Duration = value;
    }

    public string Disposition { get; set; } = string.Empty;
    public string? Notes { get; set; } = string.Empty;

    [MaxLength(50)]
    public string? CallModule { get; set; }

    [MaxLength(50)]
    public string? LeadStatusAtCall { get; set; }

    public string? Reason { get; set; }

    /// <summary>
    /// Twilio Call SID (CAxxxx) assigned by Twilio when a real call is placed.
    /// Null for legacy records or calls that never connected to Twilio.
    /// </summary>
    [MaxLength(64)]
    public string? TwilioCallSid { get; set; }

    /// <summary>
    /// Where the call came from: null = placed/logged in the app (Twilio), "callyzer" = a SIM call on the
    /// rep's own phone, synced from Callyzer.
    /// </summary>
    [MaxLength(20)]
    public string? Provider { get; set; }

    /// <summary>The provider's own id for the call (Callyzer call log id). Unique per company + provider.</summary>
    [MaxLength(128)]
    public string? ExternalCallId { get; set; }

    /// <summary>
    /// Twilio: "recording:{RecordingSid}". Callyzer: the https recording URL on callyzer.co.
    /// Either way the browser plays it through /api/voice/recordings/{callRecordId}, never directly.
    /// Persisted to the database (was previously [NotMapped]).
    /// </summary>
    [MaxLength(512)]
    public string? RecordingUrl { get; set; }

    /// <summary>
    /// Call transcript text (populated by post-call processing or Twilio Intelligence).
    /// Persisted to the database (was previously [NotMapped]).
    /// </summary>
    public string? Transcript { get; set; }

    public int? LeadId { get; set; }
    public int? CustomerId { get; set; }

    public DateTime Timestamp { get; set; } = DateTime.UtcNow;

    [NotMapped]
    public DateTime StartedAt
    {
        get => Timestamp;
        set => Timestamp = value;
    }

    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}
