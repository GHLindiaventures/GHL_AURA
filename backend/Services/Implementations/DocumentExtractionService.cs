using System.Globalization;
using System.Text.RegularExpressions;
using OpenCvSharp;
using Tesseract;

namespace backend.Services.Implementations;

public class DocumentExtractionResultDto
{
    public bool Available { get; set; }
    public string Message { get; set; } = string.Empty;
    /// <summary>"pan" | "aadhaar" | "bank" | "unknown"</summary>
    public string DetectedType { get; set; } = "unknown";
    /// <summary>True when the detected type is the same as the slot the file was uploaded into.</summary>
    public bool Matches { get; set; }
    public Dictionary<string, string> Fields { get; set; } = new();
}

public interface IDocumentExtractionService
{
    DocumentExtractionResultDto Extract(byte[] image, string expectedType);
}

/// <summary>
/// Reads an uploaded PAN / Aadhaar / bank document with the free Tesseract OCR engine (runs on this server, nothing is sent out),
/// works out which kind of document it is, and pulls out the fields that can be recognised reliably.
/// The values are suggestions for the form; the person filling the form can still edit them.
/// </summary>
public sealed class DocumentExtractionService : IDocumentExtractionService, IDisposable
{
    private readonly ILogger<DocumentExtractionService> _logger;
    private readonly string _dataDir;
    private readonly object _lock = new();
    private TesseractEngine? _engine;

    public DocumentExtractionService(IConfiguration config, ILogger<DocumentExtractionService> logger)
    {
        _logger = logger;
        var dir = config["Ocr:DataDir"] ?? "OcrData";
        _dataDir = Path.IsPathRooted(dir) ? dir : Path.Combine(AppContext.BaseDirectory, dir);
    }

    public DocumentExtractionResultDto Extract(byte[] image, string expectedType)
    {
        var result = new DocumentExtractionResultDto();
        string text;
        try
        {
            text = Ocr(image);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Document OCR failed");
            result.Message = "The document could not be read automatically. Please type the details in.";
            return result;
        }

        result.Available = true;
        if (string.IsNullOrWhiteSpace(text))
        {
            result.Message = "No readable text was found in this image. Please upload a clearer photo.";
            return result;
        }

        var type = Detect(text);
        result.DetectedType = type;
        result.Matches = type == expectedType;
        switch (type)
        {
            case "pan": ParsePan(text, result.Fields); break;
            case "aadhaar": ParseAadhaar(text, result.Fields); break;
            case "bank": ParseBank(text, result.Fields); break;
        }

        if (type == "unknown")
            result.Message = "This does not look like a PAN card, Aadhaar card or bank document.";
        else if (!result.Matches)
            result.Message = $"This looks like a {Label(type)}, not a {Label(expectedType)}.";
        else if (result.Fields.Count == 0)
            result.Message = $"Recognised a {Label(type)} but could not read the details. Please type them in.";
        else
            result.Message = $"{Label(type)} recognised. {result.Fields.Count} field(s) filled in; please check them.";
        return result;
    }

    private static string Label(string t) => t switch
    {
        "pan" => "PAN card",
        "aadhaar" => "Aadhaar card",
        "bank" => "bank document",
        _ => "document",
    };

    // ── OCR ────────────────────────────────────────────────────────────────

    private string Ocr(byte[] bytes)
    {
        using var src = Cv2.ImDecode(bytes, ImreadModes.Color);
        if (src.Empty()) throw new InvalidOperationException("Not an image");

        using var gray = new Mat();
        Cv2.CvtColor(src, gray, ColorConversionCodes.BGR2GRAY);
        // Tesseract reads best when characters are about 30px tall: scale small photos up, very large ones down.
        var longest = Math.Max(gray.Width, gray.Height);
        var scale = longest < 1600 ? 2.0 : longest > 3200 ? 3200.0 / longest : 1.0;
        using var scaled = new Mat();
        if (Math.Abs(scale - 1.0) > 0.01)
            Cv2.Resize(gray, scaled, new Size(), scale, scale, scale > 1 ? InterpolationFlags.Cubic : InterpolationFlags.Area);
        else
            gray.CopyTo(scaled);

        var texts = new List<string>();
        // Pass 1: plain grayscale. Pass 2: adaptive threshold (helps with uneven light on phone photos).
        texts.Add(Recognise(scaled));
        using var bin = new Mat();
        Cv2.AdaptiveThreshold(scaled, bin, 255, AdaptiveThresholdTypes.GaussianC, ThresholdTypes.Binary, 31, 15);
        texts.Add(Recognise(bin));
        return string.Join("\n", texts);
    }

