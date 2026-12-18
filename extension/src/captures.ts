/**
 * Logins the user just submitted, kept until they answer "save this login?".
 * Memory only, one per tab, each wiped by its own timer.
 */
export const CAPTURE_TTL_MS = 3 * 60_000;

export interface Capture {
  /** Names this login when the user answers, so the answer can't hit another one. */
  id: string;
  url: string;
  topFrame: boolean;
  username: string;
  password: string;
  /** Nobody was seen to enter it, so it must not replace a saved password. */
  unsure: boolean;
}

export class Captures {
  /** User names from the first step of a login in two steps. */
  private readonly names = new Map<
    number,
    { url: string; username: string; timer: ReturnType<typeof setTimeout> }
  >();
  /** `onGone`: the tab has nothing to ask about any more. */
  constructor(private readonly onGone: (tabId: number) => void = () => {}) {}

  private readonly byTab = new Map<
    number,
    { capture: Capture; timer: ReturnType<typeof setTimeout> }
  >();

  rememberName(tabId: number, url: string, username: unknown): void {
    if (typeof username !== "string" || !username || username.length > 1024) return;
    this.forgetName(tabId);
    const timer = setTimeout(() => this.names.delete(tabId), CAPTURE_TTL_MS);
    this.names.set(tabId, { url, username, timer });
  }

  private forgetName(tabId: number): void {
    clearTimeout(this.names.get(tabId)?.timer);
    this.names.delete(tabId);
  }

  /** The name typed a moment ago on the same site, if this step has none. */
  private nameFor(tabId: number, url: string): string {
    const n = this.names.get(tabId);
    return n?.url === url ? n.username : "";
  }

  /** A frame can't push out a login typed in the page itself on another site. */
  remember(
    tabId: number,
    from: { url: string; topFrame: boolean; unsure?: boolean },
    username: unknown,
    password: unknown,
  ): void {
    const { url, topFrame } = from;
    if (typeof password !== "string" || !password || password.length > 1024) return;
    if (!/^https?:/.test(url)) return;
    const current = this.get(tabId);
    if (current?.topFrame && current.url !== url && !topFrame) return;
    this.forget(tabId);
    this.byTab.set(tabId, {
      capture: {
        id: crypto.randomUUID(),
        url,
        topFrame,
        username:
          typeof username === "string" && username
            ? username.slice(0, 1024)
            : this.nameFor(tabId, url),
        password,
        unsure: from.unsure === true,
      },
      timer: setTimeout(() => this.forget(tabId), CAPTURE_TTL_MS),
    });
  }

  get(tabId: number): Capture | null {
    return this.byTab.get(tabId)?.capture ?? null;
  }

  /** The login the user answered about, or null if another took its place. */
  find(tabId: number, id: unknown): Capture | null {
    const c = this.get(tabId);
    return c?.id === id ? c : null;
  }

  forget(tabId: number): void {
    clearTimeout(this.byTab.get(tabId)?.timer);
    if (this.byTab.delete(tabId)) this.onGone(tabId);
  }

  /** The tab was closed. */
  drop(tabId: number): void {
    this.forgetName(tabId);
    this.forget(tabId);
  }

  clear(): void {
    for (const id of [...this.names.keys()]) this.forgetName(id);
    for (const id of [...this.byTab.keys()]) this.forget(id);
  }

  get size(): number {
    return this.byTab.size;
  }
}
