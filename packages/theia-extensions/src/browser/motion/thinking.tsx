import * as React from "react";
import { mountThinking } from "@spexr/ui-kit/motion";

/**
 * The kit's thinking matrix. Render it only while busy: it is stopped when it
 * unmounts. It is decorative, so the busy control itself carries `aria-busy`.
 */
export const Thinking: React.FC = () => {
  const ref = React.useRef<HTMLSpanElement>(null);
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const stop = mountThinking(el);
    return stop;
  }, []);
  return <span ref={ref} className="spexr-thinking" aria-hidden="true" />;
};
