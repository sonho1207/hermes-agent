const workspace = ["/", "/approvals", "/kanban", "/connections", "/chat", "/obsidian"];
const settings = new Set([
  "/models", "/skills", "/plugins", "/mcp", "/channels", "/webhooks",
  "/pairing", "/profiles", "/config", "/env",
]);

// Only promote tabs actually provided by this profile's plugin manifests.
export function groupNavigation<T extends { path: string }>(items: T[]) {
  const main: T[] = [];
  const system: T[] = [];
  const config: T[] = [];
  for (const item of items) {
    if (workspace.includes(item.path)) main.push(item);
    else if (settings.has(item.path)) config.push(item);
    else system.push(item);
  }
  main.sort((a, b) => workspace.indexOf(a.path) - workspace.indexOf(b.path));
  return { main, system, config };
}

const ADMIN_SECTION =
  /^\/(overview|sessions|files|analytics|logs|cron|system|docs|models|skills|plugins|mcp|channels|webhooks|pairing|profiles|config|env)(?:\/|$)/;
const OPERATIONS = new Set(["/", "/approvals", "/kanban"]);
const OWN_MOBILE_HEADER = new Set(["/", "/approvals"]);

/** Admin section a route belongs to; the OS theme styles each admin page by it. */
export const osAdminSection = (pathname: string) => ADMIN_SECTION.exec(pathname)?.[1];

/** Operations pages prefix their title with the "Điều hành" breadcrumb. */
export const showsOperationsCrumb = (pathname: string) => OPERATIONS.has(pathname);

/** Home and approvals draw their own mobile header, unless the page put actions in the shell's. */
export const hidesMobileHeader = (pathname: string, ...actions: unknown[]) =>
  OWN_MOBILE_HEADER.has(pathname) && actions.every((action) => !action);
