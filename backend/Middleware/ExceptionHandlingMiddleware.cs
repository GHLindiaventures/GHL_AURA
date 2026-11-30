using System.Net;
using System.Text.Json;
using backend.DTOs.Common;

namespace backend.Middleware;

public class ExceptionHandlingMiddleware
{
    private readonly RequestDelegate _next;
    private readonly ILogger<ExceptionHandlingMiddleware> _logger;
    private readonly IHostEnvironment _environment;

    public ExceptionHandlingMiddleware(RequestDelegate next, ILogger<ExceptionHandlingMiddleware> logger, IHostEnvironment environment)
    {
        _next = next;
        _logger = logger;
        _environment = environment;
    }

    public async Task InvokeAsync(HttpContext context)
    {
        try
        {
            await _next(context);
        }
        catch (Exception ex)
        {
            // Full exception (incl. inner exceptions and stack trace) goes to the structured log only.
            _logger.LogError(ex, "Unhandled exception for {Method} {Path} (traceId {TraceId})",
                context.Request.Method, context.Request.Path, context.TraceIdentifier);

            if (context.Response.HasStarted)
            {
                throw;
            }

            await HandleExceptionAsync(context, ex);
        }
    }

    private async Task HandleExceptionAsync(HttpContext context, Exception exception)
    {
        context.Response.Clear();
        context.Response.ContentType = "application/json";
        context.Response.StatusCode = (int)HttpStatusCode.InternalServerError;

        var traceId = context.TraceIdentifier;
        ApiResponse<object> response;

        if (_environment.IsDevelopment())
        {
            var errors = new List<string> { exception.Message };
            var inner = exception.InnerException;
            while (inner != null)
            {
                errors.Add(inner.Message);
                inner = inner.InnerException;
            }
            errors.Add($"traceId: {traceId}");
            response = ApiResponse<object>.FailureResult(exception.Message, errors);
        }
        else
        {
            // Never leak exception details (SQL, file paths, internals) to clients outside Development.
            response = ApiResponse<object>.FailureResult(
                $"An unexpected error occurred. Please try again or contact support with reference {traceId}.",
                new List<string> { $"traceId: {traceId}" });
        }

        var json = JsonSerializer.Serialize(response, new JsonSerializerOptions
        {
            PropertyNamingPolicy = JsonNamingPolicy.CamelCase
        });

        await context.Response.WriteAsync(json);
    }
}
