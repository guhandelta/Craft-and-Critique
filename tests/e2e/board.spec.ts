import { test, expect, type Page } from "@playwright/test";
import {
  SAMPLE_REJECTED_PUBLISH_MANIFEST,
  SAMPLE_VALID_PUBLISH_MANIFEST,
} from "../../src/lib/registry";

const BASE_ROOM = "welcome-card";
const PROD_URL = "http://127.0.0.1:4187";

async function signInUi(page: Page, name: string) {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Sign in to review" })).toBeVisible();
  await page.getByRole("button", { name: new RegExp(name) }).click();
  await expect(page.getByText("LIVE ROOM")).toBeVisible();
  await expect(page.locator("critique-welcome-card-1-0-0, critique-welcome-card-2-0-0").first()).toBeVisible();
}

async function signInApi(
  request: Parameters<Parameters<typeof test>[1]>[0]["request"],
  userId: string,
  baseURL = "http://127.0.0.1:5187",
) {
  const res = await request.post(`${baseURL}/api/auth/session`, { data: { userId } });
  expect(res.ok()).toBe(true);
  return (await res.json()) as { token: string; user: { id: string; name: string } };
}

test("v1.0 ops: concurrent conflicts, history restore, verified backup, audit, metrics, rate limit, and soft delete", async ({
  request,
}) => {
  const ada = await signInApi(request, "user-ada");
  const grace = await signInApi(request, "user-grace");
  const maya = await signInApi(request, "user-maya");
  const adaHeaders = { Authorization: `Bearer ${ada.token}` };
  const graceHeaders = { Authorization: `Bearer ${grace.token}` };
  const mayaHeaders = { Authorization: `Bearer ${maya.token}` };
  const boardId = `v1ops-${Date.now()}`;

  // Compatibility matrix endpoint.
  const compatRes = await request.get("/api/compatibility");
  expect(compatRes.status()).toBe(200);
  const compat = (await compatRes.json()) as { solid: { current: string }; browsers: unknown[] };
  expect(compat.solid.current).toBe("2.0.6");
  expect(compat.browsers.length).toBeGreaterThanOrEqual(3);

  // Two concurrent moves with same baseRevision=0 -> deterministic LWW + conflict notice.
  const m1 = await request.post(`/api/boards/${boardId}/operations`, {
    headers: adaHeaders,
    data: { op: { schemaVersion: 4, id: "mv-ada", type: "move-instance", instanceId: "welcome-card-1", x: 200, y: 100, baseRevision: 0 } },
  });
  expect(m1.status()).toBe(200);
  expect((await m1.json()).conflict).toBeNull();

  const m2 = await request.post(`/api/boards/${boardId}/operations`, {
    headers: graceHeaders,
    data: { op: { schemaVersion: 4, id: "mv-grace", type: "move-instance", instanceId: "welcome-card-1", x: 350, y: 150, baseRevision: 0 } },
  });
  expect(m2.status()).toBe(200);
  const m2Body = (await m2.json()) as { revision: number; conflict: { kind: string; resolution: string } | null };
  expect(m2Body.revision).toBe(2);
  expect(m2Body.conflict).toMatchObject({ kind: "concurrent-overwrite", resolution: "server-order-lww" });

  // History lists revisions; restoring rev 1 brings back x=200.
  const historyRes = await request.get(`/api/boards/${boardId}/history`, { headers: adaHeaders });
  expect(historyRes.status()).toBe(200);
  const historyBody = (await historyRes.json()) as { history: Array<{ revision: number }> };
  expect(historyBody.history.some((h) => h.revision === 0)).toBe(true);

  const restoreRes = await request.post(`/api/boards/${boardId}/restore`, {
    headers: adaHeaders,
    data: { targetRevision: 1 },
  });
  expect(restoreRes.status()).toBe(200);
  const afterRestore = (await (await request.get(`/api/boards/${boardId}/snapshot`, { headers: adaHeaders })).json()) as {
    board: { instances: Array<{ x: number }> };
  };
  expect(afterRestore.board.instances[0].x).toBe(200);

  // Backup export & tamper rejection on import.
  const exportRes = await request.get(`/api/boards/${boardId}/export`, { headers: adaHeaders });
  expect(exportRes.status()).toBe(200);
  const backup = (await exportRes.json()) as Record<string, unknown>;
  expect(backup.sha256).toMatch(/^[0-9a-f]{64}$/);

  const tampered = await request.post(`/api/boards/${boardId}/import`, {
    headers: adaHeaders,
    data: { ...backup, revision: 999 },
  });
  expect(tampered.status()).toBe(400);

  const validImport = await request.post(`/api/boards/${boardId}/import`, {
    headers: adaHeaders,
    data: backup,
  });
  expect(validImport.status()).toBe(200);

  // Viewer/editor cannot read owner-only audit & metrics.
  expect((await request.get(`/api/boards/${boardId}/audit`, { headers: graceHeaders })).status()).toBe(403);
  expect((await request.get(`/api/boards/${boardId}/metrics`, { headers: mayaHeaders })).status()).toBe(403);

  const auditRes = await request.get(`/api/boards/${boardId}/audit`, { headers: adaHeaders });
  expect(auditRes.status()).toBe(200);
  const auditBody = (await auditRes.json()) as { entries: Array<{ action: string }> };
  expect(auditBody.entries.some((e) => e.action === "board.restored")).toBe(true);
  expect(auditBody.entries.some((e) => e.action === "board.imported")).toBe(true);

  const metricsRes = await request.get(`/api/boards/${boardId}/metrics`, { headers: adaHeaders });
  expect(metricsRes.status()).toBe(200);
  const metricsBody = (await metricsRes.json()) as { metrics: { conflicts: number; totalOps: number } };
  expect(metricsBody.metrics.conflicts).toBeGreaterThanOrEqual(1);
  expect(metricsBody.metrics.totalOps).toBeGreaterThanOrEqual(4);

  // Non-owner cannot delete board; owner soft-deletes -> 410 Gone while audit remains accessible.
  expect((await request.delete(`/api/boards/${boardId}`, { headers: graceHeaders })).status()).toBe(403);
  expect((await request.delete(`/api/boards/${boardId}`, { headers: adaHeaders })).status()).toBe(200);
  expect((await request.get(`/api/boards/${boardId}/snapshot`, { headers: adaHeaders })).status()).toBe(410);
  const postDeleteAudit = await request.get(`/api/boards/${boardId}/audit`, { headers: adaHeaders });
  expect(postDeleteAudit.status()).toBe(200);
  expect(((await postDeleteAudit.json()) as { entries: Array<{ action: string }> }).entries.some((e) => e.action === "board.deleted")).toBe(true);

  // Rate limiting triggers 429 on an isolated board.
  const rlBoard = `rl-${Date.now()}`;
  let hit429 = false;
  for (let i = 0; i < 65; i++) {
    const res = await request.post(`/api/boards/${rlBoard}/operations`, {
      headers: adaHeaders,
      data: { op: { schemaVersion: 4, id: `rl-${i}`, type: "resize-instance", instanceId: "welcome-card-1", width: 280 + (i % 4) * 40 } },
    });
    if (res.status() === 429) {
      hit429 = true;
      break;
    }
  }
  expect(hit429).toBe(true);
});

