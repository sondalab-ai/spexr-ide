import * as React from "react";
import { swapContent } from "@spexr/ui-kit/motion";

/**
 * Plays the kit's `swapContent` motion when `value` changes, writing the new
 * value with `write` from the motion's update callback.
 *
 * React must not own what `write` changes: `swapContent` calls the update
 * between its out and in phases, but React would commit later, so the in
 * phase would show the old value. The first render only writes the value,
 * with no motion. Quick changes in a row end on the last value: a change
 * that lands while a swap runs is picked up by that swap's update, or by one
 * more swap once it ends.
 */
export function useSwapContent<E extends HTMLElement>(
  value: string,
  write: (el: E, value: string) => void,
): React.RefObject<E | null> {
  const ref = React.useRef<E | null>(null);
  const mounted = React.useRef(false);
  const running = React.useRef(false);
  const shown = React.useRef<string | null>(null);
  const latest = React.useRef(value);
  const writer = React.useRef(write);
  latest.current = value;
  writer.current = write;

  React.useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!mounted.current) {
      // The first render shows the value at once, with no motion.
      mounted.current = true;
      writer.current(el, value);
      shown.current = value;
      return;
    }
    if (running.current || shown.current === value) return;

    const show = (): void => {
      writer.current(el, latest.current);
      shown.current = latest.current;
    };
    const run = (): void => {
      running.current = true;
      let swap: unknown;
      try {
        swap = swapContent(el, show);
      } catch {
        show();
      }
      void Promise.resolve(swap)
        .catch(() => show())
        .then(() => {
          running.current = false;
          if (shown.current !== latest.current && el.isConnected) run();
          else if (shown.current !== latest.current) show();
        });
    };
    run();
  }, [value]);

  return ref;
}

const writeText = (el: HTMLElement, value: string): void => {
  el.textContent = value;
};

/** A text value that swaps with the kit motion when it changes. */
export function SwapText(props: { value: string | number; className?: string; title?: string }): React.ReactElement {
  const ref = useSwapContent<HTMLSpanElement>(String(props.value), writeText);
  return <span ref={ref} className={props.className} title={props.title} />;
}

/**
 * An icon that swaps with the kit motion when its class changes, for example
 * a spinner that turns into a sparkle. `icon` is the full class list of the
 * inner `<i>`; the outer span is the element the motion plays on.
 */
export function SwapIcon(props: { icon: string; className?: string }): React.ReactElement {
  const ref = useSwapContent<HTMLSpanElement>(props.icon, writeIcon);
  return <span ref={ref} className={props.className} aria-hidden="true" />;
}

function writeIcon(el: HTMLElement, icon: string): void {
  let i = el.firstElementChild as HTMLElement | null;
  if (!i) {
    i = el.ownerDocument.createElement("i");
    el.appendChild(i);
  }
  i.className = icon;
}
