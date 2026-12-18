/**
 * Makes sure the user could really see what they clicked. The menu lives in the
 * page, so the page can fade it, cover it or move it under the pointer. A click
 * counts only if the browser's own visibility tracking (IntersectionObserver
 * with trackVisibility) says the panel was fully visible, without effects and
 * in one place, for a moment before the click and still is right after it.
 *
 * While the panel is shown, its place is measured again and again: in every
 * frame, after the frame was painted, and by the observer itself, whose
 * measurements are taken from the painted page. Any change, or any difference
 * between the two, starts the wait over. So does a window without focus, since
 * another window may be in front of it.
 *
 * Any doubt means "no". Browsers without that tracking always get "no"; the
 * toolbar popup, which a page can't touch, is the way to fill there.
 */
const STEADY_MS = 500;
const CHECK_TIMEOUT_MS = 1_000;
/** A page zoomed by its own CSS is fine; a menu too small or too big to read is not. */
const ZOOM = { min: 0.75, max: 3 };
/** Below the panel's minimum width (260px) something is shrinking it. */
const MIN_WIDTH = 200;

interface VisibleEntry extends IntersectionObserverEntry {
  isVisible?: boolean;
}

type Box = [number, number, number, number];
const boxOf = (r: DOMRectReadOnly): Box => [r.x, r.y, r.width, r.height];
/** The two ways of measuring may round differently on scaled screens. */
const same = (a: Box | null, b: Box | null) =>
  !!a && !!b && a.every((v, i) => Math.abs(v - b[i]) < 1.5);

export class OverlayGuard {
  /** Topmost, click-through element covering the panel: what gets observed. */
  private readonly sensor = document.createElement("div");
  private observer: IntersectionObserver | null = null;
  private visibleSince = 0;
  private movedAt = 0;
  /** Where the sensor was first seen at its current place, and last painted. */
  private place: Box | null = null;
  private painted: Box | null = null;
  private frame = 0;
  private onNext: ((time: number) => void) | null = null;

  constructor(private readonly panel: HTMLElement) {
    this.sensor.style.cssText = "position:absolute;inset:0;pointer-events:none;";
  }

  static supported(): boolean {
    return (
      typeof IntersectionObserverEntry !== "undefined" &&
      "isVisible" in IntersectionObserverEntry.prototype
    );
  }

  get active(): boolean {
    return this.observer !== null;
  }

  /** Call whenever the panel is shown, moved, or its content changes. */
  watch(): void {
    this.stop();
    if (!OverlayGuard.supported()) return;
    this.panel.append(this.sensor);
    this.place = this.painted = null;
    this.movedAt = performance.now();
    const options = { threshold: [0, 1], trackVisibility: true, delay: 100 };
    const observer = new IntersectionObserver((entries) => {
      if (this.observer !== observer) return;
      const last = entries.at(-1) as VisibleEntry | undefined;
      if (!last) return;
      this.note(last);
      this.onNext?.(last.time);
      // Observing anew makes the browser measure again, changed or not.
      observer.unobserve(this.sensor);
      observer.observe(this.sensor);
    }, options);
    this.observer = observer;
    observer.observe(this.sensor);
    const everyFrame = () => {
      this.measure();
      setTimeout(() => this.observer === observer && this.measure()); // after painting
      this.frame = requestAnimationFrame(everyFrame);
    };
    this.frame = requestAnimationFrame(everyFrame);
  }

  stop(): void {
    cancelAnimationFrame(this.frame);
    this.observer?.disconnect();
    this.observer = null;
    this.visibleSince = 0;
    this.sensor.remove();
  }

  private note(e: VisibleEntry): void {
    this.painted = boxOf(e.boundingClientRect);
    this.measure();
    if (!e.isVisible || e.intersectionRatio < 0.99) this.visibleSince = 0;
    else this.visibleSince ||= performance.now();
  }

  private measure(): void {
    const r = this.panel.getBoundingClientRect();
    const zoom = (this.panel as { currentCSSZoom?: number }).currentCSSZoom ?? 1;
    const readable = zoom >= ZOOM.min && zoom <= ZOOM.max && r.width >= MIN_WIDTH;
    const now = boxOf(this.sensor.getBoundingClientRect());
    const still = same(now, this.place) && (!this.painted || same(this.painted, this.place));
    if (!still) this.place = now;
    if (!still || !readable || !document.hasFocus()) this.movedAt = performance.now();
  }

  private steady(since: number): boolean {
    return this.visibleSince > 0 && since - Math.max(this.visibleSince, this.movedAt) >= STEADY_MS;
  }

  /** Ask inside the click handler, before doing anything with the choice. */
  async confirmSeen(): Promise<boolean> {
    const { observer } = this;
    if (!observer) return false;
    const clicked = performance.now();
    this.measure();
    if (!this.steady(clicked)) return false;

    // Wait for a measurement the browser took after the click.
    const measured = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), CHECK_TIMEOUT_MS);
      this.onNext = (time) => {
        if (time < clicked) return;
        clearTimeout(timer);
        resolve(true);
      };
    });
    this.onNext = null;
    this.measure();
    return measured && this.observer === observer && this.steady(clicked);
  }
}
