"use client";

import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";
import type { Mark } from "@/lib/live/view";
import { cx } from "../ui/cx";
import type { Act, Pointer, Shown } from "./screen-state";

// The live picture of the cloud computer. Two layers take turns: the next
// picture is decoded under the current one and fades in on top of it, so the
// screen is never empty in between. The pointer of Osirus glides to the place
// of a step while the computer carries it out, and the picture that follows
// waits until it has arrived. Only opacity and transform are animated.

const pictureUrl = (image: string) => `data:image/jpeg;base64,${image}`;
const pause = (ms: number) =>
  ms > 0 ? new Promise((done) => setTimeout(done, ms)) : null;

const REDUCED = "(prefers-reduced-motion: reduce)";
/** The person wants no movement: states change without a way in between. */
const useStill = () =>
  useSyncExternalStore(
    (changed) => {
      const query = window.matchMedia(REDUCED);
      query.addEventListener("change", changed);
      return () => query.removeEventListener("change", changed);
    },
    () => window.matchMedia(REDUCED).matches,
    () => false,
  );

const SPRING = "cubic-bezier(0.16, 1, 0.3, 1)";
const PRESS: Keyframe[] = [
  { transform: "none" },
  { transform: "scale(0.82)", offset: 0.35 },
  { transform: "none" },
];
const RING: Keyframe[] = [
  { transform: "translate(-50%, -50%) scale(0.25)", opacity: 0.7 },
  { transform: "translate(-50%, -50%) scale(1)", opacity: 0 },
];
const OUTLINE: Keyframe[] = [
  { opacity: 0 },
  { opacity: 1, offset: 0.25 },
  { opacity: 1, offset: 0.6 },
  { opacity: 0 },
];
const HELD: Keyframe[] = [{ opacity: 1 }, { opacity: 1 }];

const share = (part: number, whole: number) => `${(part / whole) * 100}%`;

export function Stage({
  size,
  frame,
  act,
  pointer,
  asks,
  alone,
  label,
  children,
}: {
  size: { width: number; height: number };
  frame: Shown | null;
  act: Act | null;
  pointer: Pointer | null;
  /** The element the person is being asked about. */
  asks: Mark | null;
  /** Osirus holds the controls: its pointer is there. */
  alone: boolean;
  label: string;
  children?: ReactNode;
}) {
  const still = useStill();
  const layers = useRef<(HTMLImageElement | null)[]>([null, null]);
  const press = useRef<HTMLSpanElement>(null);
  const ring = useRef<HTMLSpanElement>(null);
  const outline = useRef<HTMLSpanElement>(null);
  // The first picture is part of the page itself.
  const [first] = useState(frame);
  const front = useRef(0);
  const onScreen = useRef(first?.hash ?? null);
  const step = useRef<Act | null>(null);
  const arrival = useRef({ id: 0, at: 0 });

  useEffect(() => {
    if (!act || step.current === act) return;
    step.current = act;
    const glide = act.at && pointer && !still ? pointer.ms : 0;
    arrival.current = { id: act.id, at: performance.now() + glide };
    if (!act.at || (act.kind !== "click" && act.kind !== "type")) return;
    outline.current?.animate(still ? HELD : OUTLINE, {
      duration: still ? 900 : 760,
      delay: Math.max(0, glide - 140),
    });
    if (still) return;
    ring.current?.animate(RING, {
      duration: 520,
      delay: glide,
      easing: SPRING,
    });
    press.current?.animate(PRESS, {
      duration: 240,
      delay: glide,
      easing: "ease-out",
    });
  }, [act, pointer, still]);

  const { hash, image, after } = frame ?? {};
  useEffect(() => {
    const next = layers.current[1 - front.current];
    const last = layers.current[front.current];
    if (!hash || !image || !next || !last || hash === onScreen.current) return;
    let late = false;
    const glide =
      after !== undefined && after === arrival.current.id
        ? arrival.current.at - performance.now()
        : 0;
    next.src = pictureUrl(image);
    void Promise.all([next.decode().catch(() => undefined), pause(glide)]).then(
      () => {
        if (late) return;
        onScreen.current = hash;
        front.current = 1 - front.current;
        last.style.zIndex = "1";
        next.style.zIndex = "2";
        next.style.opacity = "1";
        if (still) return;
        const turned =
          step.current?.id === after && step.current?.kind === "scroll"
            ? Math.sign(step.current.delta ?? 0) * 14
            : 0;
        next.animate(
          [
            { opacity: 0, transform: `translateY(${turned}px)` },
            { opacity: 1, transform: "none" },
          ],
          // The person's own click is answered at once.
          { duration: after === undefined ? 90 : 180, easing: "ease-out" },
        );
      },
    );
    return () => {
      late = true;
    };
  }, [hash, image, after, still]);

  const place = asks ?? act?.at ?? null;
  return (
    <div
      className="lv-stage"
      style={{ aspectRatio: `${size.width} / ${size.height}` } as CSSProperties}
    >
      <div className="lv-frames" role="img" aria-label={label}>
        {[0, 1].map((at) => (
          // eslint-disable-next-line @next/next/no-img-element -- a picture of a few seconds, straight from the stream
          <img
            key={at}
            ref={(layer) => {
              layers.current[at] = layer;
            }}
            className="lv-frame"
            alt=""
            draggable={false}
            src={at === 0 && first ? pictureUrl(first.image) : undefined}
          />
        ))}
      </div>
      <div className={cx("lv-over", alone && "lv-over-on")} aria-hidden="true">
        {place ? (
          <>
            {place.box ? (
              <span
                ref={outline}
                className={cx("lv-outline", asks && "lv-outline-asks")}
                style={{
                  left: share(place.box.left, size.width),
                  top: share(place.box.top, size.height),
                  width: share(place.box.width, size.width),
                  height: share(place.box.height, size.height),
                }}
              />
            ) : null}
            <span
              ref={ring}
              className="lv-ring"
              style={{
                left: share(place.x, size.width),
                top: share(place.y, size.height),
              }}
            />
          </>
        ) : null}
        <span
          className={cx("lv-glide-x", pointer && "lv-glide-on")}
          style={
            {
              "--lv-x": pointer ? (pointer.x / size.width) * 100 : 50,
              "--lv-y": pointer ? (pointer.y / size.height) * 100 : 50,
              "--lv-glide": `${pointer?.ms ?? 0}ms`,
            } as CSSProperties
          }
        >
          <span className="lv-glide-y">
            <span ref={press} className="lv-pointer">
              <svg viewBox="0 0 24 24" width="26" height="26">
                <path d="M4.2 2.6 20 10.1c.9.4.8 1.7-.1 2l-6.3 1.8-3 5.9c-.4.9-1.7.7-2-.2L2.8 4c-.3-1 .5-1.8 1.4-1.4Z" />
              </svg>
              <span className="lv-pointer-name">Osirus</span>
            </span>
          </span>
        </span>
      </div>
      {children}
    </div>
  );
}
