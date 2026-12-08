using backend.Authentication.Implementations;
using backend.Authentication.Interfaces;
using backend.Configuration;
using backend.Data;
using backend.Repositories.Implementations;
using backend.Repositories.Interfaces;
using backend.Services.Implementations;
using backend.Services.Interfaces;
using backend.Validators.Auth;
using FluentValidation;
using Microsoft.EntityFrameworkCore;

namespace backend.Extensions;

public static class ServiceExtensions
{
    public static IServiceCollection AddApplicationServices(this IServiceCollection services, IConfiguration configuration)
    {
        services.Configure<SmtpSettings>(configuration.GetSection(SmtpSettings.SectionName));
        services.Configure<TwilioSettings>(configuration.GetSection(TwilioSettings.SectionName));

        // 1. Database Context
        services.AddMemoryCache();
        services.AddHttpClient("TwilioRecordings");
        services.AddHttpClient("TwilioApi", c => c.Timeout = TimeSpan.FromSeconds(20));
        services.AddScoped<backend.Services.Implementations.ITwilioMessagingService, backend.Services.Implementations.TwilioMessagingService>();
        services.AddScoped<backend.Services.Implementations.IExistingInvestorMatcher, backend.Services.Implementations.ExistingInvestorMatcher>();
        services.AddScoped<backend.Services.Implementations.IReinvestmentRequestService, backend.Services.Implementations.ReinvestmentRequestService>();

        // Fails fast when no connection string is configured. In-memory is used ONLY when explicitly requested.
        var (useInMemory, connectionString) = ResolveDatabaseConfiguration(configuration);
        var maxPoolSize = configuration.GetValue<int?>("Database:MaxPoolSize") ?? 50;
        if (maxPoolSize <= 0) maxPoolSize = 50;

        services.AddDbContext<ApplicationDbContext>(options =>
        {
            if (useInMemory)
            {
                options.UseInMemoryDatabase("NexusSalesDb")
                    // Code paths using BeginTransaction must keep working in isolated in-memory test runs.
                    .ConfigureWarnings(w => w.Ignore(Microsoft.EntityFrameworkCore.Diagnostics.InMemoryEventId.TransactionIgnoredWarning));
            }
            else
            {
                var effectiveConnectionString = connectionString;
                try
                {
                    var npgsqlBuilder = new Npgsql.NpgsqlConnectionStringBuilder(connectionString);
                    if (!connectionString!.Contains("Maximum Pool Size", StringComparison.OrdinalIgnoreCase) &&
                        !connectionString.Contains("MaxPoolSize", StringComparison.OrdinalIgnoreCase))
                    {
                        npgsqlBuilder.MaxPoolSize = maxPoolSize;
                    }
                    if (!connectionString.Contains("Minimum Pool Size", StringComparison.OrdinalIgnoreCase) &&
                        !connectionString.Contains("MinPoolSize", StringComparison.OrdinalIgnoreCase))
                    {
                        npgsqlBuilder.MinPoolSize = 0;
                    }
                    if (!connectionString.Contains("Connection Idle Lifetime", StringComparison.OrdinalIgnoreCase) &&
                        !connectionString.Contains("ConnectionIdleLifetime", StringComparison.OrdinalIgnoreCase))
                    {
                        npgsqlBuilder.ConnectionIdleLifetime = 15;
                    }
                    if (!connectionString.Contains("Connection Pruning Interval", StringComparison.OrdinalIgnoreCase) &&
                        !connectionString.Contains("ConnectionPruningInterval", StringComparison.OrdinalIgnoreCase))
                    {
                        npgsqlBuilder.ConnectionPruningInterval = 5;
                    }
                    effectiveConnectionString = npgsqlBuilder.ConnectionString;
                }
                catch
                {
                    // If parsing fails for any reason, use raw connection string
                }

                options.UseNpgsql(effectiveConnectionString);
            }
        });

        // 2. Options pattern
        services.Configure<JwtSettings>(configuration.GetSection(JwtSettings.SectionName));
        services.PostConfigure<JwtSettings>(options =>
        {
            var envSecret = configuration["JWT_SECRET_KEY"] ?? configuration["JwtSettings:SecretKey"];
            if (!string.IsNullOrWhiteSpace(envSecret))
            {
                options.SecretKey = envSecret;
            }
        });

        // 3. Repositories
        services.AddScoped<IUserRepository, UserRepository>();
        services.AddScoped<IConsultationRepository, ConsultationRepository>();
        services.AddScoped<IFollowupRepository, FollowupRepository>();
        services.AddScoped<IInvestorCallRepository, InvestorCallRepository>();
        services.AddScoped<IInvestorRepository, InvestorRepository>();
        services.AddScoped<IIrmPipelineRepository, IrmPipelineRepository>();
        services.AddScoped<IKycRepository, KycRepository>();
        services.AddScoped<IOpportunityRepository, OpportunityRepository>();

        // 4. Services
        services.AddSingleton<ISecurityPolicyProvider, SecurityPolicyProvider>();
        services.AddScoped<IJwtService, JwtService>();
        services.AddHttpContextAccessor();
        services.AddScoped<ICurrentUserService, CurrentUserService>();
        services.AddScoped<ITotpService, TotpService>();
        services.AddScoped<IReportService, ReportService>();
        services.AddSingleton<IMfaEncryptionService, MfaEncryptionService>();
        services.AddScoped<IMfaService, MfaService>();
        services.AddScoped<IAuthService, AuthService>();
        services.AddScoped<IAdminUserService, AdminUserService>();
        services.AddScoped<ILeadService, LeadService>();
        services.AddScoped<backend.Services.Email.IEmailService, backend.Services.Email.SmtpEmailService>();
        services.AddScoped<backend.Services.Interfaces.IEmailService, backend.Services.Implementations.EmailService>();
        services.AddScoped<IOtpService, OtpService>();
        services.AddScoped<IInvestorService, InvestorService>();
        services.AddScoped<IIrmDashboardService, IrmDashboardService>();
        services.AddScoped<IConsultationService, ConsultationService>();
        services.AddScoped<ICustomerService, CustomerService>();
        services.AddScoped<IFollowupService, FollowupService>();
        services.AddScoped<IInvestorCallService, InvestorCallService>();
        services.AddScoped<IIrmFollowupService, IrmFollowupService>();
        services.AddScoped<IIrmPipelineService, IrmPipelineService>();
        services.AddScoped<IKycService, KycService>();
        // Face match: OpenCV YuNet + SFace on the CPU. One instance keeps the loaded models in memory.
        services.AddSingleton<IFaceMatchService, FaceMatchService>();
        services.AddSingleton<IDocumentExtractionService, DocumentExtractionService>();
        services.AddScoped<IOpportunityService, OpportunityService>();
        services.AddScoped<IIrmOtherService, IrmOtherService>();
        services.AddScoped<IWorkHandoverService, WorkHandoverService>();
        services.AddScoped<ILeaveRequestService, LeaveRequestService>();
        services.AddScoped<ICompanyClock, CompanyClock>();

        // Jamin Bazaar Services
        services.AddScoped<backend.Services.Interfaces.Jamin.IJaminSiteVisitService, backend.Services.Implementations.Jamin.JaminSiteVisitService>();
        services.AddScoped<backend.Services.Interfaces.Jamin.IJaminLeadService, backend.Services.Implementations.Jamin.JaminLeadService>();
        services.AddScoped<backend.Services.Interfaces.Jamin.IJaminProjectService, backend.Services.Implementations.Jamin.JaminProjectService>();
        // IJaminPlotService / IJaminBookingService are intentionally NOT registered: no controller or service
        // injects them (the plot/booking flows go through JaminHoldLedger and the Jamin controllers directly).

        // AI Services
        services.Configure<backend.Services.Ai.AiSettings>(configuration.GetSection("Ai"));
        services.AddHttpClient<backend.Services.Ai.ILlmClient, backend.Services.Ai.OpenAiCompatibleLlmClient>((sp, client) =>
        {
            var settings = sp.GetRequiredService<Microsoft.Extensions.Options.IOptions<backend.Services.Ai.AiSettings>>().Value;
            if (!string.IsNullOrEmpty(settings.Primary.BaseUrl))
            {
                client.BaseAddress = new Uri(settings.Primary.BaseUrl);
                if (!client.BaseAddress.AbsoluteUri.EndsWith("/"))
                    client.BaseAddress = new Uri(client.BaseAddress.AbsoluteUri + "/");
            }
            if (!string.IsNullOrEmpty(settings.Primary.ApiKey))
            {
                client.DefaultRequestHeaders.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", settings.Primary.ApiKey);
            }
        });
        services.AddScoped<backend.Services.Ai.AiToolRegistry>(sp =>
        {
            var registry = new backend.Services.Ai.AiToolRegistry();
            registry.Register(new backend.Services.Ai.Tools.DeclineOutOfScopeTool());
            registry.Register(new backend.Services.Ai.Tools.SearchLeadsTool());
            registry.Register(new backend.Services.Ai.Tools.SearchFollowupsTool());
            registry.Register(new backend.Services.Ai.Tools.SearchDealsTool());
            registry.Register(new backend.Services.Ai.Tools.SearchUsersTool());
            registry.Register(new backend.Services.Ai.Tools.SearchInvestorsTool());
            registry.Register(new backend.Services.Ai.Tools.SearchCustomersTool());
            registry.Register(new backend.Services.Ai.Tools.SearchLeaveRequestsTool());
            registry.Register(new backend.Services.Ai.Tools.SearchCallsTool());
            registry.Register(new backend.Services.Ai.Tools.SearchConsultationsTool());
            registry.Register(new backend.Services.Ai.Tools.SearchWorkHandoversTool());
            registry.Register(new backend.Services.Ai.Tools.SearchNotificationsTool());
            registry.Register(new backend.Services.Ai.Tools.SearchCompanyKnowledgeTool());
            return registry;
        });
        services.AddScoped<backend.Services.Ai.AiAssistantService>();

        // Background job: notify admins when a handover's PlannedEndAt has passed (never auto-reverts)
        services.AddHostedService<backend.Services.BackgroundJobs.HandoverDueDateCheckerService>();
        services.AddHostedService<backend.Services.BackgroundJobs.LeaveReminderBackgroundService>();
        // Reminds the responsible IRM / agent about KYC records and leads that have waited too long
        services.AddHostedService<backend.Services.BackgroundJobs.PendingWorkReminderService>();

        services.AddDev1Services();

        // 5. Validators
        services.AddValidatorsFromAssemblyContaining<LoginRequestValidator>();

        return services;
    }