    private string Recognise(Mat m)
    {
        Cv2.ImEncode(".png", m, out var png);
        lock (_lock)
        {
            _engine ??= new TesseractEngine(_dataDir, "eng", EngineMode.Default);
            using var pix = Pix.LoadFromMemory(png);
            using var page = _engine.Process(pix, PageSegMode.Auto);
            return page.GetText() ?? string.Empty;
        }
    }

    // ── Detection ──────────────────────────────────────────────────────────

    private static readonly Regex PanRx = new(@"\b[A-Z]{5}[0-9]{4}[A-Z]\b", RegexOptions.Compiled);
    private static readonly Regex AadhaarRx = new(@"\b(\d{4})\s?(\d{4})\s?(\d{4})\b", RegexOptions.Compiled);
    private static readonly Regex IfscRx = new(@"\b[A-Z]{4}0[A-Z0-9]{6}\b", RegexOptions.Compiled);

    private static string Detect(string text)
    {
        var up = text.ToUpperInvariant();
        var score = new Dictionary<string, int> { ["pan"] = 0, ["aadhaar"] = 0, ["bank"] = 0 };

        if (PanRx.IsMatch(up)) score["pan"] += 3;
        if (up.Contains("INCOME TAX") || up.Contains("PERMANENT ACCOUNT")) score["pan"] += 3;
        if (up.Contains("GOVT. OF INDIA") || up.Contains("GOVT OF INDIA")) score["pan"] += 1;

        if (FindAadhaar(up) != null) score["aadhaar"] += 3;
        if (up.Contains("UNIQUE IDENTIFICATION") || up.Contains("AADHAAR") || up.Contains("AADHAR")) score["aadhaar"] += 3;
        if (up.Contains("GOVERNMENT OF INDIA")) score["aadhaar"] += 1;

        if (IfscRx.IsMatch(up) || up.Contains("IFSC")) score["bank"] += 3;
        if (up.Contains("ACCOUNT") && (up.Contains("BANK") || up.Contains("BRANCH"))) score["bank"] += 2;
        if (up.Contains("PASSBOOK") || up.Contains("CANCELLED CHEQUE") || up.Contains("CANCELED CHEQUE") || up.Contains("STATEMENT")) score["bank"] += 1;

        var best = score.OrderByDescending(k => k.Value).First();
        return best.Value >= 3 ? best.Key : "unknown";
    }

    // ── PAN ────────────────────────────────────────────────────────────────

    private static void ParsePan(string text, Dictionary<string, string> f)
    {
        var up = text.ToUpperInvariant();
        var m = PanRx.Match(up);
        if (m.Success) f["panNumber"] = m.Value;

        var dob = FindDate(text);
        if (dob != null) f["dob"] = dob;

        var lines = Lines(text);
        // The card prints: "Name" / <name> / "Father's Name" / <father name> / "Date of Birth" ...
        var nameIdx = lines.FindIndex(l => Regex.IsMatch(l, @"^\s*name\s*$", RegexOptions.IgnoreCase) || Regex.IsMatch(l, @"^\s*/?\s*name\b", RegexOptions.IgnoreCase) && !l.ToLower().Contains("father"));
        var fatherIdx = lines.FindIndex(l => l.ToLower().Contains("father"));
        if (nameIdx >= 0)
        {
            var n = NextName(lines, nameIdx);
            if (n != null) f["nameAsPerPan"] = n;
        }
        if (fatherIdx >= 0)
        {
            var n = NextName(lines, fatherIdx);
            if (n != null) f["fatherName"] = n;
        }
    }

    private static string? NextName(List<string> lines, int from)
    {
        for (var i = from + 1; i < Math.Min(lines.Count, from + 3); i++)
        {
            var l = Regex.Replace(lines[i], @"[^A-Za-z .]", "").Trim();
            if (l.Length < 3) continue;
            var low = l.ToLowerInvariant();
            if (low.Contains("father") || low.Contains("date") || low.Contains("birth") || low.Contains("signature") || low.Contains("income") || low.Contains("govt")) continue;
            if (l.Count(char.IsLetter) < 3) continue;
            return string.Join(' ', l.Split(' ', StringSplitOptions.RemoveEmptyEntries).Select(Title));
        }
        return null;
    }

