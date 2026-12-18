import { expect, it } from "vitest";
import { groupNavigation, hidesMobileHeader, osAdminSection, showsOperationsCrumb } from "./aura-navigation";

it("promotes available workspace plugins and retains all secondary links", () => {
  const paths = ["/connections", "/chat", "/", "/approvals", "/overview", "/sessions", "/config", "/obsidian", "/kanban", "/extra"];
  const items = paths.map(path => ({ path }));
  const { main, system, config } = groupNavigation(items);
  expect(main.map(i => i.path)).toEqual(["/", "/approvals", "/kanban", "/connections", "/chat", "/obsidian"]);
  expect(system.map(i => i.path)).toEqual(["/overview", "/sessions", "/extra"]);
  expect(config.map(i => i.path)).toEqual(["/config"]);
  expect(groupNavigation(items.slice(0, 3)).main).toHaveLength(3);
});

it("names the admin section of a route and nothing else", () => {
  expect(osAdminSection("/cron")).toBe("cron");
  expect(osAdminSection("/env/keys")).toBe("env");
  expect(osAdminSection("/environment")).toBeUndefined();
  expect(osAdminSection("/approvals")).toBeUndefined();
});

it("marks only operations pages with the breadcrumb", () => {
  expect(["/", "/approvals", "/kanban", "/cron"].map(showsOperationsCrumb)).toEqual([true, true, true, false]);
});

it("hides the shell's mobile header only on pages with their own and no shell actions", () => {
  expect(hidesMobileHeader("/approvals", null, null)).toBe(true);
  expect(hidesMobileHeader("/approvals", null, "actions")).toBe(false);
  expect(hidesMobileHeader("/cron", null, null)).toBe(false);
});
