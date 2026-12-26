import { test, expect, type Page } from "@playwright/test";

const BASE_ROOM = "welcome-card";
const PROD_URL = "http://127.0.0.1:4187";

async function signInUi(page: Page, name: string) {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Sign in to review" })).toBeVisible();
  await page.getByRole("button", { name: new RegExp(name) }).click();
  await expect(page.getByText("LIVE ROOM")).toBeVisible();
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
  const body = (await res.json()) as { token: string; user: { id: string; name: string } };
  return body;
}

test("two signed-in reviewers collaborate, refresh, disconnect/reconnect, and recover durable state", async ({
  browser,
}) => {
  const first = await browser.newContext();
  const second = await browser.newContext();
  const a = await first.newPage();
  const b = await second.newPage();

  await Promise.all([signInUi(a, "Ada Lovelace"), signInUi(b, "Grace Hopper")]);

  // Reset board to known baseline.
  await a.getByRole("button", { name: "Reset board" }).click();
  await expect(b.locator(".artboard-footer")).toContainText("360 × auto");

  // Width sync.
  await a.getByRole("button", { name: "Wider" }).click();
  await expect(b.locator(".artboard-footer")).toContainText("400 × auto");

  // Overlay stays inside Shadow Root and survives token switch without remounting.
  await a.locator("critique-sample-card button.secondary").click();
  await expect(a.locator("critique-sample-card [data-critique-id=overlay]")).toBeVisible();
  await expect(a.locator("body > .overlay")).toHaveCount(0);

  await a.getByRole("button", { name: "Slate" }).click();
  await expect(b.locator(".artboard")).toHaveAttribute("data-token-preset", "slate");
  await expect(a.locator("critique-sample-card [data-critique-id=overlay]")).toBeVisible();
  await expect
    .poll(() =>
      b
        .locator("critique-sample-card .surface")
        .evaluate((el) => getComputedStyle(el).backgroundColor),
    )
    .toBe("rgb(24, 34, 30)");

  // Drag placement sync.
  const heading = a.locator(".artboard-heading");
  const box = await heading.boundingBox();
  if (!box) throw new Error("Missing artboard heading bounds");
  const beforeLeft = await b.locator(".artboard").evaluate((el) => parseFloat(getComputedStyle(el).left));
  await a.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await a.mouse.down();
  await a.mouse.move(box.x + box.width / 2 + 80, box.y + box.height / 2 + 40, { steps: 4 });
  await a.mouse.up();
  await expect
    .poll(async () => b.locator(".artboard").evaluate((el) => parseFloat(getComputedStyle(el).left)))
    .toBeGreaterThan(beforeLeft + 40);

  // Inspect Shadow DOM, pin comment, reply, and resolve.
  await a.locator("critique-sample-card h2").click();
  await expect(a.locator(".selection-card strong")).toHaveText("heading");
  await a.getByRole("textbox", { name: "Add a critique" }).fill("Check heading contrast on Slate");
  await a.getByRole("button", { name: "Pin comment" }).click();
  await expect(b.getByText("Check heading contrast on Slate")).toBeVisible();

  await b.getByRole("textbox", { name: "Reply to heading" }).fill("Updated accent tokens");
  await b.getByRole("button", { name: "Reply" }).click();
  await expect(a.getByText("Updated accent tokens")).toBeVisible();

  await a.getByRole("button", { name: "Resolve" }).click();
  await expect(b.locator(".thread-top")).toContainText("Resolved");

  // Clear localStorage in both tabs and reload independently to prove SQLite is source of truth.
  await a.evaluate(() => localStorage.clear());
  await b.evaluate(() => localStorage.clear());
  await Promise.all([a.reload(), b.reload()]);
  await expect(a.getByText("LIVE ROOM")).toBeVisible();
  await expect(b.getByText("LIVE ROOM")).toBeVisible();
  await expect(a.locator(".artboard")).toHaveAttribute("data-token-preset", "slate");
  await expect(b.locator(".artboard-footer")).toContainText("400 × auto");
  await expect(b.getByText("Check heading contrast on Slate")).toBeVisible();
  await expect(b.getByText("Updated accent tokens")).toBeVisible();
  await expect(a.locator(".thread-top")).toContainText("Resolved");

  // Disconnect Grace's socket, queue an edit into the temporary unsent buffer while Ada edits online,
  // then reconnect and confirm snapshot + replay + flush convergence.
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

  // Force Grace to reconnect through the interceptor by reloading once offline-simulated.
  await b.reload();
  await expect.poll(() => droppedOnce).toBe(true);
  await expect(b.getByText("OFFLINE")).toBeVisible();

  // Ada edits online while Grace is disconnected.
  await a.getByRole("button", { name: "Wider" }).click();
  await expect(a.locator(".artboard-footer")).toContainText("440 × auto");

  // Grace queues a token switch offline into the localStorage unsent buffer.
  await b.getByRole("button", { name: "Sage" }).click();
  await expect(b.getByTestId("unsent-badge")).toContainText("1 unsent");

  // Allow reconnect.
  dropSockets = false;
  await expect(b.getByText("LIVE ROOM")).toBeVisible({ timeout: 10_000 });
  await expect(b.getByTestId("unsent-badge")).toHaveCount(0);

  // Both converge on width=440 (from Ada) AND tokenPreset=sage (flushed from Grace).
  await expect(a.locator(".artboard-footer")).toContainText("440 × auto");
  await expect(b.locator(".artboard-footer")).toContainText("440 × auto");
  await expect(a.locator(".artboard")).toHaveAttribute("data-token-preset", "sage");
  await expect(b.locator(".artboard")).toHaveAttribute("data-token-preset", "sage");

  // Read-only review UI mode disables editing and commenting.
  await b.goto("/?review=1");
  await expect(b.getByText("READ ONLY")).toBeVisible();
  await expect(b.getByRole("button", { name: "Wider" })).toBeDisabled();
  await expect(b.getByText("Check heading contrast on Slate")).toBeVisible();

  await a.getByRole("button", { name: "Reset board" }).click();
  await first.close();
  await second.close();
});