    private static string Title(string w) => w.Length == 0 ? w : char.ToUpperInvariant(w[0]) + w[1..].ToLowerInvariant();

    // ── Aadhaar ────────────────────────────────────────────────────────────

    private static void ParseAadhaar(string text, Dictionary<string, string> f)
    {
        var num = FindAadhaar(text.ToUpperInvariant());
        if (num != null) f["aadhaarNumber"] = num;

        var dob = FindDate(text);
        if (dob != null) f["dob"] = dob;

        var up = text.ToUpperInvariant();
        if (Regex.IsMatch(up, @"\bFEMALE\b")) f["gender"] = "Female";
        else if (Regex.IsMatch(up, @"\bMALE\b")) f["gender"] = "Male";

        var pin = Regex.Matches(text, @"\b[1-9]\d{5}\b").Select(x => x.Value).FirstOrDefault(p => !(num ?? "").Contains(p));
        if (pin != null) f["pincode"] = pin;

        // Address (back of the card): text after "Address:" up to the pincode.
        var addr = Regex.Match(text, @"Address\s*[:\-]?\s*(.+?)(?:\b[1-9]\d{5}\b)", RegexOptions.IgnoreCase | RegexOptions.Singleline);
        if (addr.Success)
        {
            var a = Regex.Replace(addr.Groups[1].Value, @"\s+", " ").Trim(' ', ',', '.', ':');
            if (a.Length >= 10) f["address"] = a;
        }
    }

    /// <summary>Finds a 12-digit number that passes the Aadhaar (Verhoeff) check; returns it as "XXXXXXXXXXXX".</summary>
    private static string? FindAadhaar(string text)
    {
        foreach (Match m in AadhaarRx.Matches(text))
        {
            var d = m.Groups[1].Value + m.Groups[2].Value + m.Groups[3].Value;
            if (d[0] is '0' or '1') continue; // Aadhaar numbers never start with 0 or 1
            if (VerhoeffValid(d)) return d;
        }
        return null;
    }

    private static readonly int[,] VD =
    {
        {0,1,2,3,4,5,6,7,8,9},{1,2,3,4,0,6,7,8,9,5},{2,3,4,0,1,7,8,9,5,6},{3,4,0,1,2,8,9,5,6,7},{4,0,1,2,3,9,5,6,7,8},
        {5,9,8,7,6,0,4,3,2,1},{6,5,9,8,7,1,0,4,3,2},{7,6,5,9,8,2,1,0,4,3},{8,7,6,5,9,3,2,1,0,4},{9,8,7,6,5,4,3,2,1,0},
    };
    private static readonly int[,] VP =
    {
        {0,1,2,3,4,5,6,7,8,9},{1,5,7,6,2,8,3,0,9,4},{5,8,0,3,7,9,6,1,4,2},{8,9,1,6,0,4,3,5,2,7},
        {9,4,5,3,1,2,6,8,7,0},{4,2,8,6,5,7,3,9,0,1},{2,7,9,3,8,0,6,4,1,5},{7,0,4,6,9,1,3,2,5,8},
    };

    private static bool VerhoeffValid(string num)
    {
        var c = 0;
        var rev = num.Reverse().Select(ch => ch - '0').ToArray();
        for (var i = 0; i < rev.Length; i++) c = VD[c, VP[i % 8, rev[i]]];
        return c == 0;
    }

    // ── Bank ───────────────────────────────────────────────────────────────

