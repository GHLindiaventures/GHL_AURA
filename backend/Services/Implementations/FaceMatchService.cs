using OpenCvSharp;
using OpenCvSharp.Dnn;

namespace backend.Services.Implementations;

public class FaceCompareItemDto
{
    /// <summary>"PAN card" or "Aadhaar card".</summary>
    public string Against { get; set; } = string.Empty;
    /// <summary>"match" | "mismatch" | "uncertain" | "skipped"</summary>
    public string Verdict { get; set; } = "uncertain";
    /// <summary>Similarity of the two faces as 0-100 (cosine score x 100).</summary>
    public int Confidence { get; set; }
    public string Reason { get; set; } = string.Empty;
}

public class FaceMatchResultDto
{
    public bool Available { get; set; }
    public string Model { get; set; } = string.Empty;
    public string Message { get; set; } = string.Empty;
    public List<FaceCompareItemDto> Comparisons { get; set; } = new();
}

public interface IFaceMatchService
{
    Task<FaceMatchResultDto> CompareAsync(string? selfieUrl, string? panUrl, string? aadhaarUrl, CancellationToken ct = default);
}

/// <summary>
/// Compares the selfie / passport photo with the photo on the PAN and Aadhaar documents with OpenCV's YuNet (face finder)
/// and SFace (face recognition) models. Both run on this server's CPU: no photo leaves the system and there is no cost.
/// The result is a suggestion for the verifier, never an automatic approval, and it is not a liveness check.
/// </summary>
public sealed class FaceMatchService : IFaceMatchService, IDisposable
{
    // OpenCV's published SFace cosine threshold: scores at or above it are the same person.
    private const double MatchThreshold = 0.363;
    // Between this and the threshold the faces are alike but the photos are not good enough to be sure.
    private const double BorderlineFloor = 0.28;
    private const long MaxImageBytes = 8 * 1024 * 1024;
    private const int MaxSide = 1600;

    private readonly IWebHostEnvironment _env;
    private readonly IConfiguration _config;
    private readonly ILogger<FaceMatchService> _logger;
    private readonly object _gate = new();
    private string? _detectorPath;
    private Net? _recognizer;
    private string? _loadError;

    public FaceMatchService(IWebHostEnvironment env, IConfiguration config, ILogger<FaceMatchService> logger)
    {
        _env = env;
        _config = config;
        _logger = logger;
    }

    public async Task<FaceMatchResultDto> CompareAsync(string? selfieUrl, string? panUrl, string? aadhaarUrl, CancellationToken ct = default)
    {
        var result = new FaceMatchResultDto { Model = "OpenCV YuNet + SFace (local)" };

        var selfie = await LoadImageAsync(selfieUrl, ct);
        if (selfie == null)
        {
            result.Message = "There is no selfie / passport photo image to compare. Upload the live selfie first.";
            return result;
        }

        var targets = new List<(string Name, byte[]? Image, string? Url)>
        {
            ("PAN card", await LoadImageAsync(panUrl, ct), panUrl),
            ("Aadhaar card", await LoadImageAsync(aadhaarUrl, ct), aadhaarUrl),
        };

        foreach (var (name, image, url) in targets)
        {
            if (image == null)
            {
                result.Comparisons.Add(new FaceCompareItemDto
                {
                    Against = name,
                    Verdict = "skipped",
                    Reason = string.IsNullOrWhiteSpace(url)
                        ? $"No {name} document uploaded."
                        : $"The {name} file is not an image (for example a PDF), so it can't be compared here."
                });
                continue;
            }

            try
            {
                var item = await Task.Run(() => CompareOne(name, selfie, image), ct);
                if (_loadError != null)
                {
                    result.Message = _loadError;
                    result.Comparisons.Clear();
                    return result;
                }
                result.Available = true;
                result.Comparisons.Add(item);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                _logger.LogWarning(ex, "[FaceMatch] comparison failed for {Name}", name);
                result.Available = true;
                result.Comparisons.Add(new FaceCompareItemDto { Against = name, Verdict = "uncertain", Reason = "The images could not be processed." });
            }
        }

        if (string.IsNullOrEmpty(result.Message) && result.Comparisons.All(c => c.Verdict == "skipped"))
            result.Message = "No identity-document image could be compared.";
        return result;
    }

