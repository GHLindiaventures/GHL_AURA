using backend.Models.Entities;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace backend.Data.Configurations;

public class MessageLogConfiguration : IEntityTypeConfiguration<MessageLog>
{
    public void Configure(EntityTypeBuilder<MessageLog> builder)
    {
        builder.ToTable("message_logs");
        builder.HasKey(x => x.Id);
        builder.Property(x => x.Channel).HasMaxLength(20).IsRequired();
        builder.Property(x => x.ToNumber).HasMaxLength(40).IsRequired();
        builder.Property(x => x.FromNumber).HasMaxLength(60).IsRequired();
        builder.Property(x => x.Body).HasMaxLength(1600).IsRequired();
        builder.Property(x => x.Status).HasMaxLength(30).IsRequired();
        builder.Property(x => x.TwilioSid).HasMaxLength(64);
        builder.Property(x => x.ErrorCode).HasMaxLength(20);
        builder.Property(x => x.ErrorMessage).HasMaxLength(500);
        builder.Property(x => x.SentByName).HasMaxLength(150);
        builder.HasIndex(x => new { x.CompanyId, x.LeadId });
        builder.HasIndex(x => new { x.CompanyId, x.CustomerId });
        builder.HasIndex(x => new { x.SentById, x.CreatedAt });
    }
}