    /// <summary>
    /// Resolves the database provider. In-memory is used only when explicitly requested via
    /// UseInMemoryDatabase=true or a connection string of "InMemory". A missing/empty connection
    /// string otherwise throws, so the app never silently runs against a throw-away database.
    /// </summary>
    public static (bool UseInMemory, string? ConnectionString) ResolveDatabaseConfiguration(IConfiguration configuration)
    {
        var connectionString = configuration.GetConnectionString("DefaultConnection");
        if (string.IsNullOrWhiteSpace(connectionString))
        {
            connectionString = configuration["ConnectionStrings:DefaultConnection"]
                ?? configuration["ConnectionString:DefaultConnection"];
        }

        var explicitInMemory = configuration.GetValue<bool>("UseInMemoryDatabase")
            || string.Equals(connectionString?.Trim(), "InMemory", StringComparison.OrdinalIgnoreCase);

        if (explicitInMemory)
        {
            return (true, null);
        }

        if (string.IsNullOrWhiteSpace(connectionString))
        {
            throw new InvalidOperationException(
                "Database connection string 'ConnectionStrings:DefaultConnection' is not configured. " +
                "Set it via the ConnectionStrings__DefaultConnection environment variable (or user secrets / backend/.env in Development). " +
                "To run against a throw-away in-memory database for isolated testing, set UseInMemoryDatabase=true explicitly.");
        }

        return (false, connectionString);
    }
}