    private FaceCompareItemDto CompareOne(string name, byte[] selfieBytes, byte[] documentBytes)
    {
        // The OpenCV models are not thread-safe: one comparison at a time.
        lock (_gate)
        {
            if (!EnsureModels()) return new FaceCompareItemDto { Against = name };

            using var selfie = Decode(selfieBytes);
            using var document = Decode(documentBytes);
            if (selfie == null || document == null)
                return new FaceCompareItemDto { Against = name, Verdict = "uncertain", Reason = "One of the files could not be read as an image." };

            using var selfieFeature = FaceFeature(selfie);
            if (selfieFeature == null)
                return new FaceCompareItemDto { Against = name, Verdict = "uncertain", Reason = "No clear face was found in the selfie. Retake it facing the camera in good light." };

            using var docFeature = FaceFeature(document);
            if (docFeature == null)
                return new FaceCompareItemDto { Against = name, Verdict = "uncertain", Reason = $"No clear face was found on the {name}. The photo may be too small or blurry." };

            var score = Cosine(selfieFeature, docFeature);
            var percent = (int)Math.Round(Math.Clamp(score, 0, 1) * 100);

            string verdict;
            string reason;
            if (score >= MatchThreshold)
            {
                verdict = "match";
                reason = $"Similarity {score:0.00} is above the {MatchThreshold:0.00} limit for the same person.";
            }
            else if (score >= BorderlineFloor)
            {
                verdict = "uncertain";
                reason = $"Similarity {score:0.00} is close to the {MatchThreshold:0.00} limit. Check the two photos yourself.";
            }
            else
            {
                verdict = "mismatch";
                reason = $"Similarity {score:0.00} is well below the {MatchThreshold:0.00} limit for the same person.";
            }
            return new FaceCompareItemDto { Against = name, Verdict = verdict, Confidence = percent, Reason = reason };
        }
    }

    /// <summary>Finds the most prominent face and returns its SFace feature vector (null when there is no face).</summary>
    private Mat? FaceFeature(Mat image)
    {
        // The finder is created for this image's size (a small 100 KB model, so this is cheap).
        using var detector = FaceDetectorYN.Create(_detectorPath!, "", new Size(image.Width, image.Height), 0.6f, 0.3f, 5000);
        using var faces = new Mat();
        detector.Detect(image, faces);
        if (faces.Rows == 0) return null;

        // Each row: x, y, w, h, 10 landmark values, score. Take the biggest face (the portrait on an ID, not a tiny ghost image).
        var best = 0;
        var bestArea = -1.0;
        for (var i = 0; i < faces.Rows; i++)
        {
            var area = faces.At<float>(i, 2) * faces.At<float>(i, 3);
            if (area > bestArea) { bestArea = area; best = i; }
        }

        // Align the face to the standard 112x112 template with the 5 landmarks (eyes, nose, mouth corners), as OpenCV's SFace does.
        var landmarks = new Point2f[5];
        for (var k = 0; k < 5; k++)
            landmarks[k] = new Point2f(faces.At<float>(best, 4 + 2 * k), faces.At<float>(best, 5 + 2 * k));
        using var transform = Cv2.EstimateAffinePartial2D(InputArray.Create(landmarks), InputArray.Create(AlignTemplate));
        if (transform == null || transform.Empty()) return null;
        using var aligned = new Mat();
        Cv2.WarpAffine(image, aligned, transform, new Size(112, 112), InterpolationFlags.Linear, BorderTypes.Constant);

        using var blob = CvDnn.BlobFromImage(aligned, 1.0, new Size(112, 112), new Scalar(0, 0, 0), true, false);
        _recognizer!.SetInput(blob);
        using var output = _recognizer.Forward();
        return output.Reshape(1, 1).Clone();
    }

    private static double Cosine(Mat a, Mat b)
    {
        var x = Normalised(a);
        var y = Normalised(b);
        if (x.Length != y.Length || x.Length == 0) return 0;
        double dot = 0;
        for (var i = 0; i < x.Length; i++) dot += x[i] * y[i];
        return dot;
    }

    private static float[] Normalised(Mat m)
    {
        m.GetArray(out float[] v);
        double norm = 0;
        foreach (var f in v) norm += f * f;
        norm = Math.Sqrt(norm);
        if (norm < 1e-9) return Array.Empty<float>();
        for (var i = 0; i < v.Length; i++) v[i] = (float)(v[i] / norm);
        return v;
    }

