using backend.Authentication.Interfaces;
using System.Security.Cryptography;
using System.Text;
using backend.Configuration;
using backend.Data;
using backend.DTOs.Auth;
using backend.DTOs.Common;
using backend.DTOs.SuperAdmin;
using backend.Helpers;
using backend.Models.Entities;
using backend.Models.Enums;
using backend.Repositories.Interfaces;
using backend.Services.Interfaces;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Options;

namespace backend.Services.Implementations;

public class AuthService : IAuthService
{
    private readonly IUserRepository _userRepository;
    private readonly IJwtService _jwtService;
    private readonly ILogger<AuthService> _logger;
    private readonly ApplicationDbContext _context;
    private readonly ICurrentUserService _currentUser;
    private readonly IEmailService _emailService;
    private readonly IOptionsMonitor<SmtpSettings> _smtpOptions;
    private readonly ITotpService _totpService;
    private readonly IMfaService _mfaService;
    private readonly IMemoryCache _cache;

    private const int MaxFailedAttempts = 5;
    private static readonly TimeSpan FailureWindow = TimeSpan.FromMinutes(15);
    private static readonly TimeSpan LockoutDuration = TimeSpan.FromMinutes(15);
    private const string LockoutMessage = "Too many failed sign-in attempts. Please try again in 15 minutes.";

    // Well-known demo/seed passwords. A successful login with one of these is never allowed to proceed.
    private static readonly HashSet<string> KnownDefaultPasswords = new(StringComparer.Ordinal)
    {
        "Password@123",
        "password@123",
        "Password123",
        "Password123!",
        "Admin@123",
        "admin@123",
        "Nexus@123"
    };

    private readonly ISecurityPolicyProvider _securityPolicy;

    public AuthService(
        IUserRepository userRepository,
        IJwtService jwtService,
        ILogger<AuthService> logger,
        ApplicationDbContext context,
        ICurrentUserService currentUser,
        IEmailService emailService,
        IOptionsMonitor<SmtpSettings> smtpOptions,
        ITotpService totpService,
        IMfaService mfaService,
        IMemoryCache cache,
        ISecurityPolicyProvider securityPolicy)
    {
        _securityPolicy = securityPolicy;
        _cache = cache;
        _userRepository = userRepository;
        _jwtService = jwtService;
        _logger = logger;
        _context = context;
        _currentUser = currentUser;
        _emailService = emailService;
        _smtpOptions = smtpOptions;
        _totpService = totpService;
        _mfaService = mfaService;
    }

