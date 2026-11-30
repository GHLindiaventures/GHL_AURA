namespace backend.DTOs.Messaging;

public class SendMessageDto
{
    public string To { get; set; } = string.Empty;
    public string Body { get; set; } = string.Empty;
    /// <summary>sms | whatsapp</summary>
    public string Channel { get; set; } = "sms";
    public int? LeadId { get; set; }
    public int? CustomerId { get; set; }
    /// <summary>Twilio call SID of a call this user just made; lets them message the number they called when it is not a saved lead / customer.</summary>
    public string? CallSid { get; set; }
}

public class MessageLogDto
{
    public int Id { get; set; }
    public string Channel { get; set; } = string.Empty;
    public string ToNumber { get; set; } = string.Empty;
    public string Body { get; set; } = string.Empty;
    public string Status { get; set; } = string.Empty;
    public string? ErrorMessage { get; set; }
    public int? LeadId { get; set; }
    public int? CustomerId { get; set; }
    public string? SentByName { get; set; }
    public DateTime CreatedAt { get; set; }
}

public class MessagingStatusDto
{
    public bool SmsConfigured { get; set; }
    public bool WhatsAppConfigured { get; set; }
    /// <summary>WhatsApp runs on Twilio's shared sandbox number: each recipient must send the join code first.</summary>
    public bool WhatsAppSandbox { get; set; }
}
