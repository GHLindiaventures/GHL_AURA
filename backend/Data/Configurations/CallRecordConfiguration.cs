using backend.Models.Entities;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace backend.Data.Configurations;

public class CallRecordConfiguration : IEntityTypeConfiguration<CallRecord>
{
    public void Configure(EntityTypeBuilder<CallRecord> builder)
    {
        builder.ToTable("call_records");

        builder.HasKey(cr => cr.Id);

        builder.Property(cr => cr.ContactName)
            .HasMaxLength(150);

        builder.Property(cr => cr.ContactPhone)
            .HasMaxLength(50);

        builder.Property(cr => cr.Direction)
            .HasMaxLength(50)
            .HasDefaultValue("outbound");

        builder.Property(cr => cr.Disposition)
            .HasMaxLength(100);

        builder.Property(cr => cr.CallModule)
            .HasMaxLength(50);

        builder.Property(cr => cr.LeadStatusAtCall)
            .HasMaxLength(50);

        builder.Property(cr => cr.Reason);

        builder.Property(cr => cr.TwilioCallSid)
            .HasMaxLength(64);

        builder.Property(cr => cr.RecordingUrl)
            .HasMaxLength(512);

        builder.Property(cr => cr.Provider)
            .HasMaxLength(20);

        builder.Property(cr => cr.ExternalCallId)
            .HasMaxLength(128);

        // A synced call (e.g. Callyzer) is stored once, however many times it is delivered.
        builder.HasIndex(cr => new { cr.CompanyId, cr.Provider, cr.ExternalCallId })
            .IsUnique()
            .HasFilter("\"ExternalCallId\" IS NOT NULL")
            .HasDatabaseName("ix_call_records_provider_external");

        builder.Property(cr => cr.Transcript);

        builder.Property(cr => cr.CreatedAt)
            .HasDefaultValueSql("NOW()");

        // Relationships
        builder.HasOne(cr => cr.Company)
            .WithMany()
            .HasForeignKey(cr => cr.CompanyId)
            .OnDelete(DeleteBehavior.Cascade);

        builder.HasOne(cr => cr.Agent)
            .WithMany()
            .HasForeignKey(cr => cr.AgentId)
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<Lead>()
            .WithMany()
            .HasForeignKey(cr => cr.LeadId)
            .OnDelete(DeleteBehavior.SetNull);

        builder.HasOne<Customer>()
            .WithMany()
            .HasForeignKey(cr => cr.CustomerId)
            .OnDelete(DeleteBehavior.SetNull);
    }
}