    public async Task<ApiResponse<LoginResponseDto>> LoginAsync(
        LoginRequestDto request,
        string ipAddress,
        string userAgent,
        CancellationToken cancellationToken = default)
    {
        var normalizedEmail = request.Email?.Trim().ToLowerInvariant() ?? string.Empty;
        var user = await _userRepository.GetByEmailAsync(normalizedEmail, cancellationToken);

        // Brute-force protection: per-email lockout after repeated failures (in-process cache, no schema change)
        if (IsLockedOut(normalizedEmail))
        {
            _logger.LogWarning("Login attempt for locked-out email: {Email} from IP: {Ip}", normalizedEmail, ipAddress);
            return ApiResponse<LoginResponseDto>.FailureResult(LockoutMessage);
        }

        // Security practice: prevent email enumeration & verify password.
        // When the user does not exist we still run a BCrypt verification so response timing is comparable.
        var passwordValid = user != null
            ? PasswordHasher.VerifyPassword(request.Password ?? string.Empty, user.PasswordHash)
            : PasswordHasher.VerifyAgainstDummy(request.Password);

        if (user == null || !passwordValid)
        {
            var nowLocked = RegisterFailedAttempt(normalizedEmail);
            _logger.LogWarning("Failed login attempt for email: {Email} from IP: {Ip}", request.Email, ipAddress);
            _context.SecurityEvents.Add(new SecurityEvent
            {
                EventType = "LOGIN_FAILURE",
                Severity = "WARNING",
                Description = $"Failed login attempt for email: {request.Email}",
                IpAddress = string.IsNullOrWhiteSpace(ipAddress) ? "127.0.0.1" : ipAddress,
                UserEmail = request.Email,
                Timestamp = DateTime.UtcNow
            });
            await _context.SaveChangesAsync(cancellationToken);
            return ApiResponse<LoginResponseDto>.FailureResult(nowLocked ? LockoutMessage : "Invalid email or password.");
        }

        ClearFailedAttempts(normalizedEmail);

        // Accounts still using a well-known seeded/demo default password must not be usable.
        // No token is issued: the account is flagged MustChangePassword and a reset link is emailed
        // through the standard forgot-password flow.
        if (IsKnownDefaultPassword(request.Password))
        {
            user.MustChangePassword = true;
            user.UpdatedAt = DateTime.UtcNow;
            if (user.Status == UserStatus.Invited)
            {
                // Invited users are activated on first successful login anyway; activating here lets
                // the reset link (which only targets active accounts) reach the account's owner.
                user.Status = UserStatus.Active;
            }
            _context.SecurityEvents.Add(new SecurityEvent
            {
                EventType = "LOGIN_BLOCKED_DEFAULT_PASSWORD",
                Severity = "WARNING",
                Description = $"Login blocked for {user.Email}: account uses a well-known default password. Password reset required.",
                IpAddress = string.IsNullOrWhiteSpace(ipAddress) ? "127.0.0.1" : ipAddress,
                UserEmail = user.Email,
                UserId = user.Id,
                Timestamp = DateTime.UtcNow
            });
            await _context.SaveChangesAsync(cancellationToken);
            _logger.LogWarning("Login blocked for {Email}: well-known default password in use; password reset required.", user.Email);

            try
            {
                // Do not let a slow / blocked mail server hold the sign-in request open (hosts such as Render's free tier
                // block outbound SMTP, which would otherwise surface as a client-side network timeout).
                await ForgotPasswordAsync(new ForgotPasswordDto { Email = user.Email }, cancellationToken)
                    .WaitAsync(TimeSpan.FromSeconds(8), cancellationToken);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Failed to dispatch mandatory password reset for {Email}", user.Email);
            }

            return ApiResponse<LoginResponseDto>.FailureResult(
                "For security reasons this account's password must be changed before you can sign in. " +
                "If your email is registered, a password reset link has been sent to it. You can also use 'Forgot password'.");
        }

        if (user.Status == UserStatus.Disabled)
        {
            _logger.LogWarning("Login attempt for disabled user: {Email}, Status: {Status}", request.Email, user.Status);
            return ApiResponse<LoginResponseDto>.FailureResult("Your account is currently disabled. Please contact your administrator.");
        }

        // Auto-activate invited users on their first successful login
        if (user.Status == UserStatus.Invited)
        {
            user.Status = UserStatus.Active;
            _logger.LogInformation("User {Email} activated upon first login.", request.Email);
        }

        if (user.Company != null && (!user.Company.IsActive || user.Company.Status == "Suspended"))
        {
            _logger.LogWarning("Login attempt for user with inactive organization: {Email}, Org: {OrgId}", request.Email, user.CompanyId);
            return ApiResponse<LoginResponseDto>.FailureResult("Your organization account is inactive or suspended.");
        }

        // Multi-factor authentication check
        var isMfaRequired = await _mfaService.IsMfaRequiredAsync(user.Id, cancellationToken);
        if (isMfaRequired)
        {
            var challenge = await _mfaService.CreateLoginChallengeAsync(user.Id, ipAddress, userAgent, cancellationToken);
            _logger.LogInformation("MFA login challenge issued for user: {Email}", user.Email);
            return ApiResponse<LoginResponseDto>.SuccessResult(new LoginResponseDto
            {
                RequiresTwoFactor = true,
                RequiresMfa = true,
                ChallengeToken = challenge.ChallengeToken,
                TempToken = challenge.ChallengeToken,
                User = null,
                Token = string.Empty
            }, "Two-factor authentication required. Please enter your 6-digit authenticator code.");
        }

        // Update last login timestamp
        await _userRepository.UpdateLastLoginAsync(user.Id, cancellationToken);

        // Generate JWT token with Jti details
        var (token, jti, _) = _jwtService.GenerateTokenWithDetails(user);

        // Create persistent UserSession
        var session = new UserSession
        {
            UserId = user.Id,
            TokenId = jti,
            IpAddress = string.IsNullOrWhiteSpace(ipAddress) ? "127.0.0.1" : ipAddress,
            UserAgent = string.IsNullOrWhiteSpace(userAgent) ? "Unknown" : userAgent,
            Device = DetectDevice(userAgent),
            Location = "India (IST)",
            IsActive = true,
            CreatedAt = DateTime.UtcNow,
            LastActivityAt = DateTime.UtcNow
        };
        _context.UserSessions.Add(session);

        // Record security audit event
        _context.SecurityEvents.Add(new SecurityEvent
        {
            EventType = "LOGIN_SUCCESS",
            Severity = "INFO",
            Description = $"User {user.Email} logged in successfully.",
            IpAddress = session.IpAddress,
            UserEmail = user.Email,
            UserId = user.Id,
            Timestamp = DateTime.UtcNow
        });
        await _context.SaveChangesAsync(cancellationToken);

        var responseDto = new LoginResponseDto
        {
            Token = token,
            User = MapToUserDto(user),
            Tenant = user.Company != null ? MapToTenantDto(user.Company) : null,
            MustEnrollTwoFactor = backend.Middleware.AccountGateMiddleware.MustEnrollMfa(user, await _securityPolicy.GetAsync(cancellationToken)),
            MustChangePassword = user.MustChangePassword
        };
        responseDto.User.MustEnrollTwoFactor = responseDto.MustEnrollTwoFactor;

        _logger.LogInformation("Successful login for user: {Email}", user.Email);
        return ApiResponse<LoginResponseDto>.SuccessResult(responseDto, "Login successful");
    }

