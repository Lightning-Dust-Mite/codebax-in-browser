import { describe, expect, it } from "vitest";
import { decodeBase64, encodeBase64, encodedLength } from "./base64";

const ref = (b: Uint8Array): string => Buffer.from(b).toString("base64");
const seq = (n: number): Uint8Array => Uint8Array.from({ length: n }, (_, i) => (i * 37 + 11) & 255);

describe("base64", () => {
  it("matches the reference encoder and round-trips every length around the 3-byte boundary", () => {
    for (let n = 0; n <= 40; n++) {
      const b = seq(n);
      const text = encodeBase64(b);
      expect(text).toBe(ref(b));
      expect(text.length).toBe(encodedLength(n));
      expect(decodeBase64(text, n)).toEqual(b);
    }
  });
  it("round-trips all 256 byte values and a 1 MiB buffer", () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    expect(decodeBase64(encodeBase64(all), 256)).toEqual(all);
    const big = seq(1024 * 1024);
    expect(decodeBase64(encodeBase64(big), big.length)).toEqual(big);
  });

  const rejected: [string, unknown, number][] = [
    ["longer than the canonical length for the size (checked before allocating)", "AAAA".repeat(1000), 3],
    ["shorter than the canonical length", "AAA", 3],
    ["not a string", 42, 1],
    ["whitespace inside", "QQ==\n", 1],
    ["a space instead of a character", "QQ =", 1],
    ["the URL-safe alphabet", "-_-_", 3],
    ["a non-ASCII character", "QQé=", 2],
    ["padding where a data character belongs", "=QQQ", 3],
    ["missing padding", "QQ", 1],
    ["too much padding for the size", "QQ==", 2],
    ["padding in the middle", "QQ==QQ==", 4],
    ["non-zero trailing bits (one byte)", "QR==", 1],
    ["non-zero trailing bits (two bytes)", "QUF=", 2],
    ["a negative size", "", -1],
    ["a fractional size", "QQ==", 1.5],
    ["a NaN size", "", Number.NaN],
  ];
  it.each(rejected)("refuses text %s", (_name, text, size) => {
    expect(decodeBase64(text, size)).toBeNull();
  });
  it("accepts the one canonical text of a value and refuses its non-canonical twin", () => {
    expect(decodeBase64("QQ==", 1)).toEqual(Uint8Array.of(0x41));
    expect(decodeBase64("QR==", 1)).toBeNull();
    expect(decodeBase64("QUI=", 2)).toEqual(Uint8Array.of(0x41, 0x42));
    expect(decodeBase64("QUJ=", 2)).toBeNull();
    expect(decodeBase64("", 0)).toEqual(new Uint8Array(0));
  });
});