test("v1.0 exit gate: publication, nested Shadow DOM, lazy mount, checks dedupe/triage, upgrade preview, and isolated share links", async ({
  browser,
  request,
}) => {
  const ada = await signInApi(request, "user-ada");
  const authHeaders = { Authorization: `Bearer ${ada.token}` };
  const betaBoard = `beta-${Date.now()}`;

  // Reject unsafe package & block mount.
  const rejectRes = await request.post("/api/packages", {
    headers: authHeaders,
    data: { manifest: SAMPLE_REJECTED_PUBLISH_MANIFEST },
  });
  expect(rejectRes.status()).toBe(422);
  const rejectBody = (await rejectRes.json()) as { package: { bundleUrl: string; status: string } };
  expect((await request.get(rejectBody.package.bundleUrl, { headers: authHeaders })).status()).toBe(403);

  // Registry audit log records rejections/publications.
  const pkgAuditRes = await request.get("/api/packages/audit", { headers: authHeaders });
  expect(pkgAuditRes.status()).toBe(200);
  expect(((await pkgAuditRes.json()) as { entries: Array<{ action: string }> }).entries.length).toBeGreaterThan(0);

  // Publish valid v1.1.0 & verify immutability.
  const publishValid = await request.post("/api/packages", {
    headers: authHeaders,
    data: { manifest: SAMPLE_VALID_PUBLISH_MANIFEST },
  });
  expect([201, 409]).toContain(publishValid.status());
  expect((await request.post("/api/packages", { headers: authHeaders, data: { manifest: SAMPLE_VALID_PUBLISH_MANIFEST } })).status()).toBe(409);

  // Seed a far-offscreen second instance to verify lazy IntersectionObserver mounting.
  const farInstRes = await request.post(`/api/boards/${betaBoard}/operations`, {
    headers: authHeaders,
    data: {
      op: {
        schemaVersion: 4,
        id: `far-${Date.now()}`,
        type: "add-instance",
        instance: {
          schemaVersion: 2,
          id: "offscreen-inst",
          tagName: "critique-welcome-card-1-0-0",
          packageName: "@craft/welcome-card",
          packageVersion: "1.0.0",
          bundleUrl: "/api/packages/%40craft%2Fwelcome-card/1.0.0/bundle.js",
          integrity: "seeded-welcome-card-1.0.0",
          state: "default",
          title: "Offscreen card",
          x: 2200,
          y: 125,
          width: 360,
          tokenPreset: "paper",
        },
      },
    },
  });
  expect(farInstRes.status()).toBe(200);

  const ownerCtx = await browser.newContext();
  const page = await ownerCtx.newPage();
  await page.goto(`/?board=${betaBoard}`);
  await page.getByRole("button", { name: /Ada Lovelace/ }).click();
  await expect(page.getByText("LIVE ROOM")).toBeVisible();
  await expect(page.locator('[data-instance-id="welcome-card-1"] .artboard-host')).toHaveAttribute("data-mounted", "live");
  await expect(page.locator('[data-instance-id="offscreen-inst"] .artboard-host')).toHaveAttribute("data-mounted", "placeholder");

  // Direct WebSocket mount of rejected package is refused.
  const wsMountError = await page.evaluate(
    async ({ boardId, bundleUrl, pkgName, pkgVer, tagName }) => {
      const ws = new WebSocket(`ws://${location.host}/api/boards/${boardId}`);
      await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error("WS failed")); });
      const err = await new Promise<Record<string, unknown>>((resolve) => {
        ws.onmessage = (event) => {
          const msg = JSON.parse(event.data as string) as Record<string, unknown>;
          if (msg.type === "error") resolve(msg);
        };
        ws.send(JSON.stringify({
          type: "operation",
          op: {
            schemaVersion: 4,
            id: `ws-bad-pkg-${Date.now()}`,
            type: "add-instance",
            instance: {
              schemaVersion: 2,
              id: "bad-ws-inst",
              tagName,
              packageName: pkgName,
              packageVersion: pkgVer,
              bundleUrl,
              integrity: "fake",
              state: "default",
              title: "Unsafe WS",
              x: 50,
              y: 50,
              width: 360,
              tokenPreset: "paper",
            },
          },
        }));
      });
      ws.close();
      return err;
    },
    {
      boardId: betaBoard,
      bundleUrl: rejectBody.package.bundleUrl,
      pkgName: SAMPLE_REJECTED_PUBLISH_MANIFEST.packageName,
      pkgVer: SAMPLE_REJECTED_PUBLISH_MANIFEST.version,
      tagName: SAMPLE_REJECTED_PUBLISH_MANIFEST.tagName,
    },
  );
  expect(wsMountError.code).toBe("PACKAGE_NOT_APPROVED");

  // Inspect nested open Shadow Root (pill-label) & eyebrow, pin both.
  await page.locator('[data-instance-id="welcome-card-1"] critique-status-pill-1-0-0 .pill').click();
  await expect(page.locator(".selection-card strong")).toHaveText("pill-label");
  await expect(page.locator(".selection-card small")).toContainText("card › status-pill › pill-label");
  await page.getByRole("textbox", { name: "Add a critique" }).fill("Nested pill copy check");
  await page.getByRole("button", { name: "Pin comment" }).click();

  await page.locator('[data-instance-id="welcome-card-1"] critique-welcome-card-1-0-0 .eyebrow').click();
  await page.getByRole("textbox", { name: "Add a critique" }).fill("Eyebrow tracking note");
  await page.getByRole("button", { name: "Pin comment" }).click();

  // Alignment across resize, zoom, pan, and scroll for BOTH outer (eyebrow) and nested Shadow Root (pill-label).
  const measureAlignment = (target: "eyebrow" | "pill-label") =>
    page.evaluate((tName) => {
      const card = document.querySelector('[data-instance-id="welcome-card-1"] critique-welcome-card-1-0-0');
      const el =
        tName === "eyebrow"
          ? card?.shadowRoot?.querySelector(".eyebrow")
          : card?.shadowRoot?.querySelector("critique-status-pill-1-0-0")?.shadowRoot?.querySelector(".pill");
      const marker = Array.from(document.querySelectorAll(".pin-marker")).find((m) =>
        (m.getAttribute("title") ?? "").startsWith(`${tName}:`),
      );
      if (!el || !marker) return null;
      const t = el.getBoundingClientRect();
      const m = marker.getBoundingClientRect();
      return {
        dx: Math.abs(m.left + m.width / 2 - (t.left + t.width)),
        dy: Math.abs(m.top + m.height / 2 - t.top),
      };
    }, target);

  const expectBothAligned = async () => {
    for (const target of ["eyebrow", "pill-label"] as const) {
      await expect.poll(async () => (await measureAlignment(target))?.dx ?? 999).toBeLessThan(8);
      await expect.poll(async () => (await measureAlignment(target))?.dy ?? 999).toBeLessThan(8);
    }
  };

  await page.getByRole("button", { name: "Wider" }).click();
  await expectBothAligned();
  await page.locator(".zoom-control button").last().click();
  await page.locator(".zoom-control button").last().click();
  await expectBothAligned();

  const stageBox = await page.locator(".stage-viewport").boundingBox();
  if (!stageBox) throw new Error("Missing stage bounds");
  await page.mouse.click(stageBox.x + 20, stageBox.y + 20);
  await page.keyboard.down("Space");
  await page.mouse.move(stageBox.x + 20, stageBox.y + 20);
  await page.mouse.down();
  await page.mouse.move(stageBox.x + 90, stageBox.y + 60, { steps: 3 });
  await page.mouse.up();
  await page.keyboard.up("Space");
  await expect(page.locator(".stage-label")).not.toContainText("PAN 0,0");
  await expectBothAligned();

  await page.locator(".stage-viewport").evaluate((el) => {
    el.scrollLeft = 40;
    el.scrollTop = 30;
    el.dispatchEvent(new Event("scroll"));
  });
  await expectBothAligned();

  // Add a reply to the eyebrow pin so guest share review verifies comments + replies.
  await page.getByRole("textbox", { name: "Reply to eyebrow" }).fill("Tracking tightened for review");
  await page.locator(".thread", { hasText: "Eyebrow tracking note" }).getByRole("button", { name: "Reply" }).click();
  await expect(page.getByText("Tracking tightened for review")).toBeVisible();

  // Run checks twice -> deduplicated count stays stable; triage with reason survives re-run & reload.
  await page.getByRole("button", { name: /Checks/ }).click();
  await page.getByRole("button", { name: "Run checks" }).click();
  await expect(page.locator('[data-finding-rule="text-contrast"]').first()).toBeVisible();
  const countAfterFirst = await page.locator(".finding-card").count();
  await page.getByRole("button", { name: "Reproduce", exact: true }).click();
  await expect(page.locator(".finding-card")).toHaveCount(countAfterFirst);

  const firstFinding = page.locator(".finding-card").first();
  await firstFinding.getByRole("textbox").fill("Verified with design team");
  await firstFinding.getByRole("button", { name: "Resolve" }).click();
  await expect(firstFinding).toHaveAttribute("data-finding-status", "resolved");
  await page.getByRole("button", { name: "Reproduce", exact: true }).click();
  await expect(firstFinding).toHaveAttribute("data-finding-status", "resolved");
  await expect(firstFinding).toContainText("Verified with design team");
  await expect(firstFinding).toContainText("Measured:");
  await expect(firstFinding).toContainText("Expected:");
  await expect(firstFinding).toContainText("Limits:");

  // Explicit upgrade preview showing detached target before confirming.
  await page.getByRole("button", { name: "Components" }).click();
  await page.locator('[data-package="@craft/welcome-card@2.0.0"]').getByRole("button", { name: "Upgrade active" }).click();
  await expect(page.getByRole("dialog", { name: "Upgrade preview" })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Upgrade preview" })).toContainText("#eyebrow");
  await page.getByRole("button", { name: "Confirm upgrade" }).click();
  await page.getByRole("button", { name: "Close" }).first().click();

  await expect(page.locator('[data-instance-id="welcome-card-1"] critique-welcome-card-2-0-0')).toBeVisible();
  await page.getByRole("button", { name: /Critique/ }).click();
  await expect(page.getByText("Needs reattachment")).toBeVisible();
  await expect(page.locator(".pin-marker.stale")).toHaveCount(1);
  await page.getByRole("button", { name: "Reattach" }).click();
  await page.locator('[data-instance-id="welcome-card-1"] critique-welcome-card-2-0-0 .badge').click();
  await expect(page.getByText("Needs reattachment")).toHaveCount(0);

  // Share link isolation: unauthenticated guest sees pinned v2.0.0 only, comments + replies, and reproducible findings.
  await page.getByRole("button", { name: /Copy review link/ }).click();
  await expect(page.getByTestId("share-banner")).toBeVisible();
  const shareUrl = await page.locator(".share-button").getAttribute("data-last-share-url");
  const shareToken = new URL(shareUrl!).searchParams.get("share")!;

  const guestCtx = await browser.newContext();
  const guestPage = await guestCtx.newPage();
  await guestPage.goto(shareUrl!);
  await expect(guestPage.getByText("SHARED REVIEW", { exact: true })).toBeVisible();
  await expect(guestPage.getByText("READ ONLY")).toBeVisible();
  await expect(guestPage.locator("critique-welcome-card-2-0-0")).toBeVisible();
  await expect(guestPage.getByText("Eyebrow tracking note")).toBeVisible();
  await expect(guestPage.getByText("Tracking tightened for review")).toBeVisible();
  await expect(guestPage.getByText("Nested pill copy check")).toBeVisible();

  await guestPage.getByRole("button", { name: /Checks/ }).click();
  const guestFinding = guestPage.locator(".finding-card").first();
  await expect(guestFinding).toHaveAttribute("data-finding-status", "resolved");
  await expect(guestFinding).toContainText("v1.0.0");
  await expect(guestFinding).toContainText("400px");
  await expect(guestFinding).toContainText("paper");
  await expect(guestFinding).toContainText("default");
  await expect(guestFinding).toContainText("Measured:");
  await expect(guestFinding).toContainText("Expected:");
  await expect(guestFinding).toContainText("Verified with design team");
  await expect(guestPage.getByRole("button", { name: "Run checks" })).toHaveCount(0);
  await expect(guestFinding.getByRole("textbox")).toHaveCount(0);

  const unpinnedBundle = await guestCtx.request.get(
    `/api/packages/${encodeURIComponent(SAMPLE_VALID_PUBLISH_MANIFEST.packageName)}/${SAMPLE_VALID_PUBLISH_MANIFEST.version}/bundle.js?board=${betaBoard}&share=${encodeURIComponent(shareToken)}`,
  );
  expect(unpinnedBundle.status()).toBe(403);
  expect((await guestCtx.request.get(`/api/boards/${betaBoard}/export?share=${encodeURIComponent(shareToken)}`)).status()).toBe(403);
  expect((await guestCtx.request.post(`/api/boards/${betaBoard}/operations?share=${encodeURIComponent(shareToken)}`, { data: { op: { schemaVersion: 4, id: "x", type: "reset" } } })).status()).toBe(403);

  const guestPkgs = (await (await guestCtx.request.get(`/api/packages?board=${betaBoard}&share=${encodeURIComponent(shareToken)}`)).json()) as {
    packages: Array<{ packageName: string; version: string }>;
  };
  expect(guestPkgs.packages.every((p) => p.version !== "1.1.0")).toBe(true);

  await page.getByRole("button", { name: "Revoke" }).click();
  expect((await guestCtx.request.get(`/api/boards/${betaBoard}/snapshot?share=${encodeURIComponent(shareToken)}`)).status()).toBe(401);

  await guestCtx.close();
  await ownerCtx.close();
});

