using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Authorization;
using Microsoft.EntityFrameworkCore;
using backend.Data;
using backend.Models.Entities;
using backend.DTOs.Documents;
using System.Security.Claims;

namespace backend.Controllers
{
    [ApiController]
    [Route("api/[controller]")]
    [Authorize]
    public class DocumentsController : ControllerBase
    {
        private readonly ApplicationDbContext _context;
        private readonly IWebHostEnvironment _env;

        private static readonly HashSet<string> AllowedExtensions = new(StringComparer.OrdinalIgnoreCase)
        {
            ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".csv", ".ppt", ".pptx",
            ".txt", ".png", ".jpg", ".jpeg", ".webp"
        };
        private const long MaxUploadSizeBytes = 25 * 1024 * 1024; // 25 MB

        public DocumentsController(ApplicationDbContext context, IWebHostEnvironment env)
        {
            _context = context;
            _env = env;
        }

        private bool IsSuperAdmin()
        {
            var userRole = User.FindFirstValue(ClaimTypes.Role) ?? User.FindFirstValue("role") ?? "";
            return userRole.Equals("super_admin", StringComparison.OrdinalIgnoreCase);
        }

        private int? GetCallerCompanyId()
        {
            var claim = User.FindFirst("company_id")?.Value ?? User.FindFirst("companyId")?.Value;
            return int.TryParse(claim, out var id) ? id : null;
        }

        /// <summary>
        /// Company aliases the caller may act on. Only super_admin may target another company via the
        /// client-supplied entityId; everyone else is pinned to the company in their token.
        /// Returns null when a non-super-admin caller has no company.
        /// </summary>
        private List<string>? GetAuthorizedCompanyAliases(string? requestedEntityId)
        {
            if (IsSuperAdmin()) return GetCompanyAliases(requestedEntityId);
            var companyId = GetCallerCompanyId();
            return companyId.HasValue ? GetCompanyAliases(companyId.Value.ToString()) : null;
        }

        /// <summary>
        /// Verifies that a non-company entity (lead, customer, booking, ...) belongs to the caller's company.
        /// Super admins may access any entity. Unknown entity types are denied for everyone else.
        /// </summary>
        private async Task<bool> EntityBelongsToCallerAsync(string? entityType, string? entityId, bool forWrite)
        {
            if (IsSuperAdmin()) return true;
            var type = (entityType ?? "").Trim().ToLowerInvariant();

            // Platform documents are published by super admins; company users may read them only.
            if (type == "platform") return !forWrite;

            var companyId = GetCallerCompanyId();
            if (!companyId.HasValue || !int.TryParse(entityId, out var id)) return false;
            var cid = companyId.Value;

            return type switch
            {
                "lead" => await _context.Leads.AnyAsync(x => x.Id == id && x.CompanyId == cid),
                "customer" => await _context.Customers.AnyAsync(x => x.Id == id && x.CompanyId == cid),
                "investor" => await _context.Investors.AnyAsync(x => x.Id == id && x.CompanyId == cid),
                "consultation" => await _context.Consultations.AnyAsync(x => x.Id == id && x.CompanyId == cid),
                "booking" or "jamin_booking" => await _context.JaminBookings.AnyAsync(x => x.Id == id && x.CompanyId == cid),
                "jamin_plot" => await _context.JaminPlots.AnyAsync(x => x.Id == id && x.CompanyId == cid),
                "jamin_project" => await _context.JaminProjects.AnyAsync(x => x.Id == id && x.CompanyId == cid),
                "deal" or "ghl_deal" => await _context.GhlDeals.AnyAsync(x => x.Id == id && x.CompanyId == cid),
                _ => false
            };
        }

