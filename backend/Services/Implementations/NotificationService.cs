using backend.Authentication.Interfaces;
using backend.Data;
using backend.DTOs.Notifications;
using backend.Hubs;
using backend.Models.Entities;
using backend.Models.Enums;
using backend.Services.Interfaces;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;

namespace backend.Services.Implementations;

public sealed class NotificationService(
    ApplicationDbContext context,
    ICurrentUserService currentUser,
    IHubContext<PlatformHub, IPlatformHubClient> hubContext) : INotificationService
{
    public async Task<IReadOnlyList<NotificationDto>> GetAsync(CancellationToken cancellationToken)
    {
        var companyId = currentUser.RequireCompanyId();
        var userId = currentUser.UserId ?? 0;
        if (userId <= 0) return Array.Empty<NotificationDto>();

        return await context.Set<Notification>().AsNoTracking()
            .Where(x => x.CompanyId == companyId && x.UserId == userId)
            .OrderByDescending(x => x.CreatedAt)
            .Take(100)
            .Select(x => new NotificationDto
            {
                Id = x.Id,
                Title = x.Title,
                Message = x.Message,
                Type = x.Type,
                Priority = x.Priority,
                Link = x.Link,
                SenderName = x.SenderName,
                IsRead = x.IsRead,
                CreatedAt = x.CreatedAt
            })
            .ToListAsync(cancellationToken);
    }

    public async Task<bool> MarkReadAsync(int id, CancellationToken cancellationToken)
    {
        var companyId = currentUser.RequireCompanyId();
        var userId = currentUser.UserId ?? 0;
        var item = await context.Set<Notification>()
            .FirstOrDefaultAsync(x => x.Id == id && x.CompanyId == companyId && x.UserId == userId, cancellationToken);
        if (item == null) return false;
        item.IsRead = true;
        await context.SaveChangesAsync(cancellationToken);
        return true;
    }

    public async Task<int> MarkAllReadAsync(CancellationToken cancellationToken)
    {
        var companyId = currentUser.RequireCompanyId();
        var userId = currentUser.UserId ?? 0;
        var items = await context.Set<Notification>()
            .Where(x => x.CompanyId == companyId && x.UserId == userId && !x.IsRead)
            .ToListAsync(cancellationToken);
        items.ForEach(x => x.IsRead = true);
        await context.SaveChangesAsync(cancellationToken);
        return items.Count;
    }

    public async Task<BroadcastNotificationResultDto> BroadcastAsync(
        BroadcastNotificationRequestDto request,
        CancellationToken cancellationToken)
    {
        var companyId = currentUser.RequireCompanyId();
        var target = (request.Target ?? "all").Trim();

        var usersQuery = context.Users.AsNoTracking()
            .Include(u => u.Role)
            .Where(u => u.CompanyId == companyId && u.Status == UserStatus.Active);

        string targetLabel;
        if (target.StartsWith("role:", StringComparison.OrdinalIgnoreCase))
        {
            var roleCode = target["role:".Length..].Trim().ToLowerInvariant();
            usersQuery = usersQuery.Where(u => u.Role != null && u.Role.Code.ToLower() == roleCode);
            targetLabel = roleCode == "irm" ? "All IRMs" : $"All {roleCode.Replace('_', ' ')}";
        }
        else if (target.StartsWith("user:", StringComparison.OrdinalIgnoreCase)
                 && int.TryParse(target["user:".Length..].Trim(), out var targetUserId))
        {
            usersQuery = usersQuery.Where(u => u.Id == targetUserId);
            targetLabel = target;
        }
        else
        {
            targetLabel = "All Company Users";
        }

        var recipients = await usersQuery.Select(u => new { u.Id, u.Name }).ToListAsync(cancellationToken);
        if (recipients.Count == 0)
        {
            return new BroadcastNotificationResultDto { BroadcastId = string.Empty, Recipients = 0 };
        }

        if (target.StartsWith("user:", StringComparison.OrdinalIgnoreCase))
        {
            targetLabel = recipients[0].Name;
        }

        var broadcastId = $"bc-{Guid.NewGuid():N}"[..15];
        var senderName = currentUser.Name ?? currentUser.Email ?? "Administrator";
        var now = DateTime.UtcNow;
        var type = string.IsNullOrWhiteSpace(request.Type) ? "alert" : request.Type.Trim().ToLowerInvariant();
        var priority = string.IsNullOrWhiteSpace(request.Priority) ? "normal" : request.Priority.Trim().ToLowerInvariant();
        var link = string.IsNullOrWhiteSpace(request.Link) ? null : request.Link.Trim();

        var rows = recipients.Select(r => new Notification
        {
            CompanyId = companyId,
            UserId = r.Id,
            Title = request.Title.Trim(),
            Message = request.Message.Trim(),
            Type = type,
            Priority = priority,
            Link = link,
            SenderName = senderName,
            BroadcastId = broadcastId,
            TargetLabel = targetLabel,
            IsRead = false,
            CreatedAt = now
        }).ToList();

        context.Set<Notification>().AddRange(rows);
        await context.SaveChangesAsync(cancellationToken);

        foreach (var row in rows)
        {
            await hubContext.Clients.Group($"user_{row.UserId}").NotificationReceived(new NotificationDto
            {
                Id = row.Id,
                Title = row.Title,
                Message = row.Message,
                Type = row.Type,
                Priority = row.Priority,
                Link = row.Link,
                SenderName = row.SenderName,
                IsRead = row.IsRead,
                CreatedAt = row.CreatedAt
            });
        }

        return new BroadcastNotificationResultDto
        {
            BroadcastId = broadcastId,
            Recipients = rows.Count
        };
    }

    public async Task<IReadOnlyList<SentBroadcastDto>> GetSentBroadcastsAsync(CancellationToken cancellationToken)
    {
        var companyId = currentUser.RequireCompanyId();

        var grouped = await context.Set<Notification>().AsNoTracking()
            .Where(x => x.CompanyId == companyId && x.BroadcastId != null && x.BroadcastId != string.Empty)
            .OrderByDescending(x => x.CreatedAt)
            .Take(300)
            .ToListAsync(cancellationToken);

        return grouped
            .GroupBy(x => x.BroadcastId!)
            .Select(g =>
            {
                var first = g.First();
                return new SentBroadcastDto
                {
                    BroadcastId = g.Key,
                    Title = first.Title,
                    Message = first.Message,
                    Type = first.Type,
                    Priority = first.Priority,
                    Link = first.Link,
                    Target = first.TargetLabel ?? "All Company Users",
                    Recipients = g.Count(),
                    CreatedAt = first.CreatedAt
                };
            })
            .OrderByDescending(x => x.CreatedAt)
            .Take(50)
            .ToList();
    }
}
