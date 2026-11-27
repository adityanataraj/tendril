/**
 * Tiny Tendril tracking client for browsers and Node 18+.
 *
 *   const tendril = new Tendril({ apiKey: "tdl_...", host: "https://tendril.example.com" });
 *   tendril.group("acct_1", { name: "Acme", plan: "Growth" });
 *   tendril.identify("user_1", { email: "ana@acme.com" }, "acct_1");
 *   tendril.track("user_1", "report_created", { size: 3 });
 *
 * Messages are queued and sent in batches to /v1/batch. Call `flush()` before a
 * serverless function or script exits.
 *
 * Note: API keys can write data. In browsers, use a key dedicated to tracking,
 * or proxy calls through your own backend.
 */

export interface TendrilOptions {
  apiKey: string;
  host: string;
  /** Send when this many messages are queued. Default 20. */
  flushAt?: number;
  /** Send at least this often (ms). Default 5000. */
  flushInterval?: number;
  /** Custom fetch (tests, older runtimes). */
  fetch?: typeof fetch;
  onError?: (err: unknown) => void;
}

type Traits = Record<string, unknown>;
type Message =
  | { type: "identify"; userId: string; traits: Traits; context?: { groupId: string }; timestamp: string; messageId: string }
  | { type: "group"; groupId: string; userId?: string; traits: Traits; timestamp: string; messageId: string }
  | { type: "track"; userId: string; event: string; properties: Traits; context?: { groupId: string }; timestamp: string; messageId: string };

const uid = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

export class Tendril {
  private queue: Message[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly opts: Required<Omit<TendrilOptions, "fetch" | "onError">> & Pick<TendrilOptions, "fetch" | "onError">;

  constructor(opts: TendrilOptions) {
    if (!opts.apiKey) throw new Error("Tendril: apiKey is required");
    if (!opts.host) throw new Error("Tendril: host is required");
    this.opts = { flushAt: 20, flushInterval: 5000, ...opts, host: opts.host.replace(/\/$/, "") };
  }

  /** Create or update an account (company). */
  group(groupId: string, traits: Traits = {}, userId?: string) {
    this.enqueue({ type: "group", groupId: String(groupId), userId, traits, timestamp: new Date().toISOString(), messageId: uid() });
  }

  /** Create or update a user (contact). Pass groupId the first time so Tendril knows their account. */
  identify(userId: string, traits: Traits = {}, groupId?: string) {
    this.enqueue({
      type: "identify",
      userId: String(userId),
      traits,
      ...(groupId ? { context: { groupId: String(groupId) } } : {}),
      timestamp: new Date().toISOString(),
      messageId: uid(),
    });
  }

  /** Record a product event. */
  track(userId: string, event: string, properties: Traits = {}, groupId?: string) {
    this.enqueue({
      type: "track",
      userId: String(userId),
      event,
      properties,
      ...(groupId ? { context: { groupId: String(groupId) } } : {}),
      timestamp: new Date().toISOString(),
      messageId: uid(),
    });
  }

  /** Send everything queued now. */
  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    while (this.queue.length) {
      const batch = this.queue.splice(0, 500);
      try {
        const f = this.opts.fetch ?? fetch;
        const res = await f(`${this.opts.host}/v1/batch`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${this.opts.apiKey}` },
          body: JSON.stringify({ batch }),
          keepalive: true,
        });
        if (!res.ok) throw new Error(`Tendril: /v1/batch responded ${res.status}`);
      } catch (err) {
        this.opts.onError?.(err);
      }
    }
  }

  private enqueue(m: Message) {
    this.queue.push(m);
    if (this.queue.length >= this.opts.flushAt) void this.flush();
    else if (!this.timer) this.timer = setTimeout(() => void this.flush(), this.opts.flushInterval);
  }
}

export default Tendril;
