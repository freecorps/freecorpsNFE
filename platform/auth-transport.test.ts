import { afterEach, expect, it, vi } from "vite-plus/test";
import { signApiRequest, verifyApiRequest } from "./auth-transport";

const now = 1_000_000_000_000;
const url = "https://backend.example.invalid/v1/companies";

afterEach(() => vi.restoreAllMocks());

it("imports the HMAC key once per secret and a rotated secret never reuses the old key", async () => {
  const importKey = vi.spyOn(crypto.subtle, "importKey");
  const first = "c".repeat(64);
  const second = "d".repeat(64);
  const signed = new Headers(
    await signApiRequest({ method: "GET", url }, "203.0.113.7", first, now),
  );
  expect(await verifyApiRequest({ method: "GET", url, headers: signed }, first, now)).toBe(
    "203.0.113.7",
  );
  await signApiRequest({ method: "GET", url }, "203.0.113.8", first, now);
  expect(importKey).toHaveBeenCalledTimes(1);

  // Rotation: the signature made with the old secret fails under the new one.
  expect(await verifyApiRequest({ method: "GET", url, headers: signed }, second, now)).toBeNull();
  expect(importKey).toHaveBeenCalledTimes(2);
  const rotated = new Headers(
    await signApiRequest({ method: "GET", url }, "203.0.113.7", second, now),
  );
  expect(await verifyApiRequest({ method: "GET", url, headers: rotated }, second, now)).toBe(
    "203.0.113.7",
  );
  expect(await verifyApiRequest({ method: "GET", url, headers: rotated }, first, now)).toBeNull();
  expect(importKey).toHaveBeenCalledTimes(3);
});

it("keeps refusing a malformed secret without caching it", async () => {
  const importKey = vi.spyOn(crypto.subtle, "importKey");
  await expect(signApiRequest({ method: "GET", url }, "203.0.113.7", "x", now)).rejects.toThrow(
    "Invalid proxy configuration",
  );
  expect(importKey).not.toHaveBeenCalled();
});
