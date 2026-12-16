import { beforeEach, describe, expect, it } from "vitest";
import { displayBody, wireBody } from "./live-api";
import { membersOf, names } from "./live-store";
import { isMentionAllPart, parseMentions, splitMentions } from "./logic";

/**
 * Mentions show the person's full name ("@Mariam Khan") and "@all" mentions everyone in the conversation.
 * The server keeps "@ACV-0006" tokens; the screens turn them into full names and back.
 */
const CONV = "conv-1";

beforeEach(() => {
  names.clear();
  membersOf.clear();
  names.set("ACV-0006", "Mariam Khan");
  names.set("ACV-0007", "Ali Raza");
  names.set("ACV-0008", "Ali Hassan");
  membersOf.set(CONV, ["ACV-0006", "ACV-0007", "ACV-0008"]);
});

describe("live mentions: full names on screen, Emp-IDs on the wire", () => {
  it("shows the full name of a mentioned person, and leaves @all and unknown ids as they are", () => {
    expect(displayBody("@ACV-0006 please check")).toBe("@Mariam Khan please check");
    expect(displayBody("@all please check")).toBe("@all please check");
    expect(displayBody("@ACV-0099 hi")).toBe("@ACV-0099 hi");
  });

  it("sends a full name as the Emp-ID, even when two members share a first name", () => {
    expect(wireBody("@Mariam Khan please check", CONV)).toBe("@ACV-0006 please check");
    expect(wireBody("@Ali Raza and @ali hassan, thanks", CONV)).toBe("@ACV-0007 and @ACV-0008, thanks");
    // A first name alone still works when only one member has it; a shared first name stays text.
    expect(wireBody("@Mariam hi", CONV)).toBe("@ACV-0006 hi");
    expect(wireBody("@Ali hi", CONV)).toBe("@Ali hi");
  });

  it("sends @all as it is (the server mentions every member)", () => {
    expect(wireBody("@all standup in 5", CONV)).toBe("@all standup in 5");
  });

  it("a full name survives the round trip (shown, edited, sent again)", () => {
    const shown = displayBody("@ACV-0008 and @ACV-0006");
    expect(shown).toBe("@Ali Hassan and @Mariam Khan");
    expect(wireBody(shown, CONV)).toBe("@ACV-0008 and @ACV-0006");
  });
});

describe("rendering and the demo", () => {
  it("keeps a full-name mention in one part, longest name first", () => {
    expect(splitMentions("Hi @Mariam Khan and @all!", ["Mariam Khan", "Ali Raza"])).toEqual(["Hi ", "@Mariam Khan", " and ", "@all", "!"]);
    expect(splitMentions("@Mariam hi", [])).toEqual(["@Mariam", " hi"]);
  });

  it("highlights @all only where the server counts it (not in an e-mail address or @all-hands)", () => {
    const at = (body: string) => {
      const parts = splitMentions(body, ["Mariam Khan"]);
      return parts.some((_, i) => isMentionAllPart(parts, i));
    };
    expect(at("@all standup")).toBe(true);
    expect(at("Hi @All, read this")).toBe(true);
    expect(at("mail ops@all.example")).toBe(false);
    expect(at("the @all-hands call")).toBe(false);
  });

  it("the demo finds people by full or first name, and @all is everyone but the author", () => {
    const people = [
      { empId: "ACV-0006", name: "Mariam Khan" },
      { empId: "ACV-0007", name: "Ali Raza" },
      { empId: "ACV-0008", name: "Sara Ahmed" },
    ];
    expect(parseMentions("@Mariam Khan and @Sara", people)).toEqual(["ACV-0006", "ACV-0008"]);
    expect(parseMentions("@all heads up", people, "ACV-0007")).toEqual(["ACV-0006", "ACV-0008"]);
    expect(parseMentions("mail ops@all.example", people, "ACV-0007")).toEqual([]);
  });
});
