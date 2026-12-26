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
  const res = await request.post(`${baseURL}/api/auth/session`, {
    data: { userId },
  });
  expect(res.ok()).toBe(true);
  return (await res.json()) as { token: string; user: { id: string; name: string } };
}

test("v0.5 exit gate: publication, immutability, nested Shadow DOM, alignment, checks, reattachment, and share links", async ({
  browser,
  request,
}) => {
  const ada = await signInApi(request, "user-ada");
  const authHeaders = { Authorization: `Bearer ${ada.token}` };
  const betaBoard = `beta-${Date.now()}`;

  // 1. Unsafe package is rejected by publication checks and cannot be served or mounted.
  const rejectRes = await request.post("/api/packages", {
    headers: authHeaders,
    data: { manifest: SAMPLE_REJECTED_PUBLISH_MANIFEST },
  });
  expect(rejectRes.status()).toBe(422);
  const rejectBody = (await rejectRes.json()) as {
    package: { bundleUrl: string; status: string; report: { approved: boolean } };
  };
  expect(rejectBody.package.status).toBe("rejected");
  expect(rejectBody.package.report.approved).toBe(false);

  const rejectedBundle = await request.get(rejectBody.package.bundleUrl, { headers: authHeaders });
  expect(rejectedBundle.status()).toBe(403);

  const rejectedMount = await request.post(`/api/boards/${betaBoard}/operations`, {
    headers: authHeaders,
    data: {
      op: {
        schemaVersion: 3,
        id: `mount-bad-${Date.now()}`,
        type: "add-instance",
        instance: {
          schemaVersion: 2,
          id: "bad-inst",
          tagName: SAMPLE_REJECTED_PUBLISH_MANIFEST.tagName,
          packageName: SAMPLE_REJECTED_PUBLISH_MANIFEST.packageName,
          packageVersion: SAMPLE_REJECTED_PUBLISH_MANIFEST.version,
          bundleUrl: rejectBody.package.bundleUrl,
          integrity: "fake",
          state: "default",
          title: "Unsafe",
          x: 100,
          y: 100,
          width: 360,
          tokenPreset: "paper",
        },
      },
    },
  });
  expect(rejectedMount.status()).toBe(403);
  expect((await rejectedMount.json()).code).toBe("PACKAGE_NOT_APPROVED");

  // 2. Valid package publishes (or is already immutable on repeat runs) and cannot be overwritten.
  const publishValid = await request.post("/api/packages", {
    headers: authHeaders,
    data: { manifest: SAMPLE_VALID_PUBLISH_MANIFEST },
  });
  expect([201, 409]).toContain(publishValid.status());

  const republishImmutable = await request.post("/api/packages", {
    headers: authHeaders,
    data: { manifest: SAMPLE_VALID_PUBLISH_MANIFEST },
  });
  expect(republishImmutable.status()).toBe(409);
  expect((await republishImmutable.json()).code).toBe("IMMUTABLE_PACKAGE");

  const approvedBundleUrl = `/api/packages/${encodeURIComponent(SAMPLE_VALID_PUBLISH_MANIFEST.packageName)}/${SAMPLE_VALID_PUBLISH_MANIFEST.version}/bundle.js`;
  const approvedBundleRes = await request.get(approvedBundleUrl, { headers: authHeaders });
  expect(approvedBundleRes.status()).toBe(200);
  expect(approvedBundleRes.headers()["cache-control"]).toContain("immutable");
  expect(approvedBundleRes.headers()["content-type"]).toContain("text/javascript");

  // 3. Open isolated review board in browser as Ada.
  const ownerCtx = await browser.newContext();
  const page = await ownerCtx.newPage();
  await page.goto(`/?board=${betaBoard}`);
  await page.getByRole("button", { name: /Ada Lovelace/ }).click();
  await expect(page.getByText("LIVE ROOM")).toBeVisible();
  await expect(page.locator("critique-welcome-card-1-0-0")).toBeVisible();

  // Direct WebSocket mount of rejected package is also refused.
  const wsMountError = await page.evaluate(
    async ({ boardId, bundleUrl, pkgName, pkgVer, tagName }) => {
      const ws = new WebSocket(`ws://${location.host}/api/boards/${boardId}`);
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve();
        ws.onerror = () => reject(new Error("WS failed"));
      });
      const err = await new Promise<Record<string, unknown>>((resolve) => {
        ws.onmessage = (event) => {
          const msg = JSON.parse(event.data as string) as Record<string, unknown>;
          if (msg.type === "error") resolve(msg);
        };
        ws.send(
          JSON.stringify({
            type: "operation",
            op: {
              schemaVersion: 3,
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
          }),
        );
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

  // 4. Inspect nested open Shadow Root (pill-label) and eyebrow, pin both.
  await page.locator("critique-status-pill-1-0-0 .pill").click();
  await expect(page.locator(".selection-card strong")).toHaveText("pill-label");
  await expect(page.locator(".selection-card small")).toContainText("card › status-pill › pill-label");
  await page.getByRole("textbox", { name: "Add a critique" }).fill("Nested pill copy check");
  await page.getByRole("button", { name: "Pin comment" }).click();
  await expect(page.getByText("Nested pill copy check")).toBeVisible();

  await page.locator("critique-welcome-card-1-0-0 .eyebrow").click();
  await expect(page.locator(".selection-card strong")).toHaveText("eyebrow");
  await page.getByRole("textbox", { name: "Add a critique" }).fill("Eyebrow tracking note");
  await page.getByRole("button", { name: "Pin comment" }).click();
  await expect(page.getByText("Eyebrow tracking note")).toBeVisible();

  // 5. Verify pin marker stays aligned with target bounding box across resize, zoom, and pan.
  const measureAlignment = async () => {
    return page.evaluate(() => {
      const card = document.querySelector("critique-welcome-card-1-0-0");
      const eyebrow = card?.shadowRoot?.querySelector(".eyebrow");
      const markers = Array.from(document.querySelectorAll(".pin-marker"));
      const eyebrowMarker = markers.find((m) => (m.getAttribute("title") ?? "").startsWith("eyebrow:"));
      if (!eyebrow || !eyebrowMarker) return null;
      const tRect = eyebrow.getBoundingClientRect();
      const mRect = eyebrowMarker.getBoundingClientRect();
      const anchorX = tRect.left + tRect.width;
      const anchorY = tRect.top;
      const markerCx = mRect.left + mRect.width / 2;
      const markerCy = mRect.top + mRect.height / 2;
      return {
        dx: Math.abs(markerCx - anchorX),
        dy: Math.abs(markerCy - anchorY),
      };
    });
  };

  await page.getByRole("button", { name: "Wider" }).click();
  await expect(page.locator(".artboard-footer")).toContainText("400 × auto");
  await expect.poll(async () => (await measureAlignment())?.dx ?? 999).toBeLessThan(8);
  await expect.poll(async () => (await measureAlignment())?.dy ?? 999).toBeLessThan(8);

  await page.locator(".zoom-control button").last().click(); // zoom 110%
  await page.locator(".zoom-control button").last().click(); // zoom 120%
  await expect(page.locator(".zoom-control span")).toHaveText("120%");
  await expect.poll(async () => (await measureAlignment())?.dx ?? 999).toBeLessThan(8);
  await expect.poll(async () => (await measureAlignment())?.dy ?? 999).toBeLessThan(8);

  // Pan via Space + drag on empty stage (click stage first so zoom button is not focused).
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
  await expect.poll(async () => (await measureAlignment())?.dx ?? 999).toBeLessThan(8);
  await expect.poll(async () => (await measureAlignment())?.dy ?? 999).toBeLessThan(8);

  // Verify alignment stays intact after scrolling the stage viewport.
  await page.evaluate(() => {
    const vp = document.querySelector(".stage-viewport");
    if (vp) {
      vp.scrollLeft = 40;
      vp.scrollTop = 30;
    }
  });
  await expect.poll(async () => (await measureAlignment())?.dx ?? 999).toBeLessThan(8);
  await expect.poll(async () => (await measureAlignment())?.dy ?? 999).toBeLessThan(8);

  // 6. Run automated checks and verify findings persist after refresh.
  await page.getByRole("button", { name: /Checks/ }).click();
  await page.getByRole("button", { name: "Run checks" }).click();
  for (const rule of [
    "text-contrast",
    "accessible-name",
    "keyboard-focus",
    "horizontal-overflow",
    "token-deviation",
  ]) {
    await expect(page.locator(`[data-finding-rule="${rule}"]`).first()).toBeVisible();
  }
  await page.reload();
  await expect(page.getByText("LIVE ROOM")).toBeVisible();
  await page.getByRole("button", { name: /Checks/ }).click();
  await expect(page.locator('[data-finding-rule="text-contrast"]').first()).toBeVisible();

  // 7. Upgrade instance 1.0.0 -> 2.0.0: eyebrow pin is flagged for reattachment, then reattached to badge.
  await page.getByRole("button", { name: "Components" }).click();
  const v2Card = page.locator('[data-package="@craft/welcome-card@2.0.0"]');
  await expect(v2Card).toBeVisible();
  await v2Card.getByRole("button", { name: "Upgrade active" }).click();
  await page.getByRole("button", { name: "Close" }).first().click();

  await expect(page.locator("critique-welcome-card-2-0-0")).toBeVisible();
  await page.getByRole("button", { name: /Critique/ }).click();
  await expect(page.getByText("Needs reattachment")).toBeVisible();
  await page.getByRole("button", { name: "Reattach" }).click();
  await page.locator("critique-welcome-card-2-0-0 .badge").click();
  await expect(page.getByText("Needs reattachment")).toHaveCount(0);
  await expect(page.locator(".thread-target", { hasText: "badge" })).toBeVisible();

  // 8. Create server-enforced read-only share link, open in unauthenticated browser, confirm read-only & revocation.
  await page.getByRole("button", { name: /Copy review link/ }).click();
  await expect(page.getByTestId("share-banner")).toBeVisible();
  const shareUrl = await page.locator(".share-button").getAttribute("data-last-share-url");
  expect(shareUrl).toContain("share=");
  const parsedShareUrl = new URL(shareUrl!);
  const shareToken = parsedShareUrl.searchParams.get("share")!;

  const guestCtx = await browser.newContext();
  const guestPage = await guestCtx.newPage();
  await guestPage.goto(shareUrl!);
  await expect(guestPage.getByText("SHARED REVIEW", { exact: true })).toBeVisible();
  await expect(guestPage.getByText("READ ONLY")).toBeVisible();
  await expect(guestPage.locator("critique-welcome-card-2-0-0")).toBeVisible();
  await expect(guestPage.getByText("Nested pill copy check")).toBeVisible();
  await guestPage.getByRole("button", { name: /Checks/ }).click();
  await expect(guestPage.locator('[data-finding-rule="text-contrast"]').first()).toBeVisible();

  // Guest share link survives refresh and rejects direct network edits with 403.
  await guestPage.reload();
  await expect(guestPage.getByText("SHARED REVIEW", { exact: true })).toBeVisible();
  const shareEditRes = await guestCtx.request.post(
    `/api/boards/${betaBoard}/operations?share=${encodeURIComponent(shareToken)}`,
    {
      data: {
        op: {
          schemaVersion: 3,
          id: `share-edit-${Date.now()}`,
          type: "resize-instance",
          instanceId: "welcome-card-1",
          width: 520,
        },
      },
    },
  );
  expect(shareEditRes.status()).toBe(403);

  // Revoke share link -> unauthenticated share access returns 401.
  await page.getByRole("button", { name: "Revoke" }).click();
  await expect(page.getByTestId("share-banner")).toHaveCount(0);
  const revokedRes = await guestCtx.request.get(
    `/api/boards/${betaBoard}/snapshot?share=${encodeURIComponent(shareToken)}`,
  );
  expect(revokedRes.status()).toBe(401);

  await guestCtx.close();
  await ownerCtx.close();
});

test("two signed-in reviewers collaborate, refresh, disconnect/reconnect, and recover durable state", async ({
  browser,
}) => {
  const first = await browser.newContext();
  const second = await browser.newContext();
  const a = await first.newPage();
  const b = await second.newPage();

  await Promise.all([signInUi(a, "Ada Lovelace"), signInUi(b, "Grace Hopper")]);

  await a.getByRole("button", { name: "Reset board" }).click();
  await expect(b.locator(".artboard-footer")).toContainText("360 × auto");

  await a.getByRole("button", { name: "Wider" }).click();
  await expect(b.locator(".artboard-footer")).toContainText("400 × auto");

  await a.locator("critique-welcome-card-1-0-0 button.secondary").click();
  await expect(a.locator("critique-welcome-card-1-0-0 [data-critique-id=overlay]")).toBeVisible();
  await expect(a.locator("body > .overlay")).toHaveCount(0);

  await a.getByRole("button", { name: "Slate" }).click();
  await expect(b.locator(".artboard")).toHaveAttribute("data-token-preset", "slate");
  await expect(a.locator("critique-welcome-card-1-0-0 [data-critique-id=overlay]")).toBeVisible();
  await expect
    .poll(() =>
      b
        .locator("critique-welcome-card-1-0-0 .surface")
        .evaluate((el) => getComputedStyle(el).backgroundColor),
    )
    .toBe("rgb(24, 34, 30)");

  await a.locator("critique-welcome-card-1-0-0 h2").click();
  await a.getByRole("textbox", { name: "Add a critique" }).fill("Check heading contrast on Slate");
  await a.getByRole("button", { name: "Pin comment" }).click();
  await expect(b.getByText("Check heading contrast on Slate")).toBeVisible();

  await b.getByRole("textbox", { name: "Reply to heading" }).fill("Updated accent tokens");
  await b.getByRole("button", { name: "Reply" }).click();
  await expect(a.getByText("Updated accent tokens")).toBeVisible();

  await a.getByRole("button", { name: "Resolve" }).click();
  await expect(b.locator(".thread-top")).toContainText("Resolved");

  // Clear localStorage and reload independently -> SQLite is the source of truth.
  await a.evaluate(() => localStorage.clear());
  await b.evaluate(() => localStorage.clear());
  await Promise.all([a.reload(), b.reload()]);
  await expect(a.getByText("LIVE ROOM")).toBeVisible();
  await expect(b.getByText("LIVE ROOM")).toBeVisible();
  await expect(a.locator(".artboard")).toHaveAttribute("data-token-preset", "slate");
  await expect(b.locator(".artboard-footer")).toContainText("400 × auto");
  await expect(b.getByText("Updated accent tokens")).toBeVisible();

  // Disconnect Grace, queue offline edit while Ada edits online, reconnect and converge.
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
  await expect(a.locator(".artboard-footer")).toContainText("440 × auto");

  await b.getByRole("button", { name: "Sage" }).click();
  await expect(b.getByTestId("unsent-badge")).toContainText("1 unsent");

  dropSockets = false;
  await expect(b.getByText("LIVE ROOM")).toBeVisible({ timeout: 10_000 });
  await expect(b.getByTestId("unsent-badge")).toHaveCount(0);
  await expect(a.locator(".artboard-footer")).toContainText("440 × auto");
  await expect(b.locator(".artboard-footer")).toContainText("440 × auto");
  await expect(a.locator(".artboard")).toHaveAttribute("data-token-preset", "sage");
  await expect(b.locator(".artboard")).toHaveAttribute("data-token-preset", "sage");

  await a.getByRole("button", { name: "Reset board" }).click();
  await first.close();
  await second.close();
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
  await expect(peer).toContainText("Ada Lovelace");
  await expect(peer).toContainText("#pill-label");

  await a.close();
  await expect(peer).toHaveCount(0);
  await first.close();
  await second.close();
});

test("viewer, commenter, editor, and owner permissions are enforced server-side", async ({
  browser,
  request,
}) => {
  const viewerCtx = await browser.newContext();
  const viewerPage = await viewerCtx.newPage();
  await signInUi(viewerPage, "Maya Lin");
  await expect(viewerPage.locator(".mode-pill")).toHaveText("VIEWER");
  await expect(viewerPage.getByRole("button", { name: "Wider" })).toBeDisabled();
  await viewerPage.locator("critique-welcome-card-1-0-0 h2").click();
  await expect(viewerPage.getByRole("textbox", { name: "Add a critique" })).toHaveCount(0);

  const ada = await signInApi(request, "user-ada");
  const linus = await signInApi(request, "user-linus");
  const maya = await signInApi(request, "user-maya");

  const snapBefore = (await (
    await request.get(`/api/boards/${BASE_ROOM}/snapshot`, {
      headers: { Authorization: `Bearer ${ada.token}` },
    })
  ).json()) as { revision: number };

  const viewerPost = await request.post(`/api/boards/${BASE_ROOM}/operations`, {
    headers: {
      Authorization: `Bearer ${maya.token}`,
      "x-craft-user-id": "user-ada",
    },
    data: {
      op: {
        schemaVersion: 3,
        id: `viewer-http-${Date.now()}`,
        type: "resize-instance",
        instanceId: "welcome-card-1",
        width: 520,
      },
    },
  });
  expect(viewerPost.status()).toBe(403);

  const wsError = await viewerPage.evaluate(
    async ({ token, boardId }) => {
      const ws = new WebSocket(
        `ws://${location.host}/api/boards/${boardId}?token=${encodeURIComponent(token)}`,
      );
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve();
        ws.onerror = () => reject(new Error("WS failed"));
      });
      const reply = await new Promise<Record<string, unknown>>((resolve) => {
        ws.onmessage = (event) => {
          const msg = JSON.parse(event.data as string) as Record<string, unknown>;
          if (msg.type === "error") resolve(msg);
        };
        ws.send(
          JSON.stringify({
            type: "operation",
            op: {
              schemaVersion: 3,
              id: `viewer-ws-${Date.now()}`,
              type: "resize-instance",
              instanceId: "welcome-card-1",
              width: 520,
            },
          }),
        );
      });
      ws.close();
      return reply;
    },
    { token: maya.token, boardId: BASE_ROOM },
  );
  expect(wsError.code).toBe("FORBIDDEN");

  const snapAfterViewer = (await (
    await request.get(`/api/boards/${BASE_ROOM}/snapshot`, {
      headers: { Authorization: `Bearer ${ada.token}` },
    })
  ).json()) as { revision: number };
  expect(snapAfterViewer.revision).toBe(snapBefore.revision);

  // Commenter cannot publish packages or resize board.
  const commenterPublish = await request.post("/api/packages", {
    headers: { Authorization: `Bearer ${linus.token}` },
    data: { manifest: SAMPLE_VALID_PUBLISH_MANIFEST },
  });
  expect(commenterPublish.status()).toBe(403);

  const commenterDenied = await request.post(`/api/boards/${BASE_ROOM}/operations`, {
    headers: { Authorization: `Bearer ${linus.token}` },
    data: {
      op: {
        schemaVersion: 3,
        id: `linus-resize-${Date.now()}`,
        type: "resize-instance",
        instanceId: "welcome-card-1",
        width: 480,
      },
    },
  });
  expect(commenterDenied.status()).toBe(403);

  const commenterAllowed = await request.post(`/api/boards/${BASE_ROOM}/operations`, {
    headers: { Authorization: `Bearer ${linus.token}` },
    data: {
      op: {
        schemaVersion: 3,
        id: `linus-add-${Date.now()}`,
        type: "add-pin",
        pin: {
          schemaVersion: 3,
          id: `linus-pin-${Date.now()}`,
          instanceId: "welcome-card-1",
          target: "heading",
          targetPath: ["card", "heading"],
          needsReattachment: false,
          fallbackX: 0,
          fallbackY: 0,
          text: "Commenter note",
          authorId: "spoofed-id",
          authorName: "Spoofed Name",
          createdAt: 0,
          resolved: false,
          resolvedBy: null,
          replies: [],
        },
      },
    },
  });
  expect(commenterAllowed.status()).toBe(200);
  const appliedPin = (await commenterAllowed.json()) as {
    op: { pin: { authorId: string; authorName: string } };
  };
  expect(appliedPin.op.pin.authorId).toBe("user-linus");
  expect(appliedPin.op.pin.authorName).toBe("Linus Torvalds");

  const nonOwnerManage = await request.put(`/api/boards/${BASE_ROOM}/members`, {
    headers: { Authorization: `Bearer ${linus.token}` },
    data: { userId: "user-maya", role: "editor" },
  });
  expect(nonOwnerManage.status()).toBe(403);

  const demoteLastOwner = await request.put(`/api/boards/${BASE_ROOM}/members`, {
    headers: { Authorization: `Bearer ${ada.token}` },
    data: { userId: "user-ada", role: "editor" },
  });
  expect(demoteLastOwner.status()).toBe(400);

  await viewerCtx.close();
});

test("room validates payloads, deduplicates retries, replays operations, and gates production", async ({
  page,
  request,
}) => {
  expect((await request.get(`/api/boards/${BASE_ROOM}/snapshot`)).status()).toBe(401);

  const ada = await signInApi(request, "user-ada");
  const authHeaders = { Authorization: `Bearer ${ada.token}` };
  expect((await request.get("/api/boards/bad.id/snapshot", { headers: authHeaders })).status()).toBe(400);

  const id = `test-${Date.now()}`;
  const op = {
    schemaVersion: 3,
    id: "same-op",
    type: "resize-instance",
    instanceId: "welcome-card-1",
    width: 440,
  };

  const firstApply = await request.post(`/api/boards/${id}/operations`, {
    headers: authHeaders,
    data: { op },
  });
  expect(firstApply.status()).toBe(200);
  expect(await firstApply.json()).toMatchObject({ revision: 1, duplicate: false });

  const dupApply = await request.post(`/api/boards/${id}/operations`, {
    headers: authHeaders,
    data: { op },
  });
  expect(dupApply.status()).toBe(200);
  expect(await dupApply.json()).toMatchObject({ revision: 1, duplicate: true });

  expect(
    (
      await request.post(`/api/boards/${id}/operations`, {
        headers: authHeaders,
        data: {
          op: { schemaVersion: 3, id: "bad", type: "resize-instance", instanceId: "welcome-card-1", width: 9999 },
        },
      })
    ).status(),
  ).toBe(400);
  expect(
    (
      await request.post(`/api/boards/${id}/operations`, {
        headers: { ...authHeaders, "Content-Type": "application/json" },
        data: "x".repeat(34_000),
      })
    ).status(),
  ).toBe(413);
  expect((await request.get(`/api/boards/${id}/operations?since=-1`, { headers: authHeaders })).status()).toBe(400);

  const replay = (await (
    await request.get(`/api/boards/${id}/operations?since=0`, { headers: authHeaders })
  ).json()) as { revision: number; operations: Array<{ revision: number; id: string }>; truncated: boolean };
  expect(replay.revision).toBe(1);
  expect(replay.truncated).toBe(false);
  expect(replay.operations[0]).toMatchObject({ revision: 1, id: "same-op" });

  await page.goto("/");
  const wsChecks = await page.evaluate(
    async ({ boardId, token }) => {
      const ws = new WebSocket(
        `ws://${location.host}/api/boards/${boardId}?token=${encodeURIComponent(token)}&since=0`,
      );
      const received: Array<Record<string, unknown>> = [];
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve();
        ws.onerror = () => reject(new Error("WS failed"));
      });
      ws.onmessage = (event) => received.push(JSON.parse(event.data as string));
      ws.send(JSON.stringify({ type: "ping", ts: 1234 }));
      ws.send("not json");
      await new Promise((resolve) => setTimeout(resolve, 250));
      ws.close();
      return received;
    },
    { boardId: id, token: ada.token },
  );
  expect(wsChecks.some((m) => m.type === "snapshot")).toBe(true);
  expect(wsChecks.some((m) => m.type === "replay")).toBe(true);
  expect(wsChecks.some((m) => m.type === "pong" && m.ts === 1234)).toBe(true);
  expect(wsChecks.some((m) => m.type === "error" && m.code === "INVALID_JSON")).toBe(true);

  const prodBoard = await request.get(`${PROD_URL}/api/boards/${BASE_ROOM}/snapshot`);
  expect(prodBoard.status()).toBe(401);
  expect(await prodBoard.json()).toMatchObject({ error: "Auth0 board access is not configured" });
  expect((await request.post(`${PROD_URL}/api/auth/session`, { data: { userId: "user-ada" } })).status()).toBe(401);
  expect((await request.get(`${PROD_URL}/api/packages`)).status()).toBe(401);
});
