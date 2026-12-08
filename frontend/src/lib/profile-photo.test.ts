import { describe, expect, it } from "vitest";
import { photoSrc } from "@/components/ui/avatar-photo";
import { toLiveDirectory } from "@/lib/directory";
import type { LiveOrgNode } from "@/lib/live-org";

/** Profile photos for everyone: the staff list carries each photo's version, and the avatar asks for exactly that photo. */
describe("profile photos", () => {
  const node = (empId: string) => ({ empId, name: empId, departmentId: "dep-eng", officeId: "off-1" }) as unknown as LiveOrgNode;

  it("takes each person's photo version from the staff list (none without a photo)", () => {
    const d = toLiveDirectory(
      [node("ACV-0005"), node("ACV-0006")],
      [
        { empId: "ACV-0005", officialEmail: "a@x.com", photoVersion: "abc123def456" },
        { empId: "ACV-0006", officialEmail: "b@x.com", photoVersion: null },
      ],
      { departments: [], offices: [] },
    );
    expect(d.employees.find((e) => e.empId === "ACV-0005")?.photoVersion).toBe("abc123def456");
    expect(d.employees.find((e) => e.empId === "ACV-0006")?.photoVersion).toBeUndefined();
  });

  it("asks for the photo with its version, so a new photo gets a new address", () => {
    const a = new URL(photoSrc("ACV-0005", "abc123def456"));
    expect(a.pathname.endsWith("/employees/ACV-0005/photo")).toBe(true);
    expect(a.searchParams.get("v")).toBe("abc123def456");
    expect(photoSrc("ACV-0005", "000000000001")).not.toBe(photoSrc("ACV-0005", "abc123def456"));
  });
});
