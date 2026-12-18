// @vitest-environment jsdom
import { it, expect, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import AuraInbox, { ApprovalBadge } from "./AuraInbox";
import AuraHome from "./AuraHome";
vi.mock("@/lib/api", () => ({
  fetchJSON: vi.fn(async (url: string) =>
    url.endsWith("/work")
      ? [{ id: "t", title: "Check scope", status: "blocked" }]
      : [
          {
            id: "a",
            title: "PDF sample",
            status: "pending",
            version: 2,
            created: 100,
          },
          { id: "b", title: "Old", status: "approved", created: 50 },
        ],
  ),
}));
it("shares count, resolves deep link and shows blocked work", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const node = document.createElement("div");
  const root = createRoot(node);
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={["/approvals?id=a"]}>
        <ApprovalBadge />
        <AuraInbox />
        <AuraHome />
      </MemoryRouter>,
    ),
  );
  // One pending approval and one independent blocked task.
  expect(node.firstElementChild?.textContent).toBe("2");
  expect(node.textContent).toContain("PDF sample");
  expect(node.textContent).toContain("Yêu cầu sửa");
  expect(node.textContent).toContain("Cần can thiệp");
  expect(node.querySelectorAll('.os-kpi')).toHaveLength(8);
  expect(node.querySelector('.os-tools input')).toBeTruthy();
  expect(node.querySelector('button[aria-expanded=true]')?.nextElementSibling?.querySelector('h2')?.textContent).toBe('PDF sample');
  await act(async () => node.querySelector<HTMLButtonElement>('button[aria-expanded=true]')!.click());
  expect(node.textContent).not.toContain('Chọn một yêu cầu');
  expect(node.textContent).not.toContain('Yêu cầu sửa');
  const help=Array.from(node.querySelectorAll('button')).find(b=>b.textContent?.includes('Cần can thiệp'))!;
  await act(async()=>help.click());
  expect(node.textContent).toContain("Check scope");
  await act(async () => root.unmount());
});
