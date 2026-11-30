namespace backend.Models.Entities;

/// <summary>An SMS or WhatsApp message sent to a lead / customer through Twilio.</summary>
public class MessageLog
{
    public int Id { get; set; }
    public int CompanyId { get; set; }

    /// <summary>sms | whatsapp</summary>
    public string Channel { get; set; } = "sms";
    public string ToNumber { get; set; } = string.Empty;
    public string FromNumber { get; set; } = string.Empty;
    public string Body { get; set; } = string.Empty;

    /// <summary>Twilio status when sent (queued / sent / delivered / failed ...) or "failed" if the request was refused.</summary>
    public string Status { get; set; } = "queued";
    public string? TwilioSid { get; set; }
    public string? ErrorCode { get; set; }
    public string? ErrorMessage { get; set; }

    public int? LeadId { get; set; }
    public int? CustomerId { get; set; }
    public int? SentById { get; set; }
    public string? SentByName { get; set; }
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}
