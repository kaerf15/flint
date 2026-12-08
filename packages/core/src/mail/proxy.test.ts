import { afterEach, describe, expect, it } from "vitest";
import {
  matchesProxyException,
  parseProxyResolution,
  parseScutilProxy,
  resolveSystemProxyAsync,
  setSystemProxyResolver,
} from "./proxy";

describe("parseScutilProxy", () => {
  it("parses macOS HTTP, HTTPS, SOCKS proxy and ExceptionsList", () => {
    const sample = `<dictionary> {
  ExceptionsList : <array> {
    0 : localhost
    1 : 127.0.0.0/8
    2 : *.icloud.com
    3 : 10.0.0.0/8
  }
  HTTPEnable : 1
  HTTPPort : 11888
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 11888
  HTTPSProxy : 127.0.0.1
  SOCKSEnable : 0
}`;
    expect(parseScutilProxy(sample)).toEqual({
      socks: undefined,
      https: "http://127.0.0.1:11888",
      http: "http://127.0.0.1:11888",
      exceptions: ["localhost", "127.0.0.0/8", "*.icloud.com", "10.0.0.0/8"],
    });
  });

  it("parses SOCKS proxy when enabled", () => {
    const sample = `<dictionary> {
  SOCKSEnable : 1
  SOCKSProxy : 127.0.0.1
  SOCKSPort : 7890
}`;
    expect(parseScutilProxy(sample).socks).toBe("socks5://127.0.0.1:7890");
  });
});

describe("matchesProxyException", () => {
  it("matches exact, wildcard, and IPv4 CIDR bypass patterns", () => {
    const rules = ["localhost", "127.0.0.0/8", "*.icloud.com", "10.0.0.0/8"];
    expect(matchesProxyException("localhost", rules)).toBe(true);
    expect(matchesProxyException("127.0.0.1", rules)).toBe(true);
    expect(matchesProxyException("imap.mail.icloud.com", rules)).toBe(true);
    expect(matchesProxyException("10.12.3.4", rules)).toBe(true);
    expect(matchesProxyException("imap.gmail.com", rules)).toBe(false);
    expect(matchesProxyException("imap.qq.com", rules)).toBe(false);
  });
});

describe("parseProxyResolution", () => {
  it("parses DIRECT, PROXY, HTTPS, SOCKS5, and fallback chains uniformly", () => {
    expect(parseProxyResolution("DIRECT")).toBeUndefined();
    expect(parseProxyResolution("DIRECT; PROXY 127.0.0.1:7890")).toBeUndefined();
    expect(parseProxyResolution("PROXY 127.0.0.1:11888; DIRECT")).toBe("http://127.0.0.1:11888");
    expect(parseProxyResolution("HTTPS proxy.corp.internal:443")).toBe("https://proxy.corp.internal:443");
    expect(parseProxyResolution("SOCKS5 127.0.0.1:1080")).toBe("socks5://127.0.0.1:1080");
    expect(parseProxyResolution("SOCKS4 127.0.0.1:1080")).toBe("socks4://127.0.0.1:1080");
    expect(parseProxyResolution("SOCKS 127.0.0.1:1080")).toBe("socks5://127.0.0.1:1080");
  });
});

describe("resolveSystemProxyAsync", () => {
  afterEach(() => {
    setSystemProxyResolver(null);
  });

  it("follows live OS/VPN proxy transitions (proxy -> direct -> socks5 -> PAC) without caching stale state", async () => {
    let current = "PROXY 127.0.0.1:11888";
    const seenUrls: string[] = [];
    setSystemProxyResolver(async (url) => {
      seenUrls.push(url);
      return current;
    });

    expect(await resolveSystemProxyAsync("imap.gmail.com", 993, {})).toBe("http://127.0.0.1:11888");
    current = "DIRECT";
    expect(await resolveSystemProxyAsync("imap.gmail.com", 993, {})).toBeUndefined();
    current = "SOCKS5 127.0.0.1:7890; DIRECT";
    expect(await resolveSystemProxyAsync("imap.gmail.com", 993, {})).toBe("socks5://127.0.0.1:7890");
    // Loopback always stays direct regardless of resolver state.
    expect(await resolveSystemProxyAsync("127.0.0.1", 1143, {})).toBeUndefined();
    expect(seenUrls).toEqual([
      "https://imap.gmail.com:993",
      "https://imap.gmail.com:993",
      "https://imap.gmail.com:993",
    ]);
  });
});
