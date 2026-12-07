import * as React from "react";
import { mountArt } from "@spexr/ui-kit/art";

/**
 * The kit's static pixel landscape, at the bottom of a panel's visible area.
 * Mount it as the first child of the widget's scrolling node, with the content
 * after it.
 */
export function Backdrop({ scene }: { readonly scene: "default" | "dawn" }): React.ReactElement {
  const ref = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!ref.current) return undefined;
    const handle = mountArt(ref.current);
    return () => handle.stop();
  }, [scene]);

  return (
    <div className="spexr-landscape">
      <div className="spexr-landscape__frame">
        <div
          ref={ref}
          className={scene === "dawn" ? "sl-art-horizon sl-art-horizon--dawn" : "sl-art-horizon"}
          aria-hidden="true"
        />
      </div>
    </div>
  );
}
