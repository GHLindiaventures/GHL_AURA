namespace backend.Middleware;

/// <summary>
/// Adds baseline security headers to every response. The strict API CSP is not applied to the
/// Swagger UI (Development only) and does not overwrite the stronger headers that the static-file
/// handler sets for /uploads.
/// </summary>
public class SecurityHeadersMiddleware
{
    private const string ApiContentSecurityPolicy = "default-src 'none'; frame-ancestors 'none'";

    private readonly RequestDelegate _next;

    public SecurityHeadersMiddleware(RequestDelegate next)
    {
        _next = next;
    }

    public Task InvokeAsync(HttpContext context)
    {
        var path = context.Request.Path;
        var isSwagger = path.StartsWithSegments("/swagger");

        context.Response.OnStarting(() =>
        {
            var headers = context.Response.Headers;
            headers["X-Content-Type-Options"] = "nosniff";
            headers["X-Frame-Options"] = "DENY";
            headers["Referrer-Policy"] = "no-referrer";
            headers["Permissions-Policy"] = "camera=(), geolocation=(), payment=(), usb=(), interest-cohort=()";

            // Only set the API CSP when nothing more specific (e.g. the /uploads sandbox CSP) was set.
            if (!isSwagger && !headers.ContainsKey("Content-Security-Policy"))
            {
                headers["Content-Security-Policy"] = ApiContentSecurityPolicy;
            }
            return Task.CompletedTask;
        });

        return _next(context);
    }
}
