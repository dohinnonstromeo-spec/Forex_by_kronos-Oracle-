export const ADMIN_PERMISSIONS = Object.freeze([
  { key: "overview", label: "Vue d'ensemble" },
  { key: "membres", label: "Membres" },
  { key: "finance", label: "Finance" },
  { key: "licences", label: "Licences MT5" },
  { key: "contenu", label: "Contenu et médias" },
  { key: "theme", label: "Thèmes du site" },
  { key: "robot_pause", label: "Pause du robot" },
  { key: "robot_approuver", label: "Approuver le robot" },
  { key: "robot_live", label: "Trading réel" },
  { key: "equipe", label: "Équipe et rôles" },
]);

export const ADMIN_ROLES = Object.freeze({
  super_admin: ADMIN_PERMISSIONS.map(({ key }) => key),
  admin: ADMIN_PERMISSIONS.map(({ key }) => key).filter((key) => !["robot_live", "equipe"].includes(key)),
  support: ["overview", "membres", "licences"],
  finance: ["overview", "finance"],
  contenu: ["overview", "contenu", "theme"],
  lecture_seule: [],
});

export function adminPermissionForPath(pathname) {
  if (["/api/admin/login", "/api/admin/login/2fa", "/api/admin/logout", "/api/admin/invite/accept"].includes(pathname)) return null;
  if (pathname === "/api/admin/v2/overview") return "overview";
  if (pathname === "/api/admin/audit") return "equipe";
  if (pathname === "/api/admin/v2/finance/summary") return "finance";
  if (/^\/api\/admin\/v2\/catalog(?:\/|$)/.test(pathname)) return "finance";
  if (/^\/api\/admin\/v2\/ai(?:\/|$)/.test(pathname)) return "finance";
  if (/^\/api\/admin\/v2\/media(?:\/|$)/.test(pathname)) return "contenu";
  if (/^\/api\/admin\/v2\/testimonials(?:\/|$)/.test(pathname)) return "contenu";
  if (/^\/api\/admin\/v2\/themes(?:\/|$)/.test(pathname)) return "theme";
  if (/^\/api\/admin\/v2\/campaigns(?:\/|$)/.test(pathname)) return "theme";
  if (/^\/api\/admin\/(members|grant-premium|revoke-premium)(\/|$)/.test(pathname)) return "membres";
  if (/^\/api\/admin\/site-content\//.test(pathname)) return "contenu";
  if (/^\/api\/admin\/trading-(pause|status)$/.test(pathname)) return "robot_pause";
  if (/^\/api\/admin\/auto-trade\/authorize-live$/.test(pathname)) return "robot_live";
  if (/^\/api\/admin\/auto-trade\//.test(pathname)) return "robot_approuver";
  if (/^\/api\/admin\/orders(?:\/|$)/.test(pathname)) return "finance";
  if (/^\/api\/admin\/mt5-licenses\/config(?:\/|$)/.test(pathname)) return "licences_config";
  if (/^\/api\/admin\/mt5-licenses(?:\/|$)/.test(pathname)) return "licences";
  if (/^\/api\/admin\/v2\/(2fa|sessions)(?:\/|$)/.test(pathname)) return "self";
  if (/^\/api\/admin\/v2\/(team|backups)(?:\/|$)/.test(pathname)) return "equipe";
  if (/^\/api\/admin\/v2\/me$/.test(pathname)) return null;
  if (/^\/api\/admin\//.test(pathname)) return "equipe";
  return null;
}

export function roleHasPermission(role, permission, method = "GET") {
  if (!Object.hasOwn(ADMIN_ROLES, role)) return false;
  if (permission === "self") return role !== "lecture_seule" || String(method).toUpperCase() === "GET";
  if (role === "lecture_seule") {
    const readOnly = !["POST", "PUT", "PATCH", "DELETE"].includes(String(method).toUpperCase());
    return readOnly && permission === "overview";
  }
  if (permission === "licences_config") return role === "super_admin" || role === "admin" || role === "support";
  return ADMIN_ROLES[role].includes(permission);
}