test("three signed-in reviewers (owner, editor, commenter) collaborate, refresh, disconnect/reconnect, and recover durable state", async ({
  browser,
}) => {
  const first = await browser.newContext();
  const second = await browser.newContext();
  const third = await browser.newContext();
  const a = await first.newPage();
  const b = await second.newPage();
  const c = await third.newPage();

  await Promise.all([
    signInUi(a, "Ada Lovelace"),
    signInUi(b, "Grace Hopper"),
    signInUi(c, "Linus Torvalds"),
  ]);
  await a.getByRole("button", { name: "Reset board" }).click();
  await expect(b.locator(".artboard-footer")).toContainText("360 × auto");
  await expect(c.locator(".artboard-footer")).toContainText("360 × auto");

  await a.getByRole("button", { name: "Wider" }).click();
  await expect(b.locator(".artboard-footer")).toContainText("400 × auto");
  await expect(c.locator(".artboard-footer")).toContainText("400 × auto");

  await a.locator("critique-welcome-card-1-0-0 button.secondary").click();
  await expect(a.locator("critique-welcome-card-1-0-0 [data-critique-id=overlay]")).toBeVisible();
  await a.getByRole("button", { name: "Slate" }).click();
  await expect(b.locator(".artboard")).toHaveAttribute("data-token-preset", "slate");
  await expect(c.locator(".artboard")).toHaveAttribute("data-token-preset", "slate");
  await expect(a.locator("critique-welcome-card-1-0-0 [data-critique-id=overlay]")).toBeVisible();

  await a.locator("critique-welcome-card-1-0-0 h2").click();
  await a.getByRole("textbox", { name: "Add a critique" }).fill("Check heading contrast on Slate");
  await a.getByRole("button", { name: "Pin comment" }).click();
  await expect(b.getByText("Check heading contrast on Slate")).toBeVisible();
  await expect(c.getByText("Check heading contrast on Slate")).toBeVisible();

  await b.getByRole("textbox", { name: "Reply to heading" }).fill("Updated accent tokens");
  await b.getByRole("button", { name: "Reply" }).click();
  await expect(a.getByText("Updated accent tokens")).toBeVisible();

  // Commenter (Linus) adds a concurrent comment while Grace replies.
  await c.locator("critique-welcome-card-1-0-0 p").click();
  await c.getByRole("textbox", { name: "Add a critique" }).fill("Body copy looks legible");
  await c.getByRole("button", { name: "Pin comment" }).click();
  await expect(a.getByText("Body copy looks legible")).toBeVisible();
  await expect(b.getByText("Body copy looks legible")).toBeVisible();

  await a.evaluate(() => localStorage.clear());
  await b.evaluate(() => localStorage.clear());
  await c.evaluate(() => localStorage.clear());
  await Promise.all([a.reload(), b.reload(), c.reload()]);
  await expect(a.getByText("LIVE ROOM")).toBeVisible();
  await expect(b.getByText("Updated accent tokens")).toBeVisible();
  await expect(c.getByText("Body copy looks legible")).toBeVisible();

  let dropSockets = true;
  let droppedOnce = false;
  await b.routeWebSocket(/\/api\/boards\/welcome-card/, (ws) => {
    if (dropSockets) {
      droppedOnce = true;
      ws.close({ code: 1012, reason: "Simulated drop" });
      return;
    }
    const server = ws.connectToServer();
    ws.onMessage((msg) => server.send(msg));
    server.onMessage((msg) => ws.send(msg));
  });

  await b.reload();
  await expect.poll(() => droppedOnce).toBe(true);
  await expect(b.getByText("OFFLINE")).toBeVisible();
  await a.getByRole("button", { name: "Wider" }).click();
  await b.getByRole("button", { name: "Sage" }).click();
  await expect(b.getByTestId("unsent-badge")).toContainText("1 unsent");

  dropSockets = false;
  await expect(b.getByText("LIVE ROOM")).toBeVisible({ timeout: 10_000 });
  await expect(b.getByTestId("unsent-badge")).toHaveCount(0);
  await expect(a.locator(".artboard")).toHaveAttribute("data-token-preset", "sage");
  await expect(c.locator(".artboard")).toHaveAttribute("data-token-preset", "sage");
  await expect(b.locator(".artboard-footer")).toContainText("440 × auto");
  await expect(c.getByText("Check heading contrast on Slate")).toBeVisible();
  await expect(c.getByText("Updated accent tokens")).toBeVisible();
  await expect(c.getByText("Body copy looks legible")).toBeVisible();

  await a.getByRole("button", { name: "Reset board" }).click();
  await first.close();
  await second.close();
  await third.close();
});

