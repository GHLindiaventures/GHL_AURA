namespace backend.DTOs.Notifications;

public class NotificationDto
{
    public int Id { get; init; }
    public string Title { get; init; } = string.Empty;
    public string Message { get; init; } = string.Empty;
    public string Type { get; init; } = string.Empty;
    public string Priority { get; init; } = "normal";
    public string? Link { get; init; }
    public string? SenderName { get; init; }
    public bool IsRead { get; init; }
    public DateTime CreatedAt { get; init; }
}

public class BroadcastNotificationRequestDto
{
    public string Title { get; set; } = string.Empty;
    public string Message { get; set; } = string.Empty;
    public string Type { get; set; } = "alert";
    public string Priority { get; set; } = "normal";
    public string? Link { get; set; }
    public string Target { get; set; } = "all";
}

public class BroadcastNotificationResultDto
{
    public string BroadcastId { get; init; } = string.Empty;
    public int Recipients { get; init; }
}

public class SentBroadcastDto
{
    public string BroadcastId { get; init; } = string.Empty;
    public string Title { get; init; } = string.Empty;
    public string Message { get; init; } = string.Empty;
    public string Type { get; init; } = string.Empty;
    public string Priority { get; init; } = "normal";
    public string? Link { get; init; }
    public string Target { get; init; } = string.Empty;
    public int Recipients { get; init; }
    public DateTime CreatedAt { get; init; }
}
