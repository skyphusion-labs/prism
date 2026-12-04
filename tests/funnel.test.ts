// prism#259: bucket boundaries for the signup-to-first-output time.
import { describe, expect, it } from "vitest";
import { ttfoBucket } from "../src/funnel";

describe("ttfoBucket", () => {
  it("puts each boundary in the upper bucket", () => {
    expect(ttfoBucket(0)).toBe("ttfo_lt_1m");
    expect(ttfoBucket(59)).toBe("ttfo_lt_1m");
    expect(ttfoBucket(60)).toBe("ttfo_1_5m");
    expect(ttfoBucket(299)).toBe("ttfo_1_5m");
    expect(ttfoBucket(300)).toBe("ttfo_5_30m");
    expect(ttfoBucket(1799)).toBe("ttfo_5_30m");
    expect(ttfoBucket(1800)).toBe("ttfo_30m_24h");
    expect(ttfoBucket(86399)).toBe("ttfo_30m_24h");
    expect(ttfoBucket(86400)).toBe("ttfo_ge_24h");
    expect(ttfoBucket(10 * 86400)).toBe("ttfo_ge_24h");
  });

  it("negative, NaN and Infinity never throw and never pick a bucket by accident", () => {
    expect(ttfoBucket(-5)).toBe("ttfo_lt_1m");
    expect(ttfoBucket(NaN)).toBe("ttfo_lt_1m");
    expect(ttfoBucket(Infinity)).toBe("ttfo_lt_1m");
  });
});