test("transient presence shows cursor and nested element selection and clears on disconnect", async ({
  browser,
}) => {
  const first = await browser.newContext();
  const second = await browser.newContext();
  const a = await first.newPage();
  const b = await second.newPage();

  await Promise.all([signInUi(a, "Ada Lovelace"), signInUi(b, "Grace Hopper")]);
  await a.locator(".stage-viewport").hover({ position: { x: 140, y: 120 } });
  await a.locator("critique-status-pill-1-0-0 .pill").click();

  const peer = b.locator('.peer-cursor[data-peer-id="user-ada"]');
  await expect(peer).toBeVisible();
  await expect(peer).toContainText("#pill-label");

  await a.close();
  await expect(peer).toHaveCount(0);
  await first.close();
  await second.close();
});

test("viewer, commenter, editor, and owner permissions are enforced over HTTP and WebSocket and production is gated", async ({
  browser,
  request,
}) => {
  expect((await request.get(`/api/boards/${BASE_ROOM}/snapshot`)).status()).toBe(401);

  const ada = await signInApi(request, "user-ada");
  const grace = await signInApi(request, "user-grace");
  const linus = await signInApi(request, "user-linus");
  const maya = await signInApi(request, "user-maya");
  const permBoard = `perm-${Date.now()}`;
  const adaHeaders = { Authorization: `Bearer ${ada.token}` };
  const graceHeaders = { Authorization: `Bearer ${grace.token}` };
  const mayaHeaders = { Authorization: `Bearer ${maya.token}` };

  // Seed one finding so commenter WS triage-finding can be tested.
  const seedFinding = await request.post(`/api/boards/${permBoard}/operations`, {
    headers: adaHeaders,
    data: {
      op: {
        schemaVersion: 4,
        id: `seed-f-${Date.now()}`,
        type: "record-findings",
        instanceId: "welcome-card-1",
        findings: [
          {
            schemaVersion: 2,
            id: "finding-perm-1",
            dedupeKey: "welcome-card-1|1.0.0|360|paper|default|card|horizontal-overflow",
            instanceId: "welcome-card-1",
            packageName: "@craft/welcome-card",
            packageVersion: "1.0.0",
            viewportWidth: 360,
            theme: "paper",
            state: "default",
            target: "card",
            rule: "horizontal-overflow",
            severity: "pass",
            status: "open",
            resolutionReason: null,
            resolvedBy: null,
            resolvedAt: null,
            measured: "360px / 360px",
            expected: "scrollWidth <= clientWidth",
            message: "No overflow",
            checkedAt: Date.now(),
          },
        ],
      },
    },
  });
  expect(seedFinding.status()).toBe(200);

  // Direct HTTP checks across viewer, commenter, editor, and owner.
  expect(
    (
      await request.post(`/api/boards/${permBoard}/operations`, {
        headers: { ...mayaHeaders, "x-craft-user-id": "user-ada" },
        data: { op: { schemaVersion: 4, id: `m-${Date.now()}`, type: "resize-instance", instanceId: "welcome-card-1", width: 520 } },
      })
    ).status(),
  ).toBe(403);
  expect((await request.get(`/api/boards/${permBoard}/export`, { headers: mayaHeaders })).status()).toBe(403);
  expect((await request.get(`/api/boards/${permBoard}/history`, { headers: mayaHeaders })).status()).toBe(403);
  expect((await request.post(`/api/boards/${permBoard}/share-links`, { headers: mayaHeaders })).status()).toBe(403);

  expect((await request.put(`/api/boards/${permBoard}/members`, { headers: graceHeaders, data: { userId: "user-maya", role: "editor" } })).status()).toBe(403);
  expect((await request.get(`/api/boards/${permBoard}/audit`, { headers: graceHeaders })).status()).toBe(403);
  expect((await request.get(`/api/boards/${permBoard}/metrics`, { headers: graceHeaders })).status()).toBe(403);
  expect((await request.post(`/api/boards/${permBoard}/import`, { headers: graceHeaders, data: {} })).status()).toBe(403);
  expect((await request.delete(`/api/boards/${permBoard}`, { headers: graceHeaders })).status()).toBe(403);

  expect((await request.post("/api/packages", { headers: { Authorization: `Bearer ${linus.token}` }, data: { manifest: SAMPLE_VALID_PUBLISH_MANIFEST } })).status()).toBe(403);
  expect((await request.put(`/api/boards/${permBoard}/members`, { headers: adaHeaders, data: { userId: "user-ada", role: "editor" } })).status()).toBe(400);

  // Direct WebSocket checks for viewer (all mutating ops forbidden).
  const viewerCtx = await browser.newContext();
  const viewerPage = await viewerCtx.newPage();
  await viewerPage.goto(`/?board=${permBoard}`);
  await viewerPage.getByRole("button", { name: /Maya Lin/ }).click();
  await expect(viewerPage.getByText("LIVE ROOM")).toBeVisible();
  const viewerWsCodes = await viewerPage.evaluate(async (bId) => {
    const ws = new WebSocket(`ws://${location.host}/api/boards/${bId}`);
    await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error("WS open failed")); });
    const sendAndWait = (op: Record<string, unknown>) =>
      new Promise<string>((resolve) => {
        const handler = (event: MessageEvent) => {
          const msg = JSON.parse(event.data as string) as { type: string; code?: string; opId?: string };
          if (msg.type === "error" && msg.opId === op.id) {
            ws.removeEventListener("message", handler);
            resolve(msg.code ?? "ERROR");
          }
        };
        ws.addEventListener("message", handler);
        ws.send(JSON.stringify({ type: "operation", op }));
      });
    const c1 = await sendAndWait({ schemaVersion: 4, id: "v-resize", type: "resize-instance", instanceId: "welcome-card-1", width: 480 });
    const c2 = await sendAndWait({
      schemaVersion: 4,
      id: "v-pin",
      type: "add-pin",
      pin: {
        schemaVersion: 3, id: "vp-1", instanceId: "welcome-card-1", target: "heading", targetPath: ["card", "heading"],
        needsReattachment: false, fallbackX: 10, fallbackY: 10, text: "Blocked", authorId: "user-maya", authorName: "Maya Lin",
        createdAt: Date.now(), resolved: false, resolvedBy: null, replies: [],
      },
    });
    const c3 = await sendAndWait({ schemaVersion: 4, id: "v-triage", type: "triage-finding", findingId: "finding-perm-1", status: "resolved", reason: "No" });
    ws.close();
    return [c1, c2, c3];
  }, permBoard);
  expect(viewerWsCodes).toEqual(["FORBIDDEN", "FORBIDDEN", "FORBIDDEN"]);
  await viewerCtx.close();

  // Direct WebSocket checks for commenter (move forbidden, add-pin & triage-finding allowed).
  const commenterCtx = await browser.newContext();
  const commenterPage = await commenterCtx.newPage();
  await commenterPage.goto(`/?board=${permBoard}`);
  await commenterPage.getByRole("button", { name: /Linus Torvalds/ }).click();
  await expect(commenterPage.getByText("LIVE ROOM")).toBeVisible();
  const commenterWs = await commenterPage.evaluate(async (bId) => {
    const ws = new WebSocket(`ws://${location.host}/api/boards/${bId}`);
    await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error("WS open failed")); });
    const sendAndWait = (op: Record<string, unknown>) =>
      new Promise<{ type: string; code?: string }>((resolve) => {
        const handler = (event: MessageEvent) => {
          const msg = JSON.parse(event.data as string) as { type: string; code?: string; opId?: string; op?: { id: string } };
          if (msg.type === "error" && msg.opId === op.id) {
            ws.removeEventListener("message", handler);
            resolve({ type: msg.type, code: msg.code });
          } else if (msg.type === "applied" && msg.op?.id === op.id) {
            ws.removeEventListener("message", handler);
            resolve({ type: msg.type });
          }
        };
        ws.addEventListener("message", handler);
        ws.send(JSON.stringify({ type: "operation", op }));
      });
    const moveRes = await sendAndWait({ schemaVersion: 4, id: "c-move", type: "move-instance", instanceId: "welcome-card-1", x: 500, y: 500 });
    const pinRes = await sendAndWait({
      schemaVersion: 4,
      id: "c-pin",
      type: "add-pin",
      pin: {
        schemaVersion: 3, id: "cp-1", instanceId: "welcome-card-1", target: "heading", targetPath: ["card", "heading"],
        needsReattachment: false, fallbackX: 12, fallbackY: 12, text: "Commenter allowed", authorId: "user-linus", authorName: "Linus Torvalds",
        createdAt: Date.now(), resolved: false, resolvedBy: null, replies: [],
      },
    });
    const triageRes = await sendAndWait({ schemaVersion: 4, id: "c-triage", type: "triage-finding", findingId: "finding-perm-1", status: "resolved", reason: "Commenter triaged" });
    ws.close();
    return { moveRes, pinRes, triageRes };
  }, permBoard);
  expect(commenterWs.moveRes).toEqual({ type: "error", code: "FORBIDDEN" });
  expect(commenterWs.pinRes).toEqual({ type: "applied" });
  expect(commenterWs.triageRes).toEqual({ type: "applied" });
  await commenterCtx.close();

  expect((await request.get(`${PROD_URL}/api/boards/${BASE_ROOM}/snapshot`)).status()).toBe(401);
  expect((await request.post(`${PROD_URL}/api/auth/session`, { data: { userId: "user-ada" } })).status()).toBe(401);
  expect((await request.get(`${PROD_URL}/api/packages`)).status()).toBe(401);
});

