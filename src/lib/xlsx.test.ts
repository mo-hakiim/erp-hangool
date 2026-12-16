import { describe, expect, it } from "vitest";
import { buildXlsx } from "./xlsx";

describe("buildXlsx", () => {
  it("makes a zip with one sheet per entry and unique, valid sheet names", () => {
    const bytes = buildXlsx([
      { name: "Receivable", head: ["Client", "Total"], rows: [["Axmed & Co", 100], ["", null]] },
      { name: "Receivable", head: ["A"], rows: [] },
      { name: "Bad/name?", head: ["A"], rows: [["x"]] },
    ]);
    expect(String.fromCharCode(bytes[0]!, bytes[1]!)).toBe("PK");
    const text = new TextDecoder().decode(bytes);
    expect(text).toContain("xl/worksheets/sheet3.xml");
    expect(text).toContain('name="Receivable 2"');
    expect(text).toContain('name="Bad name"');
    expect(text).toContain("Axmed &amp; Co");
  });
});
