import { afterEach, describe, expect, it, vi } from "vitest";
import { http } from "./http";

/** A fetch that answers after the given time with the next item of `answers`, and counts how often it was asked. */
function fakeFetch(answers: unknown[], delayMs = 20) {
  let calls = 0;
  const fetchMock = vi.fn(async () => {
    const answer = answers[Math.min(calls++, answers.length - 1)];
    await new Promise((r) => setTimeout(r, delayMs));
    if (answer instanceof Error) throw answer;
    return new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe("reads that are in flight at the same time are sent once", () => {
  it("sends one request for the same address, and gives every caller its own copy", async () => {
    const fetchMock = fakeFetch([{ runs: [{ id: 1 }] }]);
    const [a, b, c] = await Promise.all([http.get<{ runs: { id: number }[] }>("/payroll/months"), http.get<{ runs: { id: number }[] }>("/payroll/months"), http.get<{ runs: { id: number }[] }>("/payroll/months")]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(a).toEqual({ runs: [{ id: 1 }] });
    expect(b).toEqual(a);
    expect(c).toEqual(a);
    // One caller changing its data must not change what the others see.
    a.runs.push({ id: 2 });
    expect(b.runs).toHaveLength(1);
    expect(c.runs).toHaveLength(1);
    expect(a).not.toBe(b);
  });

  it("keeps nothing afterwards: the next read goes to the server again", async () => {
    const fetchMock = fakeFetch([{ n: 1 }, { n: 2 }]);
    expect(await http.get("/holidays", { year: 2026 })).toEqual({ n: 1 });
    expect(await http.get("/holidays", { year: 2026 })).toEqual({ n: 2 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not mix up different addresses or different headers", async () => {
    const fetchMock = fakeFetch([{ ok: true }]);
    await Promise.all([http.get("/holidays", { year: 2026 }), http.get("/holidays", { year: 2027 }), http.get("/holidays", { year: 2026 }, { "X-Aceva-Passive": "1" }), http.getPassive("/holidays", { year: 2026 })]);
    // 2026, 2027, 2026 with a header; getPassive (2026, the same header) shares the third one.
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("tells every waiting caller when the request failed, and tries again next time", async () => {
    const fetchMock = fakeFetch([new Error("down"), { ok: true }]);
    const results = await Promise.allSettled([http.get("/tasks"), http.get("/tasks")]);
    expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await http.get("/tasks")).toEqual({ ok: true });
  });

  it("never shares a change: posts always go out", async () => {
    const fetchMock = fakeFetch([{ ok: true }]);
    await Promise.all([http.post("/leave/requests", { a: 1 }), http.post("/leave/requests", { a: 1 })]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
