"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

/** So close to the end counts as being there. */
const NEAR_END = 40;

/** The first message that can be seen; the rows stand in order. */
function firstVisible(list: HTMLElement, top: number) {
  const rows = list.children;
  let low = 0;
  let high = rows.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (rows[middle]!.getBoundingClientRect().bottom > top) high = middle;
    else low = middle + 1;
  }
  // Only messages have an id. Days and the line "Neu" come and go.
  while (low < rows.length && !rows[low]!.id) low += 1;
  return rows[low] ?? null;
}

/**
 * Keeps a reader's place while messages come and go around it. At the end,
 * new ones push up from below. Anywhere else, what is being read stays where
 * it is, whatever is added before or after it.
 *
 * The box is laid out from its end (column-reverse, team-channels.css): it
 * stands there from the first paint on, before any script has run.
 */
export function useKeptPlace(later: boolean) {
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const place = useRef<{ atEnd: boolean; row: Element | null; top: number }>({
    atEnd: !later,
    row: null,
    top: 0,
  });
  // As it was when the place was taken: at the end of a stretch that goes on,
  // the next page is not to be skipped.
  const goesOn = useRef(later);
  const [atEnd, setAtEnd] = useState(!later);

  const take = useCallback(() => {
    if (!box.current || !list.current) return;
    const { top } = box.current.getBoundingClientRect();
    const row = firstVisible(list.current, top);
    const near = Math.abs(box.current.scrollTop) <= NEAR_END;
    place.current = {
      atEnd: near && !goesOn.current,
      row,
      top: row ? row.getBoundingClientRect().top - top : 0,
    };
    setAtEnd(place.current.atEnd);
  }, []);

  const keep = useCallback(() => {
    if (!box.current) return;
    const { atEnd, row, top } = place.current;
    if (atEnd) box.current.scrollTop = 0;
    else if (row?.isConnected) {
      const moved =
        row.getBoundingClientRect().top -
        box.current.getBoundingClientRect().top -
        top;
      if (Math.abs(moved) >= 1) box.current.scrollTop += moved;
    }
    take();
  }, [take]);

  // After every change of what is shown, before anybody sees it.
  useLayoutEffect(() => {
    keep();
    goesOn.current = later;
    take();
  });

  useEffect(() => {
    // Fonts and wrapped lines change the height without a new message. The
    // box itself may shrink, for a keyboard: its lower edge stays in view.
    const content = new ResizeObserver(keep);
    const frame = new ResizeObserver(take);
    if (list.current) content.observe(list.current);
    if (box.current) frame.observe(box.current);
    return () => {
      content.disconnect();
      frame.disconnect();
    };
  }, [keep, take]);

  const toEnd = useCallback(() => {
    if (box.current) box.current.scrollTop = 0;
    take();
  }, [take]);

  /** Bring a row into view: a message to read, or the line "Neu". */
  const show = useCallback(
    (row: Element | null, at: "middle" | "upper") => {
      if (!box.current || !row) return;
      const frame = box.current.getBoundingClientRect();
      const { top, height } = row.getBoundingClientRect();
      const wanted =
        at === "upper"
          ? frame.height / 5
          : Math.max(0, (frame.height - height) / 2);
      box.current.scrollTop += top - frame.top - wanted;
      take();
    },
    [take],
  );

  return { box, list, atEnd, take, toEnd, show, place };
}
