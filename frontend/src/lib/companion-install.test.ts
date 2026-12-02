import { describe, expect, it } from "vitest";
import { companionBrowser, companionStoreUrl } from "./companion-install";

describe("the store page of the browser companion", () => {
  it("accepts only the browsers' extension stores over https", () => {
    const url = "https://chromewebstore.google.com/detail/aceva-companion/abcdefghijklmnopabcdefghijklmnop";
    expect(companionStoreUrl(url)).toBe(url);
    expect(companionStoreUrl(` ${url} `)).toBe(url);
    expect(companionStoreUrl("https://microsoftedge.microsoft.com/addons/detail/x/abc")).not.toBeNull();
    for (const bad of [
      undefined,
      "",
      "   ",
      "not a url",
      "http://chromewebstore.google.com/detail/x",
      "https://chromewebstore.google.com.evil.example/detail/x",
      "https://evil.example/chromewebstore.google.com",
      "https://user:pass@chromewebstore.google.com/detail/x",
      "javascript:alert(1)",
    ]) {
      expect(companionStoreUrl(bad), String(bad)).toBeNull();
    }
  });
});

describe("which browsers are asked to add it", () => {
  const desktop = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";

  it("asks Chrome and Edge on a computer", () => {
    expect(companionBrowser(desktop)).toBe("Chrome");
    expect(companionBrowser(`${desktop} Edg/142.0.0.0`)).toBe("Edge");
  });

  it("never asks phones, Firefox, Safari or Opera", () => {
    for (const other of [
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/142.0 Mobile/15E148 Safari/604.1",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
      `${desktop} OPR/120.0.0.0`,
    ]) {
      expect(companionBrowser(other), other).toBeNull();
    }
  });
});
