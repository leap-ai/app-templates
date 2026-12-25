import assert from "node:assert/strict";
import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import test from "node:test";
import { createMemoryLimitStore, hashObject } from "../src/lib/limits.ts";
import {
  createDownloadToken,
  createMemoryLimitStore as createRegistryMemoryStore,
  hashObject as registryHashObject,
} from "../registry/leap/lib/leap-spend-guards.ts";

// Compatible with Node >=22.6.0 (module.register shipped in Node 20.6) so registry extensionless imports resolve
const resolverSource = `
export async function resolve(specifier, context, nextResolve) {
  if (
    specifier.startsWith("./") &&
    !specifier.endsWith(".ts") &&
    context.parentURL &&
    context.parentURL.includes("/registry/leap/")
  ) {
    return nextResolve(specifier + ".ts", context);
  }
  return nextResolve(specifier, context);
}
`;
module.register(`data:text/javascript;base64,${Buffer.from(resolverSource).toString("base64")}`);

test("registry.json defines valid self-contained items with existing files and scoped registry deps", () => {
  const root = path.resolve(import.meta.dirname, "..");
  const raw = fs.readFileSync(path.join(root, "registry.json"), "utf8");
  const manifest = JSON.parse(raw) as {
    $schema: string;
    name: string;
    homepage: string;
    items: Array<{
      name: string;
      type: string;
      title: string;
      description: string;
      registryDependencies?: string[];
      files: Array<{ path: string; type: string; target?: string }>;
    }>;
  };

  assert.equal(manifest.$schema, "https://ui.shadcn.com/schema/registry.json");
  assert.equal(manifest.name, "leap");
  assert.ok(manifest.items.length >= 4);

  const names = new Set(manifest.items.map((item) => item.name));
  for (const item of manifest.items) {
    assert.ok(item.files.length > 0, `Item ${item.name} has files`);
    for (const file of item.files) {
      const fullPath = path.join(root, file.path);
      assert.ok(fs.existsSync(fullPath), `Missing registry file ${file.path}`);
    }
    for (const dep of item.registryDependencies ?? []) {
      if (dep.startsWith("leap-ai/app-templates/")) {
        const target = dep.slice("leap-ai/app-templates/".length);
        assert.ok(names.has(target), `Unknown internal registryDependency ${dep}`);
      }
    }
  }
});

test("hashObject recursively canonicalizes nested objects, __proto__, Date, and undefined cleanly", () => {
  const a = { model: "google/nano-banana-3", input: { b: 2, a: 1, nested: { z: 9, y: 8 } } };
  const b = { input: { nested: { y: 8, z: 9 }, a: 1, b: 2, ignored: undefined }, model: "google/nano-banana-3" };
  const c = { model: "google/nano-banana-3", input: { b: 2, a: 1, nested: { z: 9, y: 7 } } };

  for (const fn of [hashObject, registryHashObject]) {
    assert.equal(fn(a), fn(b));
    assert.notEqual(fn(a), fn(c));

    // Own __proto__ property must NOT be dropped or collide
    const protoPayload = JSON.parse('{"__proto__":{"admin":true},"a":1}');
    assert.notEqual(fn(protoPayload), fn({ a: 1 }));

    // undefined must not throw
    assert.equal(typeof fn(undefined), "string");
    assert.notEqual(fn(undefined), fn(null));

    // Date instances must serialize via toJSON and not collapse to {}
    const d1 = new Date("2026-01-01T00:00:00Z");
    const d2 = new Date("2027-01-01T00:00:00Z");
    assert.notEqual(fn(d1), fn(d2));
    assert.notEqual(fn(d1), fn({}));
  }
  assert.equal(registryHashObject(a), hashObject(a));
});

test("memory quote rate limiter prunes expired buckets and preserves active visitors under >5000 overflow", async () => {
  let clock = 60_000 * 100;
  const appStore = createMemoryLimitStore(() => clock);
  const regStore = createRegistryMemoryStore(() => clock);

  for (const store of [appStore, regStore]) {
    assert.equal((await store.checkQuoteRate!({ visitorHash: "v1", maxPerMinute: 2 })).allowed, true);
    assert.equal((await store.checkQuoteRate!({ visitorHash: "v1", maxPerMinute: 2 })).allowed, true);
    assert.equal((await store.checkQuoteRate!({ visitorHash: "v1", maxPerMinute: 2 })).allowed, false);

    // Flood 5,050 other visitors while v1 keeps making calls periodically -> LRU keeps v1 blocked
    for (let i = 0; i < 5050; i += 1) {
      if (i % 1000 === 0) {
        assert.equal((await store.checkQuoteRate!({ visitorHash: "v1", maxPerMinute: 2 })).allowed, false);
      }
      assert.equal((await store.checkQuoteRate!({ visitorHash: `flood_${i}`, maxPerMinute: 2 })).allowed, true);
    }
    assert.equal((await store.checkQuoteRate!({ visitorHash: "v1", maxPerMinute: 2 })).allowed, false);
  }

  clock += 60_000;
  for (const store of [appStore, regStore]) {
    assert.equal((await store.checkQuoteRate!({ visitorHash: "v1", maxPerMinute: 2 })).allowed, true);
  }
});

test("registry safe downloader enforces sandbox headers, header sanitization, signing secret, and allowlist", async () => {
  const mod = await import("../registry/leap/lib/leap-safe-download.ts");
  const headers = mod.buildSafeMediaResponseHeaders("image/jpeg\r\nX-Injected: 1", 'evil";\r\nX-Bad: 1.jpg', true) as Record<string, string>;
  assert.equal(headers["content-type"], "image/jpeg");
  assert.equal(headers["content-disposition"], 'inline; filename="evil____X-Bad__1.jpg"');
  assert.ok(!headers["content-disposition"]!.includes("\r") && !headers["content-disposition"]!.includes("\n"));
  assert.equal(headers["content-security-policy"], "default-src 'none'; sandbox");
  assert.equal(headers["x-content-type-options"], "nosniff");
  assert.equal(headers["x-frame-options"], "DENY");
  assert.equal(headers["referrer-policy"], "no-referrer");

  const env = { APP_TOKEN_SECRET: "test-registry-secret" };
  const token = createDownloadToken(
    { url: "https://api.tryleap.ai/v1/files/file_123", filename: "output" },
    env,
  );
  const res = await mod.fetchSafeLeapDownload({
    token,
    env,
    fetchImpl: async () =>
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { "content-type": "image/png" },
      }),
  });
  assert.equal(res.filename, "output.png");
  assert.deepEqual([...res.bytes], [1, 2, 3]);

  // Refuses token when no signing secret is configured (503)
  await assert.rejects(
    () => mod.fetchSafeLeapDownload({ token, env: {} }),
    (err: unknown) => err instanceof mod.LeapDownloadError && err.status === 503,
  );
});
