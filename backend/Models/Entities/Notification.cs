namespace backend.Models.Entities;

public class Notification
{
    public int Id { get; set; }
    public int CompanyId { get; set; }
    public int UserId { get; set; }
    public string Title { get; set; } = string.Empty;
    public string Message { get; set; } = string.Empty;
    public string Type { get; set; } = "info";
    public string Priority { get; set; } = "normal";
    public string? Link { get; set; }
    public string? SenderName { get; set; }
    public string? BroadcastId { get; set; }
    public string? TargetLabel { get; set; }
    public bool IsRead { get; set; }
    public int? LeadId { get; set; }
    public Lead? Lead { get; set; }
    public int? CustomerId { get; set; }
    public Customer? Customer { get; set; }
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}
