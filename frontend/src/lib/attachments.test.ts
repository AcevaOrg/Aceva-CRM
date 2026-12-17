import { describe, expect, it } from "vitest";
import { ATTACHMENT_ACCEPT, attachmentProblem, RECEIPT_ACCEPT, RECEIPT_EXTENSIONS } from "./attachments";

const file = (name: string, size = 100) => ({ name, size });

describe("what can be attached", () => {
  it("takes ZIP and Excel files with the rest", () => {
    for (const name of ["a.zip", "a.XLSX", "a.xls", "a.csv", "a.pdf", "a.docx", "a.JPG"]) expect(attachmentProblem(file(name)), name).toBeNull();
    for (const name of ["a.zip", "a.xlsx", "a.xls", "a.csv"]) expect(attachmentProblem(file(name), RECEIPT_EXTENSIONS), name).toBeNull();
    expect(ATTACHMENT_ACCEPT).toContain(".zip");
    expect(RECEIPT_ACCEPT).not.toContain(".docx");
  });

  it("says why another file is refused", () => {
    expect(attachmentProblem(file("tool.exe"))).toBe("Only PDF, PNG, JPEG, Word (.docx), Excel (.xlsx, .xls, .csv) and ZIP files can be attached.");
    expect(attachmentProblem(file("letter.docx"), RECEIPT_EXTENSIONS)).toBe("Only PDF, PNG, JPEG, Excel (.xlsx, .xls, .csv) and ZIP files can be attached.");
    expect(attachmentProblem(file("big.zip", 10 * 1024 * 1024 + 1))).toBe("A file can be at most 10 MB.");
    expect(attachmentProblem(file("none.csv", 0))).toBe("That file is empty.");
  });
});