        private List<string> GetCompanyAliases(string? entityId)
        {
            var userCompanyId = User.FindFirst("company_id")?.Value 
                             ?? User.FindFirst("companyId")?.Value;

            var target = !string.IsNullOrWhiteSpace(entityId) ? entityId.Trim().ToLowerInvariant() : (userCompanyId ?? "1");

            if (target == "1" || target == "ghl" || target.Contains("ghl"))
            {
                return new List<string> { "1", "ghl", "t-ghl-01", "t-ghl-1" };
            }
            if (target == "2" || target == "jamin" || target.Contains("jamin"))
            {
                return new List<string> { "2", "jamin", "t-jamin-02", "t-jamin-2" };
            }

            return new List<string> { target, target.ToLowerInvariant() };
        }

        private async Task<bool> CheckPermissionAsync(string permission)
        {
            var userRole = User.FindFirstValue(ClaimTypes.Role) ?? User.FindFirstValue("role") ?? "";
            if (userRole.Equals("super_admin", StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }

            if (User.Claims.Any(c => c.Type == "permission" && c.Value == permission))
            {
                return true;
            }

            var userIdClaim = User.FindFirstValue(ClaimTypes.NameIdentifier) ?? User.FindFirstValue("userId");
            if (int.TryParse(userIdClaim, out var uId))
            {
                var perms = await _context.Users
                    .Where(u => u.Id == uId)
                    .Select(u => u.Role.Permissions)
                    .FirstOrDefaultAsync();

                if (perms != null && perms.Contains(permission))
                {
                    return true;
                }
            }

            return false;
        }

        [HttpGet]
        public async Task<IActionResult> GetDocuments([FromQuery] string entityType, [FromQuery] string? entityId)
        {
            if (!await CheckPermissionAsync("documents.view"))
            {
                return StatusCode(StatusCodes.Status403Forbidden, new { success = false, message = "Access denied. Missing documents.view permission." });
            }
            IQueryable<Document> query = _context.Documents;

            if (string.Equals(entityType, "company", StringComparison.OrdinalIgnoreCase))
            {
                var userRole = User.FindFirstValue(ClaimTypes.Role) ?? User.FindFirstValue("role") ?? "";
                var isCompanyOrSuperAdmin = userRole.Equals("company_admin", StringComparison.OrdinalIgnoreCase) 
                                         || userRole.Equals("super_admin", StringComparison.OrdinalIgnoreCase)
                                         || userRole.Equals("admin", StringComparison.OrdinalIgnoreCase);

                var aliases = GetAuthorizedCompanyAliases(entityId);
                if (aliases == null)
                {
                    return StatusCode(StatusCodes.Status403Forbidden, new { success = false, message = "Access denied." });
                }
                query = query.Where(d => 
                    (d.EntityType.ToLower() == "company" && aliases.Contains(d.EntityId.ToLower())) ||
                    (d.IsPlatformShared && (d.EntityId.ToLower() == "all" || aliases.Contains(d.EntityId.ToLower())))
                );

                if (!isCompanyOrSuperAdmin)
                {
                    query = query.Where(d => d.TargetAudience == "all_users");
                }
            }
            else
            {
                if (!await EntityBelongsToCallerAsync(entityType, entityId, forWrite: false))
                {
                    return StatusCode(StatusCodes.Status403Forbidden, new { success = false, message = "Access denied." });
                }
                query = query.Where(d => d.EntityType == entityType && d.EntityId == (entityId ?? ""));
            }

            var docs = await query
                .OrderByDescending(d => d.UploadedAt)
                .ToListAsync();

            var dtos = docs.Select(d => new DocumentDto
            {
                Id = d.Id.ToString(),
                Name = d.Name,
                Size = d.Size,
                Type = d.Type,
                UploadedBy = d.UploadedBy,
                UploadedAt = d.UploadedAt.ToString("dd MMM yyyy"),
                Category = d.Category,
                EntityType = d.EntityType,
                EntityId = d.EntityId,
                FileUrl = d.FileUrl,
                TargetAudience = d.TargetAudience,
                IsPlatformShared = d.IsPlatformShared,
                Description = d.Description,
                TargetTenantName = d.IsPlatformShared ? (d.EntityId == "all" ? "All Companies (Global)" : "Shared from Super Admin") : null
            });

            return Ok(new { success = true, data = dtos, message = "" });
        }

        [HttpPost]
        public async Task<IActionResult> UploadDocument([FromForm] CreateDocumentDto dto)
        {
            if (!await CheckPermissionAsync("documents.manage"))
            {
                return StatusCode(StatusCodes.Status403Forbidden, new { success = false, message = "Access denied. Missing documents.manage permission." });
            }
            var userName = User.FindFirstValue(ClaimTypes.Name) ?? "Unknown User";
            string? fileUrl = null;

            var fileName = !string.IsNullOrWhiteSpace(dto.Name)
                ? dto.Name
                : (dto.File != null ? Path.GetFileName(dto.File.FileName) : "Unnamed Document");

            var fileType = !string.IsNullOrWhiteSpace(dto.Type)
                ? dto.Type
                : (dto.File != null ? dto.File.ContentType : "application/octet-stream");

            var fileSize = dto.Size;
            if (string.IsNullOrWhiteSpace(fileSize) && dto.File != null)
            {
                fileSize = FormatFileSize(dto.File.Length);
            }
            if (string.IsNullOrWhiteSpace(fileSize))
            {
                fileSize = "0 B";
            }

            var entityTypeNormalized = dto.EntityType ?? "general";
            var entityIdNormalized = dto.EntityId ?? "0";
            if (string.Equals(entityTypeNormalized, "company", StringComparison.OrdinalIgnoreCase))
            {
                var aliases = GetAuthorizedCompanyAliases(entityIdNormalized);
                if (aliases == null)
                {
                    return StatusCode(StatusCodes.Status403Forbidden, new { success = false, message = "Access denied." });
                }
                entityIdNormalized = aliases[0]; // Store normalized e.g. "1" or "2"
            }
            else if (!await EntityBelongsToCallerAsync(entityTypeNormalized, entityIdNormalized, forWrite: true))
            {
                return StatusCode(StatusCodes.Status403Forbidden, new { success = false, message = "Access denied: the target record does not belong to your company." });
            }

            // Only super admins may publish platform-shared documents.
            var isPlatformShared = IsSuperAdmin() && (dto.IsPlatformShared ?? false);

            if (dto.File != null && dto.File.Length > 0)
            {
                if (dto.File.Length > MaxUploadSizeBytes)
                {
                    return BadRequest(new { success = false, message = "File size exceeds the 25 MB limit." });
                }

                var ext = Path.GetExtension(dto.File.FileName);
                if (string.IsNullOrWhiteSpace(ext) || !AllowedExtensions.Contains(ext))
                {
                    return BadRequest(new { success = false, message = $"File extension '{ext}' is not allowed for security reasons. Allowed formats: {string.Join(", ", AllowedExtensions)}" });
                }

                var uploadsFolder = Path.Combine(_env.WebRootPath ?? Path.Combine(Directory.GetCurrentDirectory(), "wwwroot"), "uploads");
                if (!Directory.Exists(uploadsFolder))
                {
                    Directory.CreateDirectory(uploadsFolder);
                }

                var uniqueFileName = Guid.NewGuid().ToString("N") + ext;
                var filePath = Path.Combine(uploadsFolder, uniqueFileName);

                using (var stream = new FileStream(filePath, FileMode.Create))
                {
                    await dto.File.CopyToAsync(stream);
                }

                var request = HttpContext.Request;
                var baseUrl = $"{request.Scheme}://{request.Host}{request.PathBase}";
                fileUrl = $"{baseUrl}/uploads/{uniqueFileName}";
            }
            
            var doc = new Document
            {
                Name = fileName,
                Size = fileSize,
                Type = fileType,
                Category = !string.IsNullOrWhiteSpace(dto.Category) ? dto.Category : "Other",
                EntityType = entityTypeNormalized,
                EntityId = entityIdNormalized,
                UploadedBy = userName,
                UploadedAt = DateTime.UtcNow,
                FileUrl = fileUrl,
                TargetAudience = !string.IsNullOrWhiteSpace(dto.TargetAudience) ? dto.TargetAudience : "all_users",
                IsPlatformShared = isPlatformShared,
                Description = dto.Description
            };

            _context.Documents.Add(doc);
            await _context.SaveChangesAsync();

            var resultDto = new DocumentDto
            {
                Id = doc.Id.ToString(),
                Name = doc.Name,
                Size = doc.Size,
                Type = doc.Type,
                UploadedBy = doc.UploadedBy,
                UploadedAt = doc.UploadedAt.ToString("dd MMM yyyy"),
                Category = doc.Category,
                EntityType = doc.EntityType,
                EntityId = doc.EntityId,
                FileUrl = doc.FileUrl,
                TargetAudience = doc.TargetAudience,
                IsPlatformShared = doc.IsPlatformShared,
                Description = doc.Description,
                TargetTenantName = doc.IsPlatformShared ? (doc.EntityId == "all" ? "All Companies (Global)" : "Shared from Super Admin") : null
            };

            return Ok(new { success = true, data = resultDto, message = "Document uploaded successfully." });
        }

        private static string FormatFileSize(long bytes)
        {
            if (bytes == 0) return "0 B";
            if (bytes < 1024) return $"{bytes} B";
            if (bytes < 1024 * 1024) return $"{(bytes / 1024.0):F1} KB";
            if (bytes < 1024 * 1024 * 1024) return $"{(bytes / (1024.0 * 1024.0)):F1} MB";
            return $"{(bytes / (1024.0 * 1024.0 * 1024.0)):F1} GB";
        }

        [HttpDelete("{id}")]
        public async Task<IActionResult> DeleteDocument(string id)
        {
            if (!await CheckPermissionAsync("documents.manage"))
            {
                return StatusCode(StatusCodes.Status403Forbidden, new { success = false, message = "Access denied. Missing documents.manage permission." });
            }
            if (!int.TryParse(id, out var docId))
            {
                return Ok(new { success = true, message = "Document removed successfully" });
            }

            var doc = await _context.Documents.FindAsync(docId);
            if (doc == null) return NotFound(new { success = false, message = "Document not found" });

            // Enforce tenant isolation & ownership
            var userRole = User.FindFirstValue(ClaimTypes.Role) ?? User.FindFirstValue("role") ?? "";
            var isSuperAdmin = userRole.Equals("super_admin", StringComparison.OrdinalIgnoreCase);

            if (!isSuperAdmin)
            {
                if (doc.IsPlatformShared)
                {
                    return StatusCode(StatusCodes.Status403Forbidden, new { success = false, message = "Access denied: Platform-shared documents cannot be deleted by company users." });
                }

                if (string.Equals(doc.EntityType, "company", StringComparison.OrdinalIgnoreCase))
                {
                    var userCompanyAliases = GetAuthorizedCompanyAliases(null);
                    if (userCompanyAliases == null || !userCompanyAliases.Contains(doc.EntityId.ToLowerInvariant()))
                    {
                        return StatusCode(StatusCodes.Status403Forbidden, new { success = false, message = "Access denied: You cannot delete documents from another company." });
                    }
                }
                else if (!await EntityBelongsToCallerAsync(doc.EntityType, doc.EntityId, forWrite: true))
                {
                    return StatusCode(StatusCodes.Status403Forbidden, new { success = false, message = "Access denied: You cannot delete documents from another company." });
                }
            }

            if (!string.IsNullOrEmpty(doc.FileUrl))
            {
                try
                {
                    var uri = new Uri(doc.FileUrl);
                    var fileName = Path.GetFileName(uri.LocalPath);
                    var uploadsFolder = Path.Combine(_env.WebRootPath ?? Path.Combine(Directory.GetCurrentDirectory(), "wwwroot"), "uploads");
                    var filePath = Path.Combine(uploadsFolder, fileName);
                    if (System.IO.File.Exists(filePath))
                    {
                        System.IO.File.Delete(filePath);
                    }
                }
                catch { }
            }

            _context.Documents.Remove(doc);
            await _context.SaveChangesAsync();

            return Ok(new { success = true, message = "Document removed successfully" });
        }
    }
}
