import { DurableObject } from "cloudflare:workers";
import { createAuditEntry, type AuditEntry } from "./lib/audit";
import {
  buildImmutableBundleUrl,
  computeContentIntegrity,
  isComponentManifest,
  isPackageName,
  isSemver,
  runPublicationChecks,
  SEEDED_MANIFESTS,
  type ComponentManifest,
  type PublicationReport,
  type RegistryPackage,
} from "./lib/registry";

const MAX_MANIFEST_BODY_BYTES = 64_000;

type PackageRow = {
  package_name: string;
  version: string;
  tag_name: string;
  title: string;
  status: "approved" | "rejected";
  bundle_url: string;
  integrity: string;
  manifest_json: string;
  report_json: string;
  entry_source: string;
  published_by: string;
  published_at: number;
};

type AuditRow = {
  id: string;
  action: AuditEntry["action"];
  actor_id: string;
  actor_name: string;
  target: string;
  detail: string;
  created_at: number;
};

function noStoreJson(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

function rowToPackage(row: PackageRow): RegistryPackage {
  const manifest = JSON.parse(row.manifest_json) as ComponentManifest;
  const report = JSON.parse(row.report_json) as PublicationReport;
  return {
    packageName: row.package_name,
    version: row.version,
    tagName: row.tag_name,
    title: row.title,
    status: row.status,
    bundleUrl: row.bundle_url,
    integrity: row.integrity,
    critiqueIds: manifest.critiqueIds,
    tokenInputs: manifest.tokenInputs,
    manifest,
    report,
    publishedBy: row.published_by,
    publishedAt: row.published_at,
  };
}

export class ComponentRegistry extends DurableObject<unknown> {
  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env);
    this.ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS packages (
          package_name TEXT NOT NULL,
          version TEXT NOT NULL,
          tag_name TEXT NOT NULL,
          title TEXT NOT NULL,
          status TEXT NOT NULL,
          bundle_url TEXT NOT NULL,
          integrity TEXT NOT NULL,
          manifest_json TEXT NOT NULL,
          report_json TEXT NOT NULL,
          entry_source TEXT NOT NULL,
          published_by TEXT NOT NULL,
          published_at INTEGER NOT NULL,
          PRIMARY KEY (package_name, version)
        )
      `);
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS audit_log (
          id TEXT PRIMARY KEY,
          action TEXT NOT NULL,
          actor_id TEXT NOT NULL,
          actor_name TEXT NOT NULL,
          target TEXT NOT NULL,
          detail TEXT NOT NULL,
          created_at INTEGER NOT NULL
        )
      `);
      for (const manifest of SEEDED_MANIFESTS) {
        const existing = this.ctx.storage.sql
          .exec<{ package_name: string }>(
            "SELECT package_name FROM packages WHERE package_name = ? AND version = ?",
            manifest.packageName,
            manifest.version,
          )
          .toArray();
        if (existing.length > 0) continue;
        const report = runPublicationChecks(manifest);
        const integrity = await computeContentIntegrity(manifest.entrySource);
        const bundleUrl = buildImmutableBundleUrl(manifest.packageName, manifest.version);
        this.ctx.storage.sql.exec(
          `INSERT OR IGNORE INTO packages (
            package_name, version, tag_name, title, status, bundle_url, integrity,
            manifest_json, report_json, entry_source, published_by, published_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          manifest.packageName,
          manifest.version,
          manifest.tagName,
          manifest.title,
          report.approved ? "approved" : "rejected",
          bundleUrl,
          integrity,
          JSON.stringify(manifest),
          JSON.stringify(report),
          manifest.entrySource,
          "system",
          Date.now(),
        );
      }
    });
  }

  private recordAudit(entry: AuditEntry) {
    this.ctx.storage.sql.exec(
      "INSERT INTO audit_log (id, action, actor_id, actor_name, target, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      entry.id,
      entry.action,
      entry.actorId,
      entry.actorName,
      entry.target,
      entry.detail,
      entry.createdAt,
    );
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/internal/verify") {
      const packageName = url.searchParams.get("packageName") ?? "";
      const version = url.searchParams.get("version") ?? "";
      if (!isPackageName(packageName) || !isSemver(version)) {
        return noStoreJson({ approved: false, status: "invalid" }, 400);
      }
      const row = this.ctx.storage.sql
        .exec<PackageRow>(
          "SELECT * FROM packages WHERE package_name = ? AND version = ?",
          packageName,
          version,
        )
        .toArray()[0];
      if (!row || row.status !== "approved") {
        return noStoreJson({ approved: false, status: row?.status ?? "missing" }, 403);
      }
      const pkg = rowToPackage(row);
      return noStoreJson({
        approved: true,
        packageName: pkg.packageName,
        version: pkg.version,
        tagName: pkg.tagName,
        bundleUrl: pkg.bundleUrl,
        integrity: pkg.integrity,
        critiqueIds: pkg.critiqueIds,
      });
    }

    if (url.pathname === "/api/packages/audit" && request.method === "GET") {
      const rows = this.ctx.storage.sql
        .exec<AuditRow>("SELECT * FROM audit_log ORDER BY created_at DESC LIMIT 100")
        .toArray();
      const entries: AuditEntry[] = rows.map((row) => ({
        id: row.id,
        action: row.action,
        actorId: row.actor_id,
        actorName: row.actor_name,
        target: row.target,
        detail: row.detail,
        createdAt: row.created_at,
      }));
      return noStoreJson({ entries });
    }

    if (url.pathname === "/api/packages") {
      if (request.method === "GET") {
        const rows = this.ctx.storage.sql
          .exec<PackageRow>("SELECT * FROM packages ORDER BY published_at ASC, package_name ASC, version ASC")
          .toArray();
        let packages = rows.map(rowToPackage);
        if (url.searchParams.get("pinnedOnly") === "1") {
          let allowed = new Set<string>();
          try {
            const parsed = JSON.parse(url.searchParams.get("pinned") ?? "[]") as string[];
            if (Array.isArray(parsed)) allowed = new Set(parsed);
          } catch {
            allowed = new Set();
          }
          packages = packages.filter(
            (pkg) => pkg.status === "approved" && allowed.has(`${pkg.packageName}@${pkg.version}`),
          );
        }
        return noStoreJson({ packages });
      }
      if (request.method === "POST") {
        const contentLength = Number(request.headers.get("content-length") ?? "0");
        if (Number.isFinite(contentLength) && contentLength > MAX_MANIFEST_BODY_BYTES) {
          return noStoreJson({ error: "Manifest payload too large", code: "PAYLOAD_TOO_LARGE" }, 413);
        }
        const text = await request.text();
        if (text.length > MAX_MANIFEST_BODY_BYTES) {
          return noStoreJson({ error: "Manifest payload too large", code: "PAYLOAD_TOO_LARGE" }, 413);
        }
        let body: unknown;
        try {
          body = JSON.parse(text);
        } catch {
          return noStoreJson({ error: "Malformed JSON", code: "INVALID_JSON" }, 400);
        }
        const candidate =
          body && typeof body === "object" && "manifest" in (body as Record<string, unknown>)
            ? (body as Record<string, unknown>).manifest
            : body;
        if (!isComponentManifest(candidate)) {
          return noStoreJson({ error: "Invalid component manifest", code: "INVALID_MANIFEST" }, 400);
        }

        const existing = this.ctx.storage.sql
          .exec<PackageRow>(
            "SELECT * FROM packages WHERE package_name = ? AND version = ?",
            candidate.packageName,
            candidate.version,
          )
          .toArray()[0];
        if (existing && existing.status === "approved") {
          return noStoreJson(
            {
              error: `Package ${candidate.packageName}@${candidate.version} is already approved and immutable`,
              code: "IMMUTABLE_PACKAGE",
            },
            409,
          );
        }

        const tagConflict = this.ctx.storage.sql
          .exec<{ package_name: string; version: string }>(
            "SELECT package_name, version FROM packages WHERE status = 'approved' AND tag_name = ? AND NOT (package_name = ? AND version = ?)",
            candidate.tagName,
            candidate.packageName,
            candidate.version,
          )
          .toArray()[0];
        if (tagConflict) {
          return noStoreJson(
            {
              error: `Custom element tag "${candidate.tagName}" is already registered by ${tagConflict.package_name}@${tagConflict.version}`,
              code: "TAG_CONFLICT",
            },
            409,
          );
        }

        const report = runPublicationChecks(candidate);
        const integrity = await computeContentIntegrity(candidate.entrySource);
        const bundleUrl = buildImmutableBundleUrl(candidate.packageName, candidate.version);
        const status = report.approved ? "approved" : "rejected";
        const publishedBy = request.headers.get("x-craft-user-id") || "unknown";
        const publishedByName = request.headers.get("x-craft-user-name") || publishedBy;
        const publishedAt = Date.now();

        this.ctx.storage.sql.exec(
          `INSERT OR REPLACE INTO packages (
            package_name, version, tag_name, title, status, bundle_url, integrity,
            manifest_json, report_json, entry_source, published_by, published_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          candidate.packageName,
          candidate.version,
          candidate.tagName,
          candidate.title,
          status,
          bundleUrl,
          integrity,
          JSON.stringify(candidate),
          JSON.stringify(report),
          candidate.entrySource,
          publishedBy,
          publishedAt,
        );

        const failedChecks = report.checks.filter((c) => !c.passed).map((c) => c.id);
        this.recordAudit(
          createAuditEntry({
            action: report.approved ? "package.published" : "package.rejected",
            actorId: publishedBy,
            actorName: publishedByName,
            target: `${candidate.packageName}@${candidate.version}`,
            detail: report.approved
              ? `Approved (${integrity.slice(0, 16)})`
              : `Failed checks: ${failedChecks.join(", ")}`,
            createdAt: publishedAt,
          }),
        );

        const pkg: RegistryPackage = {
          packageName: candidate.packageName,
          version: candidate.version,
          tagName: candidate.tagName,
          title: candidate.title,
          status,
          bundleUrl,
          integrity,
          critiqueIds: candidate.critiqueIds,
          tokenInputs: candidate.tokenInputs,
          manifest: candidate,
          report,
          publishedBy,
          publishedAt,
        };
        if (!report.approved) {
          return noStoreJson({ error: "Publication checks failed", code: "CHECKS_FAILED", package: pkg }, 422);
        }
        return noStoreJson({ package: pkg }, 201);
      }
      return noStoreJson({ error: "Method not allowed" }, 405);
    }

    const bundleMatch = /^\/api\/packages\/([^/]+)\/([^/]+)\/bundle\.js$/.exec(url.pathname);
    if (bundleMatch && request.method === "GET") {
      let packageName: string;
      let version: string;
      try {
        packageName = decodeURIComponent(bundleMatch[1]);
        version = decodeURIComponent(bundleMatch[2]);
      } catch {
        return noStoreJson({ error: "Invalid package URL encoding" }, 400);
      }
      if (!isPackageName(packageName) || !isSemver(version)) {
        return noStoreJson({ error: "Invalid package identifier" }, 400);
      }
      const row = this.ctx.storage.sql
        .exec<PackageRow>(
          "SELECT * FROM packages WHERE package_name = ? AND version = ?",
          packageName,
          version,
        )
        .toArray()[0];
      if (!row) {
        return noStoreJson({ error: "Package not found", code: "NOT_FOUND" }, 404);
      }
      if (row.status !== "approved") {
        return noStoreJson(
          { error: "Rejected packages cannot be served or mounted", code: "PACKAGE_NOT_APPROVED" },
          403,
        );
      }
      return new Response(row.entry_source, {
        status: 200,
        headers: {
          "Content-Type": "text/javascript; charset=utf-8",
          "Cache-Control": "public, max-age=31536000, immutable",
          "X-Content-Type-Options": "nosniff",
          ETag: `"${row.integrity}"`,
        },
      });
    }

    return noStoreJson({ error: "Not found" }, 404);
  }
}
