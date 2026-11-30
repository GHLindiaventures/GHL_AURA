using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;

namespace backend.Controllers.Jamin;

/// <summary>Restricts Jamin-specific endpoints to the Jamin tenant, including platform admins.</summary>
[JaminTenantFilter]
public abstract class JaminTenantControllerBase : ControllerBase
{
    protected const int JaminCompanyId = 2;

    /// <summary>
    /// True when the exception (or any inner exception) is a PostgreSQL serialization failure (40001)
    /// or unique violation (23505) - i.e. another request won the race for the same plot/booking.
    /// </summary>
    protected static bool IsConcurrencyConflict(Exception ex)
    {
        for (Exception? e = ex; e != null; e = e.InnerException)
        {
            if (e is Npgsql.PostgresException pg && (pg.SqlState == "40001" || pg.SqlState == "23505"))
                return true;
        }
        return false;
    }
}

/// <summary>Action filter that enforces Jamin tenant scoping.</summary>
public class JaminTenantFilterAttribute : ActionFilterAttribute
{
    public override void OnActionExecuting(ActionExecutingContext context)
    {
        var user = context.HttpContext.User;
        if (user.Identity == null || !user.Identity.IsAuthenticated)
        {
            base.OnActionExecuting(context);
            return;
        }

        var isSuperAdmin = user.IsInRole("super_admin") || user.IsInRole("SuperAdmin");
        var companyClaim = user.FindFirst("company_id")?.Value
                        ?? user.FindFirst("companyId")?.Value
                        ?? user.FindFirst("tenant_id")?.Value;

        if (!isSuperAdmin && (!int.TryParse(companyClaim, out var companyId) || companyId != 2))
        {
            context.Result = new ForbidResult();
            return;
        }

        base.OnActionExecuting(context);
    }
}