    private static readonly (string Key, string Name)[] Banks =
    {
        ("STATE BANK OF INDIA", "State Bank of India"), ("HDFC", "HDFC Bank"), ("ICICI", "ICICI Bank"), ("AXIS BANK", "Axis Bank"),
        ("KOTAK", "Kotak Mahindra Bank"), ("PUNJAB NATIONAL", "Punjab National Bank"), ("BANK OF BARODA", "Bank of Baroda"),
        ("CANARA", "Canara Bank"), ("UNION BANK", "Union Bank of India"), ("BANK OF INDIA", "Bank of India"),
        ("INDIAN OVERSEAS", "Indian Overseas Bank"), ("INDIAN BANK", "Indian Bank"), ("YES BANK", "Yes Bank"),
        ("IDBI", "IDBI Bank"), ("INDUSIND", "IndusInd Bank"), ("FEDERAL BANK", "Federal Bank"), ("CENTRAL BANK", "Central Bank of India"),
        ("UCO BANK", "UCO Bank"), ("BANK OF MAHARASHTRA", "Bank of Maharashtra"), ("KARUR VYSYA", "Karur Vysya Bank"),
        ("SOUTH INDIAN BANK", "South Indian Bank"), ("CITY UNION", "City Union Bank"), ("TAMILNAD MERCANTILE", "Tamilnad Mercantile Bank"),
        ("IDFC", "IDFC First Bank"), ("RBL", "RBL Bank"), ("BANDHAN", "Bandhan Bank"), ("AU SMALL", "AU Small Finance Bank"),
    };

    private static void ParseBank(string text, Dictionary<string, string> f)
    {
        var up = text.ToUpperInvariant();
        var ifsc = IfscRx.Match(up);
        if (ifsc.Success) f["ifscCode"] = ifsc.Value;

        foreach (var (key, name) in Banks)
            if (up.Contains(key)) { f["bankName"] = name; break; }

        // Account number: a 9-18 digit run near the word "account" (falls back to the longest such run that is not a phone / CIF-like id).
        var acc = Regex.Match(text, @"A\/?C(?:COUNT)?\s*(?:NO\.?|NUMBER|#)?\s*[:\-]?\s*(\d[\d ]{7,20}\d)", RegexOptions.IgnoreCase);
        if (!acc.Success)
            acc = Regex.Match(text, @"ACCOUNT\s*(?:NO\.?|NUMBER)?\s*[:\-]?\s*(\d[\d ]{7,20}\d)", RegexOptions.IgnoreCase);
        if (acc.Success)
        {
            var d = acc.Groups[1].Value.Replace(" ", "");
            if (d.Length is >= 9 and <= 18) f["accountNumber"] = d;
        }

        var holder = Regex.Match(text, @"(?:ACCOUNT\s*HOLDER(?:'?S)?\s*NAME|A\/?C\s*HOLDER|CUSTOMER\s*NAME|NAME)\s*[:\-]\s*([A-Za-z .]{3,50})", RegexOptions.IgnoreCase);
        if (holder.Success)
        {
            var h = holder.Groups[1].Value.Trim(' ', '.');
            if (h.Count(char.IsLetter) >= 3)
                f["accountHolderName"] = string.Join(' ', h.Split(' ', StringSplitOptions.RemoveEmptyEntries).Select(Title));
        }

        var branch = Regex.Match(text, @"BRANCH(?:\s*NAME)?\s*[:\-]\s*([A-Za-z0-9 .,&\-]{3,60})", RegexOptions.IgnoreCase);
        if (branch.Success) f["branchName"] = branch.Groups[1].Value.Trim(' ', '.', ',');
    }

    // ── Shared helpers ─────────────────────────────────────────────────────

    private static List<string> Lines(string text) =>
        text.Split('\n').Select(l => l.Trim()).Where(l => l.Length > 0).ToList();

    private static readonly string[] DateFormats = { "dd/MM/yyyy", "d/M/yyyy", "dd-MM-yyyy", "d-M-yyyy", "dd.MM.yyyy" };

    /// <summary>Finds a date of birth (dd/mm/yyyy) and returns it as yyyy-MM-dd for the date input.</summary>
    private static string? FindDate(string text)
    {
        foreach (Match m in Regex.Matches(text, @"\b(\d{1,2})\s*[/\-.]\s*(\d{1,2})\s*[/\-.]\s*((?:19|20)\d{2})\b"))
        {
            var s = $"{m.Groups[1].Value}/{m.Groups[2].Value}/{m.Groups[3].Value}";
            if (DateTime.TryParseExact(s, new[] { "d/M/yyyy" }, CultureInfo.InvariantCulture, DateTimeStyles.None, out var dt)
                && dt < DateTime.Today && dt.Year >= 1900)
                return dt.ToString("yyyy-MM-dd");
        }
        return null;
    }

    public void Dispose()
    {
        lock (_lock) { _engine?.Dispose(); _engine = null; }
    }
}
