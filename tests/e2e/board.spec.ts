import { test, expect } from "@playwright/test";

test("two reviewers share edits, critique, and a persisted review", async ({ browser }) => {
  const first = await browser.newContext();
  const second = await browser.newContext();
  const a = await first.newPage();
  const b = await second.newPage();
  await Promise.all([a.goto("/"), b.goto("/")]);
  await expect(a.getByText("LIVE ROOM")).toBeVisible();
  await expect(b.getByText("LIVE ROOM")).toBeVisible();
  await a.getByRole("button", { name: "Reset board" }).click();
  await expect(b.locator(".artboard-footer")).toContainText("360 × auto");
  await a.getByRole("button", { name: "Wider" }).click();
  await expect(b.locator(".artboard-footer")).toContainText("400 × auto");
  await a.locator("critique-sample-card h2").click();
  await expect(a.getByText("heading", { exact: true })).toBeVisible();
  await a.locator("critique-sample-card button.secondary").click();
  await expect(a.locator("critique-sample-card [data-critique-id=overlay]")).toBeVisible();
  await expect(a.locator("body > .overlay")).toHaveCount(0);
  await a.locator(".stage-viewport").hover({ position: { x: 120, y: 120 } });
  await expect(b.locator(".peer-cursor")).toBeVisible();
  await a.getByRole("textbox", { name: "Add a critique" }).fill("Check this heading at narrow widths");
  await a.getByRole("button", { name: "Pin comment" }).click();
  await expect(b.getByText("Check this heading at narrow widths")).toBeVisible();
  await b.reload();
  await expect(b.getByText("Check this heading at narrow widths")).toBeVisible();
  await b.goto("/?review=1");
  await expect(b.getByText("READ ONLY")).toBeVisible();
  await expect(b.getByRole("button", { name: "Wider" })).toBeDisabled();
  await expect(b.getByText("Check this heading at narrow widths")).toBeVisible();
  await a.getByRole("button", { name: "Reset board" }).click();
  await expect(b.getByText("Check this heading at narrow widths")).toHaveCount(0);
  await first.close();
  await second.close();
});

test("room rejects malformed operations and deduplicates retries", async ({ page, request }) => {
  const id = `test-${Date.now()}`;
  await page.goto("/");
  const result = await page.evaluate(async (boardId) => {
    const ws = new WebSocket(`ws://${location.host}/api/boards/${boardId}?client=validation`);
    await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error("WebSocket failed")); });
    const op = { id: "same-op", type: "set", field: "width", value: 440 };
    ws.send(JSON.stringify({ type: "operation", op }));
    await new Promise<void>((resolve) => { ws.addEventListener("message", function handler(event) { if (JSON.parse(event.data).type === "applied") { ws.removeEventListener("message", handler); resolve(); } }); });
    ws.send(JSON.stringify({ type: "operation", op }));
    ws.send(JSON.stringify({ type: "operation", op: { id: "bad", type: "set", field: "width", value: 9999 } }));
    ws.send("not json");
    await new Promise((resolve) => setTimeout(resolve, 150));
    ws.close();
    return true;
  }, id);
  expect(result).toBe(true);
  const snapshot = await request.get(`/api/boards/${id}`);
  expect(snapshot.ok()).toBe(true);
  expect(await snapshot.json()).toMatchObject({ revision: 1, board: { width: 440 } });
  expect((await request.get("/api/boards/bad.id")).status()).toBe(400);
});

test("production preview denies board data until Auth0 is configured", async ({ request }) => {
  const response = await request.get("http://127.0.0.1:4187/api/boards/welcome-card");
  expect(response.status()).toBe(401);
  expect(await response.json()).toMatchObject({ error: "Auth0 board access is not configured" });
});
