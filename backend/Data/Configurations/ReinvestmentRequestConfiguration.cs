using backend.Models.Entities;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace backend.Data.Configurations;

public class ReinvestmentRequestConfiguration : IEntityTypeConfiguration<ReinvestmentRequest>
{
    public void Configure(EntityTypeBuilder<ReinvestmentRequest> builder)
    {
        builder.ToTable("reinvestment_requests");
        builder.HasKey(x => x.Id);
        builder.Property(x => x.Source).HasMaxLength(30).IsRequired();
        builder.Property(x => x.Name).HasMaxLength(150).IsRequired();
        builder.Property(x => x.Phone).HasMaxLength(50).IsRequired();
        builder.Property(x => x.Email).HasMaxLength(255).IsRequired();
        builder.Property(x => x.NormalizedPhone).HasMaxLength(50);
        builder.Property(x => x.NormalizedEmail).HasMaxLength(255);
        builder.Property(x => x.City).HasMaxLength(150);
        builder.Property(x => x.InvestmentAmount).HasMaxLength(100);
        builder.Property(x => x.Message).HasMaxLength(4000);
        builder.Property(x => x.MatchKind).HasMaxLength(20).IsRequired();
        builder.Property(x => x.MatchConfidence).HasMaxLength(10).IsRequired();
        builder.Property(x => x.MatchedBy).HasMaxLength(40).IsRequired();
        builder.Property(x => x.Status).HasMaxLength(20).IsRequired();
        builder.Property(x => x.DecisionNote).HasMaxLength(500);
        builder.HasIndex(x => new { x.CompanyId, x.Status });
        builder.HasIndex(x => new { x.CompanyId, x.NormalizedPhone });
        builder.HasIndex(x => new { x.CompanyId, x.NormalizedEmail });
    }
}