    // Standard 112x112 face template (left eye, right eye, nose, left mouth corner, right mouth corner).
    private static readonly Point2f[] AlignTemplate =
    {
        new(38.2946f, 51.6963f), new(73.5318f, 51.5014f), new(56.0252f, 71.7366f), new(41.5493f, 92.3655f), new(70.7299f, 92.2041f),
    };

    private static Mat? Decode(byte[] bytes)
    {
        var mat = Cv2.ImDecode(bytes, ImreadModes.Color);
        if (mat == null || mat.Empty()) { mat?.Dispose(); return null; }
        var longest = Math.Max(mat.Width, mat.Height);
        if (longest <= MaxSide) return mat;
        var scale = (double)MaxSide / longest;
        var small = new Mat();
        Cv2.Resize(mat, small, new Size((int)(mat.Width * scale), (int)(mat.Height * scale)));
        mat.Dispose();
        return small;
    }

    private bool EnsureModels()
    {
        if (_detectorPath != null && _recognizer != null) return true;

        var dir = _config["FaceMatch:ModelDir"];
        if (string.IsNullOrWhiteSpace(dir)) dir = Path.Combine(AppContext.BaseDirectory, "FaceModels");
        else if (!Path.IsPathRooted(dir)) dir = Path.Combine(AppContext.BaseDirectory, dir);

        var detectorFile = Path.Combine(dir, _config["FaceMatch:DetectorModel"] ?? "face_detection_yunet_2023mar_int8.onnx");
        var recognizerFile = Path.Combine(dir, _config["FaceMatch:RecognizerModel"] ?? "face_recognition_sface_2021dec.onnx");

        if (!File.Exists(detectorFile) || !File.Exists(recognizerFile))
        {
            _loadError = $"The face models were not found in {dir}. Put face_detection_yunet_2023mar_int8.onnx and face_recognition_sface_2021dec.onnx there.";
            _logger.LogWarning("[FaceMatch] {Error}", _loadError);
            return false;
        }

        try
        {
            _recognizer = CvDnn.ReadNetFromOnnx(recognizerFile);
            _detectorPath = detectorFile;
            _loadError = null;
            return true;
        }
        catch (Exception ex)
        {
            _loadError = "The face models could not be loaded: " + ex.Message;
            _logger.LogError(ex, "[FaceMatch] model load failed");
            return false;
        }
    }

    /// <summary>Loads an image from a data: URI or from this server's own /uploads folder. Anything else is not fetched.</summary>
    private async Task<byte[]?> LoadImageAsync(string? url, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(url)) return null;
        var clean = url.Trim();

        if (clean.StartsWith("data:image/", StringComparison.OrdinalIgnoreCase))
        {
            var comma = clean.IndexOf(',');
            if (comma < 0) return null;
            try
            {
                var bytes = Convert.FromBase64String(clean[(comma + 1)..]);
                return bytes.Length > 0 && bytes.Length <= MaxImageBytes ? bytes : null;
            }
            catch (FormatException) { return null; }
        }

        var marker = "/uploads/";
        var idx = clean.IndexOf(marker, StringComparison.OrdinalIgnoreCase);
        if (idx < 0) return null;

        // Only the file name is used, so a crafted URL can't walk out of the uploads folder.
        var fileName = Path.GetFileName(Uri.UnescapeDataString(clean[(idx + marker.Length)..].Split('?', '#')[0]));
        var ext = Path.GetExtension(fileName).ToLowerInvariant();
        if (string.IsNullOrEmpty(fileName) || ext is not (".jpg" or ".jpeg" or ".png" or ".webp")) return null;

        var uploads = Path.Combine(_env.WebRootPath ?? Path.Combine(Directory.GetCurrentDirectory(), "wwwroot"), "uploads");
        var path = Path.Combine(uploads, fileName);
        if (!File.Exists(path)) return null;
        var info = new FileInfo(path);
        if (info.Length == 0 || info.Length > MaxImageBytes) return null;
        return await File.ReadAllBytesAsync(path, ct);
    }

    public void Dispose()
    {
        _recognizer?.Dispose();
    }
}
