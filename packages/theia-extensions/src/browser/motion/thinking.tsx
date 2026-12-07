import * as React from "react";
import { mountThinking } from "@spexr/ui-kit/motion";

/** The kit's thinking matrix: it runs while mounted and stops on unmount. */
export function Thinking(): React.ReactElement {
  const ref = React.useRef<HTMLSpanElement>(null);
  React.useEffect(() => (ref.current ? mountThinking(ref.current) : undefined), []);
  return <span ref={ref} className="spexr-thinking" aria-hidden="true" />;
}

/**
 * A button's icon: `icon` (a full class list) when idle, the thinking matrix
 * while busy. The outer span stays put, so the swap never touches the direct
 * children of a button the kit has dressed with its own layers.
 */
export function BusyIcon(props: { busy: boolean; icon: string }): React.ReactElement {
  return <span aria-hidden="true">{props.busy ? <Thinking /> : <i className={props.icon} />}</span>;
}
