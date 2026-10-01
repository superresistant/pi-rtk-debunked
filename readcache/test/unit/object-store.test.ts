import { access, mkdtemp, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	getStoreStats,
	hashText,
	loadObject,
	objectPathForHash,
	persistObjectIfAbsent,
	pruneObjectsOlderThan,
} from "../../src/object-store.js";

describe("object-store", () => {
	it("stores objects in the user cache, not inside the project", async () => {
		const repoRoot = await mkdtemp(join(tmpdir(), "pi-readcache-store-"));
		const cacheHome = await mkdtemp(join(tmpdir(), "pi-readcache-cache-"));
		const previous = process.env.XDG_CACHE_HOME;
		process.env.XDG_CACHE_HOME = cacheHome;
		try {
			const text = "outside the project";
			const persisted = await persistObjectIfAbsent(repoRoot, hashText(text), text);
			expect(persisted.path.startsWith(join(cacheHome, "pi-readcache") + "/")).toBe(true);
			await expect(access(join(repoRoot, ".pi"))).rejects.toThrow();
			expect(objectPathForHash(join(repoRoot, "."), hashText(text))).toBe(persisted.path);
		} finally {
			if (previous === undefined) delete process.env.XDG_CACHE_HOME;
			else process.env.XDG_CACHE_HOME = previous;
		}
	});

	it("persists and loads content by hash", async () => {
		const repoRoot = await mkdtemp(join(tmpdir(), "pi-readcache-store-"));
		const text = "hello object store";
		const hash = hashText(text);

		const persisted = await persistObjectIfAbsent(repoRoot, hash, text);
		expect(persisted.written).toBe(true);
		expect(persisted.path).toBe(objectPathForHash(repoRoot, hash));

		const loaded = await loadObject(repoRoot, hash);
		expect(loaded).toBe(text);

		const persistedAgain = await persistObjectIfAbsent(repoRoot, hash, text);
		expect(persistedAgain.written).toBe(false);
	});

	it("rejects stored text that no longer matches its hash, including legacy stripped BOMs", async () => {
		const repoRoot = await mkdtemp(join(tmpdir(), "pi-readcache-store-mismatch-"));
		const text = "\uFEFForiginal text";
		const hash = hashText(text);
		await persistObjectIfAbsent(repoRoot, hash, text);
		await writeFile(objectPathForHash(repoRoot, hash), text.slice(1));
		expect(await loadObject(repoRoot, hash)).toBeUndefined();
	});

	it("handles parallel writes of identical hashes safely", async () => {
		const repoRoot = await mkdtemp(join(tmpdir(), "pi-readcache-store-"));
		const text = "same text across concurrent writers";
		const hash = hashText(text);

		const writes = await Promise.all(
			Array.from({ length: 20 }, () => persistObjectIfAbsent(repoRoot, hash, text)),
		);

		expect(writes.some((result) => result.written)).toBe(true);
		expect(writes.every((result) => result.path === objectPathForHash(repoRoot, hash))).toBe(true);
		expect(await loadObject(repoRoot, hash)).toBe(text);
	});

	it("reports object store stats", async () => {
		const repoRoot = await mkdtemp(join(tmpdir(), "pi-readcache-store-"));
		const one = "alpha";
		const two = "beta";

		await persistObjectIfAbsent(repoRoot, hashText(one), one);
		await persistObjectIfAbsent(repoRoot, hashText(two), two);

		const stats = await getStoreStats(repoRoot);
		expect(stats.objects).toBe(2);
		expect(stats.bytes).toBeGreaterThan(0);
	});

	it("prunes object files older than max age", async () => {
		const repoRoot = await mkdtemp(join(tmpdir(), "pi-readcache-store-"));
		const freshText = "fresh";
		const staleText = "stale";
		const freshHash = hashText(freshText);
		const staleHash = hashText(staleText);

		await persistObjectIfAbsent(repoRoot, freshHash, freshText);
		await persistObjectIfAbsent(repoRoot, staleHash, staleText);

		const stalePath = objectPathForHash(repoRoot, staleHash);
		const nowMs = Date.now();
		const staleMs = nowMs - 25 * 60 * 60 * 1000;
		await utimes(stalePath, staleMs / 1000, staleMs / 1000);

		const result = await pruneObjectsOlderThan(repoRoot, 24 * 60 * 60 * 1000, nowMs);
		expect(result.scanned).toBe(2);
		expect(result.deleted).toBe(1);
		expect(await loadObject(repoRoot, staleHash)).toBeUndefined();
		expect(await loadObject(repoRoot, freshHash)).toBe(freshText);
		await expect(stat(stalePath)).rejects.toMatchObject({ code: "ENOENT" });
	});
});