    public async Task<ApiResponse<LoginResponseDto>> VerifyTwoFactorLoginAsync(
        TwoFactorLoginVerifyRequestDto request,
        string ipAddress,
        string userAgent,
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(request.TempToken) || string.IsNullOrWhiteSpace(request.Code))
        {
            return ApiResponse<LoginResponseDto>.FailureResult("Temporary challenge token and verification code are required.");
        }

        var token = request.TempToken.Trim();
        var code = request.Code.Trim();

        // 1. First attempt standard TOTP code verification
        var result = await _mfaService.VerifyLoginChallengeAsync(token, code, ipAddress, userAgent, cancellationToken);
        if (result.Success)
        {
            return result;
        }

        // 2. If TOTP verification failed, check if the input is an emergency recovery code
        if (code.Contains("-") || code.Length >= 8)
        {
            var recoveryResult = await _mfaService.VerifyRecoveryLoginAsync(token, code, ipAddress, userAgent, cancellationToken);
            if (recoveryResult.Success)
            {
                return recoveryResult;
            }
        }

        return result;
    }

    public async Task<ApiResponse<object>> ChangePasswordAsync(ChangePasswordRequestDto request, CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(request.CurrentPassword))
            return ApiResponse<object>.FailureResult("Current password is required.");

        if (string.IsNullOrWhiteSpace(request.NewPassword) || request.NewPassword.Length < 8)
            return ApiResponse<object>.FailureResult("New password must be at least 8 characters long.");

        if (request.NewPassword != request.ConfirmPassword)
            return ApiResponse<object>.FailureResult("New password and confirmation password do not match.");

        var user = await _context.Users.FirstOrDefaultAsync(u => u.Id == _currentUser.UserId && u.Status == UserStatus.Active, cancellationToken);
        if (user == null)
            return ApiResponse<object>.FailureResult("User not found or account is inactive.");

        if (!PasswordHasher.VerifyPassword(request.CurrentPassword, user.PasswordHash))
            return ApiResponse<object>.FailureResult("Current password is incorrect.");

        user.PasswordHash = PasswordHasher.HashPassword(request.NewPassword);
        user.MustChangePassword = false;
        user.UpdatedAt = DateTime.UtcNow;

        // Invalidate all active sessions for this user
        var activeSessions = await _context.UserSessions
            .Where(s => s.UserId == user.Id && s.IsActive)
            .ToListAsync(cancellationToken);

        foreach (var s in activeSessions)
        {
            s.IsActive = false;
            s.RevokedAt = DateTime.UtcNow;
            s.RevokedReason = "Password changed by user";
        }

        _context.SecurityEvents.Add(new SecurityEvent
        {
            EventType = "PASSWORD_CHANGED",
            Severity = "INFO",
            Description = $"User {user.Email} updated their password. Revoked {activeSessions.Count} active sessions.",
            UserEmail = user.Email,
            UserId = user.Id,
            Timestamp = DateTime.UtcNow
        });

        _context.AuditLogs.Add(new AuditLog
        {
            Action = "CHANGE_PASSWORD",
            EntityType = "User",
            EntityId = user.Id.ToString(),
            CompanyId = user.CompanyId,
            ActorName = user.Name,
            ActorEmail = user.Email,
            Details = $"User changed account password. {activeSessions.Count} active sessions were revoked.",
            Module = "Security",
            Status = "success",
            Timestamp = DateTime.UtcNow
        });

        await _context.SaveChangesAsync(cancellationToken);
        return ApiResponse<object>.SuccessResult(new { }, "Password updated successfully. All other active sessions have been revoked.");
    }

    public async Task<ApiResponse<string>> ForgotPasswordAsync(ForgotPasswordDto request, CancellationToken cancellationToken = default)
    {
        const string genericMessage = "If an account with that email exists, reset instructions have been sent to your email.";
        var normalizedEmail = request.Email?.Trim().ToLowerInvariant() ?? string.Empty;

        if (string.IsNullOrWhiteSpace(normalizedEmail))
        {
            return ApiResponse<string>.FailureResult("A valid email address is required.");
        }

        var user = await _context.Users
            .FirstOrDefaultAsync(x => x.Email.ToLower() == normalizedEmail && x.Status == UserStatus.Active, cancellationToken);

        if (user == null)
        {
            _logger.LogInformation("Password reset requested for unrecognized or inactive email: {Email}", normalizedEmail);
            return ApiResponse<string>.SuccessResult(string.Empty, genericMessage);
        }

        var pendingTokens = await _context.PasswordResetTokens
            .Where(t => t.UserId == user.Id && t.UsedAt == null)
            .ToListAsync(cancellationToken);
        foreach (var t in pendingTokens)
        {
            t.UsedAt = DateTime.UtcNow;
        }

        var rawToken = Convert.ToHexString(RandomNumberGenerator.GetBytes(32)).ToLowerInvariant();

        _context.PasswordResetTokens.Add(new PasswordResetToken
        {
            UserId = user.Id,
            TokenHash = Hash(rawToken),
            ExpiresAt = DateTime.UtcNow.AddMinutes(60),
            CreatedAt = DateTime.UtcNow
        });
        await _context.SaveChangesAsync(cancellationToken);

        var clientBaseUrl = !string.IsNullOrWhiteSpace(_smtpOptions.CurrentValue.ClientBaseUrl)
            ? _smtpOptions.CurrentValue.ClientBaseUrl.TrimEnd('/')
            : "http://localhost:5173";

        var resetLink = $"{clientBaseUrl}/reset-password?token={Uri.EscapeDataString(rawToken)}";

        _logger.LogInformation("Dispatching password reset email to {Email}...", user.Email);
        var emailSent = await _emailService.SendPasswordResetEmailAsync(
            user.Email,
            user.Name,
            resetLink,
            60,
            cancellationToken);

        if (!emailSent)
        {
            _logger.LogWarning("Failed to deliver password reset email to {Email}: {Error}", user.Email, _emailService.LastError);
        }

        _context.SecurityEvents.Add(new SecurityEvent
        {
            EventType = "PASSWORD_RESET_REQUESTED",
            Severity = "INFO",
            Description = $"Password reset requested for email {user.Email}.",
            UserEmail = user.Email,
            UserId = user.Id,
            Timestamp = DateTime.UtcNow
        });
        await _context.SaveChangesAsync(cancellationToken);

        return ApiResponse<string>.SuccessResult(string.Empty, genericMessage);
    }

    public async Task<ApiResponse<object>> ResetPasswordAsync(ResetPasswordDto request, CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(request.Token))
        {
            return ApiResponse<object>.FailureResult("Reset token is required.");
        }

        if (string.IsNullOrWhiteSpace(request.NewPassword) || request.NewPassword.Length < 8)
        {
            return ApiResponse<object>.FailureResult("New password must be at least 8 characters long.");
        }

        var tokenHash = Hash(request.Token.Trim());
        var reset = await _context.PasswordResetTokens
            .FirstOrDefaultAsync(x => x.TokenHash == tokenHash && x.UsedAt == null && x.ExpiresAt > DateTime.UtcNow, cancellationToken);

        if (reset == null)
        {
            return ApiResponse<object>.FailureResult("Invalid or expired reset token.");
        }

        var user = await _context.Users.FirstOrDefaultAsync(x => x.Id == reset.UserId && x.Status == UserStatus.Active, cancellationToken);
        if (user == null)
        {
            return ApiResponse<object>.FailureResult("User account not found or is currently inactive.");
        }

        user.PasswordHash = PasswordHasher.HashPassword(request.NewPassword);
        user.MustChangePassword = false;
        user.UpdatedAt = DateTime.UtcNow;
        reset.UsedAt = DateTime.UtcNow;

        var otherActiveTokens = await _context.PasswordResetTokens
            .Where(x => x.UserId == user.Id && x.UsedAt == null && x.Id != reset.Id)
            .ToListAsync(cancellationToken);
        foreach (var t in otherActiveTokens)
        {
            t.UsedAt = DateTime.UtcNow;
        }

        // Invalidate all active sessions for this user upon password reset
        var sessions = await _context.UserSessions
            .Where(s => s.UserId == user.Id && s.IsActive)
            .ToListAsync(cancellationToken);
        foreach (var s in sessions)
        {
            s.IsActive = false;
            s.RevokedAt = DateTime.UtcNow;
            s.RevokedReason = "Password reset completed";
        }

        _context.SecurityEvents.Add(new SecurityEvent
        {
            EventType = "PASSWORD_RESET_COMPLETED",
            Severity = "INFO",
            Description = $"Password reset completed for user {user.Email}. Active sessions revoked.",
            UserEmail = user.Email,
            UserId = user.Id,
            Timestamp = DateTime.UtcNow
        });

        await _context.SaveChangesAsync(cancellationToken);
        _logger.LogInformation("Password reset successfully for user: {Email}", user.Email);

        return ApiResponse<object>.SuccessResult(new { }, "Password reset successful. You may now log in with your new password.");
    }

    public async Task<ApiResponse<LoginResponseDto>> GetCurrentUserAsync(CancellationToken cancellationToken = default)
    {
        var user = _currentUser.ValidatedUser
                   ?? await _context.Users.Include(x => x.Role).Include(x => x.Company).FirstOrDefaultAsync(x => x.Id == _currentUser.UserId, cancellationToken);
        if (user == null || user.Status != UserStatus.Active) return ApiResponse<LoginResponseDto>.FailureResult("Your account has been suspended or is inactive.");
        var meDto = MapToUserDto(user);
        meDto.MustEnrollTwoFactor = backend.Middleware.AccountGateMiddleware.MustEnrollMfa(user, await _securityPolicy.GetAsync(cancellationToken));
        return ApiResponse<LoginResponseDto>.SuccessResult(new LoginResponseDto
        {
            User = meDto,
            Tenant = user.Company == null ? null : MapToTenantDto(user.Company),
            MustEnrollTwoFactor = meDto.MustEnrollTwoFactor,
            MustChangePassword = user.MustChangePassword
        }, "Current user loaded");
    }

    private sealed class FailedLoginCounter
    {
        public int Count;
    }

    private static string FailKey(string email) => $"auth:login-fail:{email}";
    private static string LockKey(string email) => $"auth:login-lock:{email}";

    private bool IsLockedOut(string normalizedEmail)
        => !string.IsNullOrEmpty(normalizedEmail) && _cache.TryGetValue(LockKey(normalizedEmail), out _);

    /// <summary>Records a failed attempt; returns true when this attempt triggered a lockout.</summary>
    private bool RegisterFailedAttempt(string normalizedEmail)
    {
        if (string.IsNullOrEmpty(normalizedEmail)) return false;

        var counter = _cache.GetOrCreate(FailKey(normalizedEmail), entry =>
        {
            entry.AbsoluteExpirationRelativeToNow = FailureWindow;
            return new FailedLoginCounter();
        })!;

        var count = Interlocked.Increment(ref counter.Count);
        if (count >= MaxFailedAttempts)
        {
            _cache.Set(LockKey(normalizedEmail), true, LockoutDuration);
            _cache.Remove(FailKey(normalizedEmail));
            _logger.LogWarning("Account sign-in locked for {Email} for {Minutes} minutes after {Count} failed attempts.",
                normalizedEmail, LockoutDuration.TotalMinutes, count);
            return true;
        }
        return false;
    }

    private void ClearFailedAttempts(string normalizedEmail)
    {
        if (string.IsNullOrEmpty(normalizedEmail)) return;
        _cache.Remove(FailKey(normalizedEmail));
    }

    private static bool IsKnownDefaultPassword(string? password)
        => !string.IsNullOrEmpty(password) && KnownDefaultPasswords.Contains(password);

    private static string Hash(string value) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(value)));

    private static string DetectDevice(string? userAgent)
    {
        if (string.IsNullOrWhiteSpace(userAgent)) return "Desktop / Web Browser";
        var ua = userAgent.ToLowerInvariant();
        if (ua.Contains("mobile") || ua.Contains("android") || ua.Contains("iphone")) return "Mobile Browser";
        if (ua.Contains("ipad") || ua.Contains("tablet")) return "Tablet";
        if (ua.Contains("windows")) return "Windows Desktop / Chrome / Edge";
        if (ua.Contains("macintosh") || ua.Contains("mac os")) return "macOS / Safari / Chrome";
        if (ua.Contains("linux")) return "Linux Desktop";
        return "Web Browser";
    }

    private static UserDto MapToUserDto(User user)
    {
        return new UserDto
        {
            Id = user.Id.ToString(),
            Name = user.Name,
            Email = user.Email,
            Phone = user.Phone,
            Role = new RoleDto
            {
                Id = user.Role.Id.ToString(),
                Name = user.Role.Name,
                Code = user.Role.Code,
                Permissions = user.Role.Permissions
            },
            CompanyId = user.CompanyId?.ToString(),
            CompanySlug = user.Company?.Slug,
            CompanyName = user.Company?.Name,
            Status = user.Status.ToString(),
            LastLogin = "Just now",
            Avatar = user.AvatarUrl,
            MustChangePassword = user.MustChangePassword
        };
    }

    private static TenantDto MapToTenantDto(Tenant tenant)
    {
        return new TenantDto
        {
            Id = tenant.Id.ToString(),
            Name = tenant.Name,
            Slug = tenant.Slug,
            BrandColor = tenant.BrandColor,
            Logo = tenant.Logo,
            Tagline = tenant.Tagline,
            EnabledFeatures = tenant.EnabledFeatures,
            Timezone = tenant.Timezone,
            Currency = tenant.Currency,
            BusinessHours = tenant.BusinessHours
        };
    }
}
