import { describe, expect, it, vi } from "vitest";
import { Tendril } from "./index";

describe("Tendril SDK", () => {
  it("batches messages and sends them to /v1/batch with the key", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    const t = new Tendril({ apiKey: "tdl_x", host: "https://t.example.com/", flushAt: 100, fetch: fetchMock as unknown as typeof fetch });
    t.group("acct_1", { name: "Acme" });
    t.identify("u1", { email: "a@acme.com" }, "acct_1");
    t.track("u1", "clicked", { n: 1 });
    expect(fetchMock).not.toHaveBeenCalled();
    await t.flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://t.example.com/v1/batch");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer tdl_x");
    const body = JSON.parse(init.body as string);
    expect(body.batch.map((m: { type: string }) => m.type)).toEqual(["group", "identify", "track"]);
    expect(body.batch[1].context).toEqual({ groupId: "acct_1" });
    expect(new Set(body.batch.map((m: { messageId: string }) => m.messageId)).size).toBe(3);
  });

  it("flushes automatically at flushAt and reports errors", async () => {
    const onError = vi.fn();
    const fetchMock = vi.fn(async () => new Response("no", { status: 401 }));
    const t = new Tendril({ apiKey: "k", host: "h", flushAt: 2, fetch: fetchMock as unknown as typeof fetch, onError });
    t.track("u", "a");
    t.track("u", "b");
    await vi.waitFor(() => expect(onError).toHaveBeenCalled());
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("requires a key and host", () => {
    expect(() => new Tendril({ apiKey: "", host: "x" })).toThrow();
  });
});
