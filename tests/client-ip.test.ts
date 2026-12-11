import { describe, expect, it } from "vitest";
import { limitKeyForIp } from "../src/client-ip";

describe("limitKeyForIp (prism#280)", () => {
  it("keeps the full address for IPv4", () => {
    expect(limitKeyForIp("203.0.113.7")).toBe("203.0.113.7");
  });

  it("keys an IPv6 client on its /64", () => {
    expect(limitKeyForIp("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe("2001:db8:1:2/64");
  });

  it("gives two hosts in one /64 the same key and a neighbouring /64 a different one", () => {
    const a = limitKeyForIp("2001:db8:1:2::1");
    const b = limitKeyForIp("2001:db8:1:2:ffff:ffff:ffff:ffff");
    const c = limitKeyForIp("2001:db8:1:3::1");
    expect(a).toBe(b);
    expect(c).not.toBe(a);
  });

  it("expands :: before cutting, and ignores case and leading zeros", () => {
    expect(limitKeyForIp("2001:DB8::1")).toBe("2001:db8:0:0/64");
    expect(limitKeyForIp("2001:0db8:0001:0002:0000:0000:0000:0001")).toBe("2001:db8:1:2/64");
    expect(limitKeyForIp("::1")).toBe("0:0:0:0/64");
  });

  it("treats an IPv4-mapped address as the IPv4 host", () => {
    expect(limitKeyForIp("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(limitKeyForIp("::ffff:cb00:7107")).toBe("203.0.113.7");
  });

  it("returns unparseable input unchanged so the shared unknown bucket still works", () => {
    expect(limitKeyForIp("unknown")).toBe("unknown");
    expect(limitKeyForIp("1:2:3")).toBe("1:2:3");
    expect(limitKeyForIp("2001:db8::1::2")).toBe("2001:db8::1::2");
  });
});
