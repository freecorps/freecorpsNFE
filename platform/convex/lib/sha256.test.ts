import { describe, expect, it } from "vite-plus/test";
import { sha256Hex } from "./sha256";
import { sha256HexSync } from "./sha256Node";

const ABC_HASH = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

// "" and "abc" are the FIPS 180-2 vectors; "ção" pins the UTF-8 encoding of accented text.
const vectors: Array<[string, string]> = [
  ["", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"],
  ["abc", ABC_HASH],
  ["ção", "4ab2d81279c483cb89ff8224683c386fc9ad7837c9fe19a3f6c32af25384bdaf"],
];

describe("sha256Hex e sha256HexSync", () => {
  it.each(vectors)("texto %j e seus bytes dão o hash fixo nos dois helpers", async (text, hash) => {
    const bytes = new TextEncoder().encode(text);
    expect(await sha256Hex(text)).toBe(hash);
    expect(await sha256Hex(bytes)).toBe(hash);
    expect(sha256HexSync(text)).toBe(hash);
    expect(sha256HexSync(bytes)).toBe(hash);
  });

  it("um subarray com deslocamento hasheia só os próprios bytes", async () => {
    const backing = new TextEncoder().encode("xxabcyy");
    const view = backing.subarray(2, 5);
    expect(view.byteOffset).toBe(2);
    expect(await sha256Hex(view)).toBe(ABC_HASH);
    expect(sha256HexSync(view)).toBe(ABC_HASH);
  });
});
