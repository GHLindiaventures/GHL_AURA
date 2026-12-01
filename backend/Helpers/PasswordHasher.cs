using System.Security.Cryptography;

namespace backend.Helpers;

public static class PasswordHasher
{
    /// <summary>
    /// BCrypt cost factor for newly created hashes. Existing hashes created with a lower
    /// cost (e.g. 11) still verify because BCrypt stores the cost inside the hash.
    /// </summary>
    public const int WorkFactor = 12;

    private const string Upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
    private const string Lower = "abcdefghijkmnpqrstuvwxyz";
    private const string Digits = "23456789";
    private const string Symbols = "!@#$%^&*-_=+?";

    // Pre-computed hash of a random value, used to equalise timing when a user is not found.
    private static readonly Lazy<string> DummyHash = new(() =>
        BCrypt.Net.BCrypt.HashPassword(Convert.ToBase64String(RandomNumberGenerator.GetBytes(24)), WorkFactor));

    /// <summary>
    /// Generates a strong random temporary password (16 chars, mixed classes) using a CSPRNG.
    /// </summary>
    public static string GenerateTemporaryPassword(int length = 16)
    {
        if (length < 12) length = 12;
        var all = Upper + Lower + Digits + Symbols;
        var chars = new char[length];
        chars[0] = Upper[RandomNumberGenerator.GetInt32(Upper.Length)];
        chars[1] = Lower[RandomNumberGenerator.GetInt32(Lower.Length)];
        chars[2] = Digits[RandomNumberGenerator.GetInt32(Digits.Length)];
        chars[3] = Symbols[RandomNumberGenerator.GetInt32(Symbols.Length)];
        for (var i = 4; i < length; i++)
        {
            chars[i] = all[RandomNumberGenerator.GetInt32(all.Length)];
        }
        // Fisher-Yates shuffle so the guaranteed classes are not always at the front
        for (var i = chars.Length - 1; i > 0; i--)
        {
            var j = RandomNumberGenerator.GetInt32(i + 1);
            (chars[i], chars[j]) = (chars[j], chars[i]);
        }
        return new string(chars);
    }

    public static string HashPassword(string password)
    {
        return BCrypt.Net.BCrypt.HashPassword(password, workFactor: WorkFactor);
    }

    public static bool VerifyPassword(string password, string passwordHash)
    {
        try
        {
            return BCrypt.Net.BCrypt.Verify(password, passwordHash);
        }
        catch
        {
            return false;
        }
    }

    /// <summary>
    /// Performs a BCrypt verification against a dummy hash so that the "user not found"
    /// path costs roughly the same time as a real verification (prevents user enumeration
    /// through response timing). Always returns false.
    /// </summary>
    public static bool VerifyAgainstDummy(string? password)
    {
        try
        {
            BCrypt.Net.BCrypt.Verify(password ?? string.Empty, DummyHash.Value);
        }
        catch
        {
            // ignore
        }
        return false;
    }
}