test("transient presence shows cursor and element selection and clears on disconnect", async ({
  browser,
}) => {
  const first = await browser.newContext();
  const second = await browser.newContext();
  const a = await first.newPage();
  const b = await second.newPage();

  await Promise.all([signInUi(a, "Ada Lovelace"), signInUi(b, "Grace Hopper")]);
  await a.locator(".stage-viewport").hover({ position: { x: 140, y: 120 } });
  await a.locator("critique-sample-card h2").click();

  const peer = b.locator('.peer-cursor[data-peer-id="user-ada"]');
  await expect(peer).toBeVisible();
  await expect(peer).toContainText("Ada Lovelace");
  await expect(peer).toContainText("#heading");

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
  await viewerPage.locator("critique-sample-card h2").click();
  await expect(viewerPage.getByRole("textbox", { name: "Add a critique" })).toHaveCount(0);

  const ada = await signInApi(request, "user-ada");
  const linus = await signInApi(request, "user-linus");
  const maya = await signInApi(request, "user-maya");

  const snapBefore = (await (
    await request.get(`/api/boards/${BASE_ROOM}/snapshot`, {
      headers: { Authorization: `Bearer ${ada.token}` },
    })
  ).json()) as { revision: number };

  // Viewer cannot edit via HTTP POST or forged x-craft-user-id header.
  const viewerPost = await request.post(`/api/boards/${BASE_ROOM}/operations`, {
    headers: {
      Authorization: `Bearer ${maya.token}`,
      "x-craft-user-id": "user-ada",
    },
    data: {
      op: {
        schemaVersion: 2,
        id: `viewer-http-${Date.now()}`,
        type: "resize-instance",
        instanceId: "welcome-card-1",
        width: 520,
      },
    },
  });
  expect(viewerPost.status()).toBe(403);

  // Viewer cannot edit via WebSocket directly either.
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
              schemaVersion: 2,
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

  // Commenter can comment/reply/resolve, but cannot move/resize/set-token/reset.
  const commenterDenied = await request.post(`/api/boards/${BASE_ROOM}/operations`, {
    headers: { Authorization: `Bearer ${linus.token}` },
    data: {
      op: {
        schemaVersion: 2,
        id: `linus-resize-${Date.now()}`,
        type: "resize-instance",
        instanceId: "welcome-card-1",
        width: 480,
      },
    },
  });
  expect(commenterDenied.status()).toBe(403);

  const pinId = `linus-pin-${Date.now()}`;
  const commenterAllowed = await request.post(`/api/boards/${BASE_ROOM}/operations`, {
    headers: { Authorization: `Bearer ${linus.token}` },
    data: {
      op: {
        schemaVersion: 2,
        id: `linus-add-${Date.now()}`,
        type: "add-pin",
        pin: {
          schemaVersion: 2,
          id: pinId,
          instanceId: "welcome-card-1",
          target: "heading",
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

  // Non-owner cannot manage board members; owner cannot demote the last owner.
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

  // Owner promotes Maya to editor, Maya edits successfully, then owner removes override.
  const promote = await request.put(`/api/boards/${BASE_ROOM}/members`, {
    headers: { Authorization: `Bearer ${ada.token}` },
    data: { userId: "user-maya", role: "editor" },
  });
  expect(promote.status()).toBe(200);
  const mayaEdit = await request.post(`/api/boards/${BASE_ROOM}/operations`, {
    headers: { Authorization: `Bearer ${maya.token}` },
    data: {
      op: {
        schemaVersion: 2,
        id: `maya-edit-${Date.now()}`,
        type: "set-token",
        instanceId: "welcome-card-1",
        tokenPreset: "paper",
      },
    },
  });
  expect(mayaEdit.status()).toBe(200);

  const revert = await request.put(`/api/boards/${BASE_ROOM}/members`, {
    headers: { Authorization: `Bearer ${ada.token}` },
    data: { userId: "user-maya", role: "remove" },
  });
  expect(revert.status()).toBe(200);

  await viewerCtx.close();
});

test("room validates payloads, deduplicates retries, replays operations, and gates production", async ({
  page,
  request,
}) => {
  // Unauthenticated access denied.
  expect((await request.get(`/api/boards/${BASE_ROOM}/snapshot`)).status()).toBe(401);

  const ada = await signInApi(request, "user-ada");
  const authHeaders = { Authorization: `Bearer ${ada.token}` };
  expect((await request.get("/api/boards/bad.id/snapshot", { headers: authHeaders })).status()).toBe(400);

  const id = `test-${Date.now()}`;
  const op = {
    schemaVersion: 2,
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

  // Duplicate op.id does not increment revision.
  const dupApply = await request.post(`/api/boards/${id}/operations`, {
    headers: authHeaders,
    data: { op },
  });
  expect(dupApply.status()).toBe(200);
  expect(await dupApply.json()).toMatchObject({ revision: 1, duplicate: true });

  // Invalid operations & malformed inputs are rejected.
  expect(
    (
      await request.post(`/api/boards/${id}/operations`, {
        headers: authHeaders,
        data: { op: { schemaVersion: 2, id: "bad", type: "resize-instance", instanceId: "welcome-card-1", width: 9999 } },
      })
    ).status(),
  ).toBe(400);
  expect(
    (
      await request.post(`/api/boards/${id}/operations`, {
        headers: { ...authHeaders, "Content-Type": "application/json" },
        data: "x".repeat(17_000),
      })
    ).status(),
  ).toBe(413);
  expect((await request.get(`/api/boards/${id}/operations?since=-1`, { headers: authHeaders })).status()).toBe(400);

  // Replay endpoint returns stored ops in revision order.
  const replay = (await (
    await request.get(`/api/boards/${id}/operations?since=0`, { headers: authHeaders })
  ).json()) as { revision: number; operations: Array<{ revision: number; id: string }>; truncated: boolean };
  expect(replay.revision).toBe(1);
  expect(replay.truncated).toBe(false);
  expect(replay.operations).toHaveLength(1);
  expect(replay.operations[0]).toMatchObject({ revision: 1, id: "same-op" });

  // WebSocket ping/pong, sync replay, and malformed frame handling.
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

  // Production preview denies board and dev auth endpoints until Auth0 is configured.
  const prodBoard = await request.get(`${PROD_URL}/api/boards/${BASE_ROOM}/snapshot`);
  expect(prodBoard.status()).toBe(401);
  expect(await prodBoard.json()).toMatchObject({ error: "Auth0 board access is not configured" });

  const prodAuth = await request.post(`${PROD_URL}/api/auth/session`, {
    data: { userId: "user-ada" },
  });
  expect(prodAuth.status()).toBe(401);
});
