const ApiError = require("../../error/ApiError");
const RolePermissionService = require("../modules/rolePermission/rolePermission.service");
const { isPrivilegedRole, canAccess } = require("../../helpers/dashboardAccess");

const loadPermissions = async (req) => {
  if (!req.user) {
    throw new ApiError(401, "You are not authorized");
  }

  if (!req.menuPermissions) {
    req.menuPermissions =
      await RolePermissionService.getEffectiveMenuPermissions(req.user.role);
  }

  return req.menuPermissions;
};

const requireMenuPermission =
  (requiredPermission) => async (req, res, next) => {
    try {
      const permissions = await loadPermissions(req);

      if (
        !RolePermissionService.hasMenuPermission(
          permissions,
          requiredPermission,
        )
      ) {
        return next(new ApiError(403, "Permission denied"));
      }

      return next();
    } catch (error) {
      return next(error);
    }
  };

const requireAnyPermission =
  (requiredPermissions = []) =>
  async (req, res, next) => {
    try {
      const permissions = await loadPermissions(req);
      const matched = requiredPermissions.some((permission) =>
        RolePermissionService.hasMenuPermission(permissions, permission),
      );

      if (!matched) {
        return next(new ApiError(403, "Permission denied"));
      }

      return next();
    } catch (error) {
      return next(error);
    }
  };

// Guards a dashboard API by the same menu permissions that show its page in
// the admin panel (see helpers/dashboardAccess.js for the rules). Passes when
// any rule matches; a rule may be a function of the request. Storefront
// customers never pass.
const requireDashboard =
  (...rules) =>
  async (req, res, next) => {
    try {
      if (!req.user) throw new ApiError(401, "You are not authorized");
      if (isPrivilegedRole(req.user.role)) return next();
      const permissions = await loadPermissions(req);
      // Older permission keys (e.g. "sale") count as the dashboard keys they show as.
      const permissionSet = new Set(
        [...permissions, ...RolePermissionService.toManageableMenuPermissions(permissions)]
          .map((permission) => String(permission).trim().toLowerCase()),
      );
      const allowed = rules.some((rule) =>
        canAccess(permissionSet, typeof rule === "function" ? rule(req) : rule, req.user.role),
      );
      return allowed ? next() : next(new ApiError(403, "Permission denied"));
    } catch (error) {
      return next(error);
    }
  };

module.exports = {
  requireMenuPermission,
  requireAnyPermission,
  requireDashboard,
};
