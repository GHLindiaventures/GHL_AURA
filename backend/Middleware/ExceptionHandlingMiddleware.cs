using System.Net;
using System.Text.Json;
using backend.DTOs.Common;
using Microsoft.EntityFrameworkCore;

namespace backend.Middleware;

/// <summary>
/// Thrown when the caller is authenticated but may not touch the requested tenant/resource.
/// Mapped to HTTP 403 by <see cref="ExceptionHandlingMiddleware"/>.
/// </summary>
public class ForbiddenAccessException : Exception
{
    public ForbiddenAccessException(string message) : base(message) { }
}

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
        catch (OperationCanceledException) when (context.RequestAborted.IsCancellationRequested)
        {
            // The client went away (navigation, tab closed, timeout). Not a server fault: do not log as an error.
            _logger.LogDebug("Request {Method} {Path} cancelled by the client", context.Request.Method, context.Request.Path);
            if (!context.Response.HasStarted)
            {
                context.Response.StatusCode = 499;
            }
        }
        catch (Exception ex)
        {
            var (status, clientMessage) = Classify(ex);

            if (status >= 500)
            {
                // Full exception (incl. inner exceptions and stack trace) goes to the structured log only.
                _logger.LogError(ex, "Unhandled exception for {Method} {Path} (traceId {TraceId})",
                    context.Request.Method, context.Request.Path, context.TraceIdentifier);
            }
            else
            {
                _logger.LogWarning("{Status} for {Method} {Path} (traceId {TraceId}): {Message}",
                    status, context.Request.Method, context.Request.Path, context.TraceIdentifier, ex.Message);
            }

            if (context.Response.HasStarted)
            {
                throw;
            }

            await WriteResponseAsync(context, ex, status, clientMessage);
        }
    }

    /// <summary>Maps well-known exception types to an HTTP status and a message that is safe to show to clients.</summary>
    private static (int Status, string? ClientMessage) Classify(Exception ex) => ex switch
    {
        ForbiddenAccessException f => (StatusCodes.Status403Forbidden, f.Message),
        // Message is not echoed: file-system UnauthorizedAccessExceptions carry server paths.
        UnauthorizedAccessException => (StatusCodes.Status403Forbidden, "You do not have access to this resource."),
        KeyNotFoundException => (StatusCodes.Status404NotFound, "The requested record was not found."),
        DbUpdateConcurrencyException => (StatusCodes.Status409Conflict,
            "This record was changed by someone else. Reload it and try again."),
        DbUpdateException db when IsUniqueViolation(db) => (StatusCodes.Status409Conflict,
            "A record with the same details already exists."),
        _ => (StatusCodes.Status500InternalServerError, null)
    };

    private static bool IsUniqueViolation(DbUpdateException ex) =>
        ex.InnerException is Npgsql.PostgresException pg && pg.SqlState == Npgsql.PostgresErrorCodes.UniqueViolation;

    private async Task WriteResponseAsync(HttpContext context, Exception exception, int status, string? clientMessage)
    {
        context.Response.Clear();
        context.Response.ContentType = "application/json";
        context.Response.StatusCode = status;

        var traceId = context.TraceIdentifier;
        ApiResponse<object> response;

        if (clientMessage != null)
        {
            response = ApiResponse<object>.FailureResult(clientMessage, new List<string> { $"traceId: {traceId}" });
        }
        else if (_environment.IsDevelopment())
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
