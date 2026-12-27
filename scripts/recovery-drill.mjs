import assert from "node:assert/strict";
import { spawn } from "node:child_process";

const DEV_PORT = 5197;
const PROD_PORT = 4197;
const DEV_URL = `http://127.0.0.1:${DEV_PORT}`;
const PROD_URL = `http://127.0.0.1:${PROD_PORT}`;
const VITE_BIN = "./node_modules/vite/bin/vite.js";

function startServer(args, label) {
  const child = spawn(process.execPath, ["--experimental-strip-types", VITE_BIN, ...args], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });
  child.on("error", (err) => {
    console.error(`[${label}] spawn error:`, err);
  });
  return { child, getStderr: () => stderr };
}

async function stopServer(proc) {
  if (!proc || proc.child.exitCode !== null) return;
  proc.child.kill("SIGTERM");
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        proc.child.kill("SIGKILL");
      } catch {
        /* already exited */
      }
      resolve();
    }, 5_000);
    proc.child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function waitForReady(url, label, getStderr, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/api/compatibility`);
      if (res.ok) return;
    } catch {
      /* waiting */
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`[${label}] timed out waiting for ${url}. stderr:\n${getStderr()}`);
}

async function jsonRequest(url, options = {}) {
  const res = await fetch(url, options);
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, body };
}

async function main() {
  const boardId = `drill-${Date.now()}`;
  let dev1 = null;
  let dev2 = null;
  let prod = null;

  try {
    // 1. Start dev Worker, write durable state (move, resize, pin, finding), export verified backup, and kill.
    console.log(`[recovery-drill] 1/4 Starting dev Worker on ${DEV_URL} and writing board ${boardId}...`);
    dev1 = startServer(["--host", "127.0.0.1", "--port", String(DEV_PORT), "--strictPort"], "dev-1");
    await waitForReady(DEV_URL, "dev-1", dev1.getStderr);

    const auth1 = await jsonRequest(`${DEV_URL}/api/auth/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: "user-ada" }),
    });
    assert.equal(auth1.status, 200, "dev auth session should succeed");
    const headers1 = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${auth1.body.token}`,
    };

    const ops = [
      {
        schemaVersion: 4,
        id: `${boardId}-move`,
        type: "move-instance",
        instanceId: "welcome-card-1",
        x: 240,
        y: 140,
      },
      {
        schemaVersion: 4,
        id: `${boardId}-resize`,
        type: "resize-instance",
        instanceId: "welcome-card-1",
        width: 440,
      },
      {
        schemaVersion: 4,
        id: `${boardId}-pin`,
        type: "add-pin",
        pin: {
          schemaVersion: 3,
          id: `${boardId}-pin-1`,
          instanceId: "welcome-card-1",
          target: "heading",
          targetPath: ["card", "heading"],
          needsReattachment: false,
          fallbackX: 20,
          fallbackY: 30,
          text: "Persist across DO restart",
          authorId: "user-ada",
          authorName: "Ada Lovelace",
          createdAt: Date.now(),
          resolved: false,
          resolvedBy: null,
          replies: [],
        },
      },
      {
        schemaVersion: 4,
        id: `${boardId}-finding`,
        type: "record-findings",
        instanceId: "welcome-card-1",
        findings: [
          {
            schemaVersion: 2,
            id: `${boardId}-f1`,
            dedupeKey: "welcome-card-1|1.0.0|440|paper|default|card|horizontal-overflow",
            instanceId: "welcome-card-1",
            packageName: "@craft/welcome-card",
            packageVersion: "1.0.0",
            viewportWidth: 440,
            theme: "paper",
            state: "default",
            target: "card",
            rule: "horizontal-overflow",
            severity: "pass",
            status: "open",
            resolutionReason: null,
            resolvedBy: null,
            resolvedAt: null,
            measured: "440px / 440px",
            expected: "scrollWidth <= clientWidth",
            message: "No overflow",
            checkedAt: Date.now(),
          },
        ],
      },
    ];

    let lastRev = 0;
    for (const op of ops) {
      const res = await jsonRequest(`${DEV_URL}/api/boards/${boardId}/operations`, {
        method: "POST",
        headers: headers1,
        body: JSON.stringify({ op }),
      });
      assert.equal(res.status, 200, `op ${op.id} should succeed`);
      lastRev = res.body.revision;
    }

    const exported = await jsonRequest(`${DEV_URL}/api/boards/${boardId}/export`, {
      headers: { Authorization: `Bearer ${auth1.body.token}` },
    });
    assert.equal(exported.status, 200, "backup export should succeed");
    assert.match(exported.body.sha256, /^[0-9a-f]{64}$/, "backup should carry SHA-256 checksum");
    const backup = exported.body;

    console.log(`[recovery-drill] Shutting down dev-1 (rev=${lastRev}) to simulate room restart...`);
    await stopServer(dev1);
    dev1 = null;

    // 2. Restart dev Worker against persisted local Durable Object SQLite state & verify zero loss.
    console.log(`[recovery-drill] 2/4 Restarting dev Worker on ${DEV_URL} and verifying SQLite recovery...`);
    dev2 = startServer(["--host", "127.0.0.1", "--port", String(DEV_PORT), "--strictPort"], "dev-2");
    await waitForReady(DEV_URL, "dev-2", dev2.getStderr);

    const auth2 = await jsonRequest(`${DEV_URL}/api/auth/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: "user-ada" }),
    });
    assert.equal(auth2.status, 200, "post-restart auth session should succeed");
    const headers2 = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${auth2.body.token}`,
    };

    const snapAfterRestart = await jsonRequest(`${DEV_URL}/api/boards/${boardId}/snapshot`, {
      headers: { Authorization: `Bearer ${auth2.body.token}` },
    });
    assert.equal(snapAfterRestart.status, 200, "snapshot after restart should succeed");
    assert.equal(snapAfterRestart.body.revision, lastRev, "revision must survive restart");
    assert.equal(snapAfterRestart.body.board.instances[0].x, 240, "x coordinate must survive restart");
    assert.equal(snapAfterRestart.body.board.instances[0].y, 140, "y coordinate must survive restart");
    assert.equal(snapAfterRestart.body.board.instances[0].width, 440, "width must survive restart");
    assert.equal(snapAfterRestart.body.board.pins.length, 1, "pin must survive restart");
    assert.equal(snapAfterRestart.body.board.pins[0].text, "Persist across DO restart");
    assert.equal(snapAfterRestart.body.board.findings.length, 1, "finding must survive restart");

    const hist = await jsonRequest(`${DEV_URL}/api/boards/${boardId}/history`, {
      headers: { Authorization: `Bearer ${auth2.body.token}` },
    });
    assert.equal(hist.status, 200, "history should load after restart");
    assert.ok(hist.body.history.length >= 4, "history entries must survive restart");

    const audit = await jsonRequest(`${DEV_URL}/api/boards/${boardId}/audit`, {
      headers: { Authorization: `Bearer ${auth2.body.token}` },
    });
    assert.equal(audit.status, 200, "audit log should load after restart");

    // 3. History restore & verified backup import (plus tamper rejection).
    console.log("[recovery-drill] 3/4 Testing accidental reset -> history restore -> tamper rejection -> backup import...");
    const reset1 = await jsonRequest(`${DEV_URL}/api/boards/${boardId}/operations`, {
      method: "POST",
      headers: headers2,
      body: JSON.stringify({ op: { schemaVersion: 4, id: `${boardId}-reset-1`, type: "reset" } }),
    });
    assert.equal(reset1.status, 200);

    const restored = await jsonRequest(`${DEV_URL}/api/boards/${boardId}/restore`, {
      method: "POST",
      headers: headers2,
      body: JSON.stringify({ targetRevision: lastRev }),
    });
    assert.equal(restored.status, 200, "history restore should succeed");

    const snapRestored = await jsonRequest(`${DEV_URL}/api/boards/${boardId}/snapshot`, {
      headers: { Authorization: `Bearer ${auth2.body.token}` },
    });
    assert.equal(snapRestored.body.board.instances[0].x, 240);
    assert.equal(snapRestored.body.board.instances[0].width, 440);
    assert.equal(snapRestored.body.board.pins.length, 1);

    const reset2 = await jsonRequest(`${DEV_URL}/api/boards/${boardId}/operations`, {
      method: "POST",
      headers: headers2,
      body: JSON.stringify({ op: { schemaVersion: 4, id: `${boardId}-reset-2`, type: "reset" } }),
    });
    assert.equal(reset2.status, 200);

    const tampered = await jsonRequest(`${DEV_URL}/api/boards/${boardId}/import`, {
      method: "POST",
      headers: headers2,
      body: JSON.stringify({ ...backup, revision: 9999 }),
    });
    assert.equal(tampered.status, 400, "tampered backup must be rejected with 400");

    const imported = await jsonRequest(`${DEV_URL}/api/boards/${boardId}/import`, {
      method: "POST",
      headers: headers2,
      body: JSON.stringify(backup),
    });
    assert.equal(imported.status, 200, "valid SHA-256 backup import should succeed");

    const snapImported = await jsonRequest(`${DEV_URL}/api/boards/${boardId}/snapshot`, {
      headers: { Authorization: `Bearer ${auth2.body.token}` },
    });
    assert.equal(snapImported.body.board.instances[0].x, 240);
    assert.equal(snapImported.body.board.instances[0].width, 440);
    assert.equal(snapImported.body.board.pins.length, 1);
    assert.equal(snapImported.body.board.findings.length, 1);

    await stopServer(dev2);
    dev2 = null;

    // 4. Failed deployment / misconfigured production fail-closed check (expects 401).
    console.log(`[recovery-drill] 4/4 Starting unconfigured production preview on ${PROD_URL} to verify fail-closed 401...`);
    prod = startServer(["preview", "--host", "127.0.0.1", "--port", String(PROD_PORT), "--strictPort"], "prod");
    await waitForReady(PROD_URL, "prod", prod.getStderr);

    const prodSnap = await jsonRequest(`${PROD_URL}/api/boards/${boardId}/snapshot`);
    const prodPkgs = await jsonRequest(`${PROD_URL}/api/packages`);
    const prodAuth = await jsonRequest(`${PROD_URL}/api/auth/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: "user-ada" }),
    });
    assert.equal(prodSnap.status, 401, "unconfigured production snapshot must return 401");
    assert.equal(prodPkgs.status, 401, "unconfigured production packages must return 401");
    assert.equal(prodAuth.status, 401, "unconfigured production dev-auth must return 401");

    console.log("[recovery-drill] PASS: room restart, history restore, tamper rejection, backup import, and fail-closed 401 all verified.");
  } finally {
    await stopServer(dev1);
    await stopServer(dev2);
    await stopServer(prod);
  }
}

main().catch((err) => {
  console.error("[recovery-drill] FAIL:", err);
  process.exit(1);
});
