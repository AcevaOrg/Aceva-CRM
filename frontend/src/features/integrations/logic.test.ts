import { describe, expect, it } from "vitest";
import { isKnownTool, sortConnections, toolFamily, toolMeta } from "./logic";
import type { ToolId } from "./types";

describe("Module 16, Option B: Apollo accounts on the screens", () => {
  it("knows the fixed tools and added Apollo accounts with a valid name, nothing else", () => {
    for (const t of ["apollo", "apollo-sara", "apollo-sales-01", "millionverifier", "mailboxes", "hubspot", "salesforce"]) expect(isKnownTool(t), t).toBe(true);
    for (const t of ["apollo-", "apollo-X", "apollo--x", "apollo-x", "apollox", "HubSpot", "hubspot-x", "zoho", ""]) expect(isKnownTool(t), t).toBe(false);
  });

  it("names each Apollo account by its team, and every Apollo account is Apollo.io for the sales team", () => {
    expect(toolMeta("apollo").name).toBe("Apollo.io");
    expect(toolMeta("apollo-sara", "Team Sara").name).toBe("Apollo.io (Team Sara)");
    expect(toolMeta("apollo-sales-01").name).toBe("Apollo.io (sales-01)");
    expect(toolMeta("apollo-sara").keyLabel).toBe("Master API key");
    expect(toolMeta("apollo-sara").linksUsers).toBe(true);
    expect(toolFamily("apollo-sara").name).toBe("Apollo.io");
    expect(toolMeta("millionverifier", "ignored").name).toBe("MillionVerifier");
  });

  it("orders the cards: first Apollo account, added ones by name, then the other tools", () => {
    const tools: ToolId[] = ["salesforce", "mailboxes", "apollo-zed", "millionverifier", "apollo", "apollo-ann"];
    expect(sortConnections(tools.map((tool) => ({ tool }))).map((c) => c.tool)).toEqual(["apollo", "apollo-ann", "apollo-zed", "millionverifier", "mailboxes", "salesforce"]);
  });

  it("puts HubSpot after the mailboxes and before Salesforce, with its own name and key label", () => {
    const tools: ToolId[] = ["salesforce", "hubspot", "mailboxes", "apollo", "millionverifier"];
    expect(sortConnections(tools.map((tool) => ({ tool }))).map((c) => c.tool)).toEqual(["apollo", "millionverifier", "mailboxes", "hubspot", "salesforce"]);
    expect(toolMeta("hubspot").name).toBe("HubSpot");
    expect(toolMeta("hubspot").keyLabel).toBe("Service Key");
  });
});
