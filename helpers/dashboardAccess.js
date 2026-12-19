const PRIVILEGED_ROLES = new Set(["superadmin", "admin"]);
const roleKey = (role) => String(role || "").trim().toLowerCase().replace(/[\s_-]+/g, "");

// Super admin and admin see the whole dashboard, as the admin panel shows them.
const isPrivilegedRole = (role) => PRIVILEGED_ROLES.has(roleKey(role));

// Whether a role's dashboard permissions satisfy one rule:
//   "staff"         any signed-in staff member (not a storefront customer)
//   "section"       the section key, or any page key of that section
//   "section.page"  that page key; the section key alone grants every page of
//                   a section, but once a role has any page key of the section
//                   it gets only the pages it has (same as the admin panel)
const canAccess = (permissionSet, rule, role) => {
  if (rule === "staff") return roleKey(role) !== "user";
  const [section, page] = String(rule).split(".");
  const hasPageKeys = [...permissionSet].some((permission) => permission.startsWith(`${section}.`));
  if (!page) return permissionSet.has(section) || hasPageKeys;
  return hasPageKeys ? permissionSet.has(rule) : permissionSet.has(section);
};

module.exports = { isPrivilegedRole, canAccess };
