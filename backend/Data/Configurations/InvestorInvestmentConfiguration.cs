using backend.Models.Entities;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace backend.Data.Configurations;

public class InvestorInvestmentConfiguration : IEntityTypeConfiguration<InvestorInvestment>
{
    public void Configure(EntityTypeBuilder<InvestorInvestment> builder)
    {
        builder.ToTable("investor_investments");
        builder.HasKey(x => x.Id);
        builder.Property(x => x.Amount).HasColumnType("numeric(18,2)");
        builder.Property(x => x.Kind).HasMaxLength(20).IsRequired();
        builder.HasIndex(x => new { x.CompanyId, x.InvestorId });
        builder.HasIndex(x => x.DealId);
    }
}