test("check runner failure is isolated in UI and does not interrupt live collaboration", async ({
  browser,
}) => {
  const boardId = `chkerr-${Date.now()}`;
  const first = await browser.newContext();
  const second = await browser.newContext();
  const a = await first.newPage();
  const b = await second.newPage();
  const pageErrors: string[] = [];
  a.on("pageerror", (err) => pageErrors.push(err.message));

  await Promise.all([
    (async () => {
      await a.goto(`/?board=${boardId}`);
      await a.getByRole("button", { name: /Ada Lovelace/ }).click();
      await expect(a.getByText("LIVE ROOM")).toBeVisible();
    })(),
    (async () => {
      await b.goto(`/?board=${boardId}`);
      await b.getByRole("button", { name: /Grace Hopper/ }).click();
      await expect(b.getByText("LIVE ROOM")).toBeVisible();
    })(),
  ]);

  // Patch getComputedStyle to throw only when inspecting .surface so check task rejects.
  await a.evaluate(() => {
    const orig = window.getComputedStyle.bind(window);
    (window as unknown as { __origGetComputedStyle: typeof getComputedStyle }).__origGetComputedStyle = orig;
    window.getComputedStyle = ((el: Element, pseudo?: string | null) => {
      if (el instanceof Element && el.classList.contains("surface")) {
        throw new Error("Simulated check runner crash");
      }
      return orig(el, pseudo);
    }) as typeof getComputedStyle;
  });

  await a.getByRole("button", { name: /Checks/ }).click();
  await a.getByRole("button", { name: "Run checks" }).click();
  await expect(a.getByTestId("check-error")).toBeVisible();
  await expect(a.getByTestId("check-error")).toContainText("Simulated check runner crash");
  expect(pageErrors).toEqual([]);

  // Collaboration remains uninterrupted while check-error banner is active.
  await expect(a.getByText("LIVE ROOM")).toBeVisible();
  await a.getByRole("button", { name: "Wider" }).click();
  await expect(b.locator(".artboard-footer")).toContainText("400 × auto");

  await a.getByRole("button", { name: /Critique/ }).click();
  await a.locator("critique-welcome-card-1-0-0 h2").click();
  await a.getByRole("textbox", { name: "Add a critique" }).fill("Still collaborating after check crash");
  await a.getByRole("button", { name: "Pin comment" }).click();
  await expect(b.getByText("Still collaborating after check crash")).toBeVisible();

  // Restore getComputedStyle and retry checks -> banner clears and valid findings appear.
  await a.evaluate(() => {
    const w = window as unknown as { __origGetComputedStyle?: typeof getComputedStyle };
    if (w.__origGetComputedStyle) {
      window.getComputedStyle = w.__origGetComputedStyle;
      delete w.__origGetComputedStyle;
    }
  });
  await a.getByRole("button", { name: /Checks/ }).click();
  await a.getByRole("button", { name: "Retry checks" }).click();
  await expect(a.getByTestId("check-error")).toHaveCount(0);
  await expect(a.locator('[data-finding-rule="text-contrast"]').first()).toBeVisible();

  await first.close();
  await second.close();
});
