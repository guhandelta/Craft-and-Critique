import { test, expect } from "@playwright/test";

test("component behavior: overlays, focus/shortcuts, fonts, tokens, multi-size layout, and unmount cleanup", async ({
  page,
  request,
}, testInfo) => {
  const boardId = `comp-${Date.now()}-${testInfo.project.name}`;
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  const authRes = await request.post("http://127.0.0.1:5187/api/auth/session", {
    data: { userId: "user-ada" },
  });
  expect(authRes.ok()).toBe(true);
  const ada = (await authRes.json()) as { token: string };
  const authHeaders = { Authorization: `Bearer ${ada.token}` };

  await page.goto(`/?board=${boardId}`);
  await expect(page.getByRole("heading", { name: "Sign in to review" })).toBeVisible();
  await page.getByRole("button", { name: /Ada Lovelace/ }).click();
  await expect(page.getByText("LIVE ROOM")).toBeVisible();

  const card = page.locator('[data-instance-id="welcome-card-1"] critique-welcome-card-1-0-0');
  await expect(card).toBeVisible();

  // 1. Overlays stay inside the artboard Shadow Root, survive token switching, and dismiss on Escape.
  await card.locator("button.secondary").click();
  const overlayState = await page.evaluate(() => {
    const host = document.querySelector('[data-instance-id="welcome-card-1"] critique-welcome-card-1-0-0');
    const inShadow = Boolean(host?.shadowRoot?.querySelector('[data-critique-id="overlay"]'));
    const inBody = Boolean(document.body.querySelector(":scope > [data-critique-id='overlay']"));
    return { inShadow, inBody };
  });
  expect(overlayState).toEqual({ inShadow: true, inBody: false });

  await page.getByRole("button", { name: "Sage" }).click();
  await expect(card.locator('[data-critique-id="overlay"]')).toBeVisible();
  await page.getByRole("button", { name: "Slate" }).click();
  await expect(card.locator('[data-critique-id="overlay"]')).toBeVisible();
  await page.getByRole("button", { name: "Paper" }).click();
  await expect(card.locator('[data-critique-id="overlay"]')).toBeVisible();

  await card.locator("button.secondary").evaluate((el) => (el as HTMLElement).focus());
  await page.keyboard.press("Escape");
  await expect(card.locator('[data-critique-id="overlay"]')).toHaveCount(0);

  // 2. Shadow Root focus handling & Spacebar canvas shortcut yielding inside artboard.
  const focusedInsideShadow = await page.evaluate(() => {
    const host = document.querySelector('[data-instance-id="welcome-card-1"] critique-welcome-card-1-0-0');
    const btn = host?.shadowRoot?.querySelector("button.primary") as HTMLElement | null;
    btn?.focus();
    return host?.shadowRoot?.activeElement?.getAttribute("data-critique-id") ?? null;
  });
  expect(focusedInsideShadow).toBe("primary-action");
  await page.keyboard.press("Space");
  await expect(page.locator(".stage-label")).toContainText("PAN 0,0");

  // 3. Computed fontFamily & all three design-token presets.
  const surfaceStyle = () =>
    page.evaluate(() => {
      const host = document.querySelector('[data-instance-id="welcome-card-1"] critique-welcome-card-1-0-0');
      const surface = host?.shadowRoot?.querySelector(".surface") as HTMLElement | null;
      if (!surface) return null;
      const cs = getComputedStyle(surface);
      return { fontFamily: cs.fontFamily, backgroundColor: cs.backgroundColor };
    });

  const paperStyle = await surfaceStyle();
  expect(paperStyle?.fontFamily.toLowerCase()).toContain("inter");
  expect(paperStyle?.backgroundColor).toBe("rgb(255, 255, 255)");

  await page.getByRole("button", { name: "Sage" }).click();
  await expect.poll(async () => (await surfaceStyle())?.backgroundColor).toBe("rgb(237, 244, 237)");

  await page.getByRole("button", { name: "Slate" }).click();
  await expect.poll(async () => (await surfaceStyle())?.backgroundColor).toBe("rgb(24, 34, 30)");

  await page.getByRole("button", { name: "Paper" }).click();
  await expect.poll(async () => (await surfaceStyle())?.backgroundColor).toBe("rgb(255, 255, 255)");

  // 4. Multiple artboard sizes (240px, 360px, 560px) have no horizontal overflow and keep nested pill clickable.
  const assertNoOverflow = async (expectedWidth: number) => {
    await expect(page.locator('[data-instance-id="welcome-card-1"] .artboard-footer')).toContainText(
      `${expectedWidth} × auto`,
    );
    const metrics = await page.evaluate(() => {
      const host = document.querySelector('[data-instance-id="welcome-card-1"] critique-welcome-card-1-0-0');
      const surface = host?.shadowRoot?.querySelector(".surface") as HTMLElement | null;
      if (!surface) return null;
      return { scrollWidth: surface.scrollWidth, clientWidth: surface.clientWidth };
    });
    expect(metrics).not.toBeNull();
    expect(metrics!.scrollWidth).toBeLessThanOrEqual(metrics!.clientWidth + 1);
    await expect(card.locator("critique-status-pill-1-0-0 .pill")).toBeVisible();
  };

  for (let i = 0; i < 3; i++) await page.getByRole("button", { name: "Narrower" }).click();
  await assertNoOverflow(240);

  for (let i = 0; i < 3; i++) await page.getByRole("button", { name: "Wider" }).click();
  await assertNoOverflow(360);

  for (let i = 0; i < 5; i++) await page.getByRole("button", { name: "Wider" }).click();
  await assertNoOverflow(560);

  // 5. Cleanup on removal: add a second instance via room API, open its overlay, then remove it cleanly.
  const secondId = `cleanup-${Date.now()}`;
  const addRes = await request.post(`http://127.0.0.1:5187/api/boards/${boardId}/operations`, {
    headers: authHeaders,
    data: {
      op: {
        schemaVersion: 4,
        id: `add-${secondId}`,
        type: "add-instance",
        instance: {
          schemaVersion: 2,
          id: secondId,
          tagName: "critique-welcome-card-1-0-0",
          packageName: "@craft/welcome-card",
          packageVersion: "1.0.0",
          bundleUrl: "/api/packages/%40craft%2Fwelcome-card/1.0.0/bundle.js",
          integrity: "seeded-welcome-card-1.0.0",
          state: "default",
          title: "Cleanup probe",
          x: 620,
          y: 125,
          width: 300,
          tokenPreset: "paper",
        },
      },
    },
  });
  expect(addRes.status()).toBe(200);

  const secondArtboard = page.locator(`[data-instance-id="${secondId}"]`);
  await expect(secondArtboard.locator("critique-welcome-card-1-0-0")).toBeVisible();
  await secondArtboard.locator("critique-welcome-card-1-0-0 button.secondary").click();
  await expect(secondArtboard.locator('critique-welcome-card-1-0-0 [data-critique-id="overlay"]')).toBeVisible();

  const removeRes = await request.post(`http://127.0.0.1:5187/api/boards/${boardId}/operations`, {
    headers: authHeaders,
    data: {
      op: {
        schemaVersion: 4,
        id: `rem-${secondId}`,
        type: "remove-instance",
        instanceId: secondId,
      },
    },
  });
  expect(removeRes.status()).toBe(200);
  await expect(secondArtboard).toHaveCount(0);

  const leakedOverlays = await page.evaluate(
    () => document.body.querySelectorAll('[data-critique-id="overlay"]').length,
  );
  expect(leakedOverlays).toBe(0);
  expect(pageErrors).toEqual([]);
});
