import * as React from "react";
import { mountArt } from "@spexr/ui-kit/art";
import { CURATED } from "./photo-set.js";
import type { PhotoSource } from "./photo-feed.js";
import {
  DEFAULT_BACKDROP_PHOTO_QUERIES,
  MIN_BACKDROP_PHOTO_INTERVAL_SECONDS,
  SPEXR_BACKDROP_KIND_PREFERENCE,
  SPEXR_BACKDROP_PHOTOS_PREFERENCE,
  SPEXR_BACKDROP_PHOTO_INTERVAL_PREFERENCE,
  SPEXR_BACKDROP_PHOTO_QUERIES_PREFERENCE,
  SPEXR_BACKDROP_PHOTO_SOURCE_PREFERENCE,
  SPEXR_BACKDROP_UNSPLASH_KEY_PREFERENCE,
} from "../preferences/spexr-preferences.js";

type BackdropPreference =
  | typeof SPEXR_BACKDROP_KIND_PREFERENCE
  | typeof SPEXR_BACKDROP_PHOTOS_PREFERENCE
  | typeof SPEXR_BACKDROP_PHOTO_SOURCE_PREFERENCE
  | typeof SPEXR_BACKDROP_PHOTO_QUERIES_PREFERENCE
  | typeof SPEXR_BACKDROP_PHOTO_INTERVAL_PREFERENCE
  | typeof SPEXR_BACKDROP_UNSPLASH_KEY_PREFERENCE;

export type BackdropChoice =
  | { readonly kind: "life" }
  | { readonly kind: "photo"; readonly source: PhotoSource; readonly intervalMs: number };

const strings = (v: unknown): string[] =>
  Array.isArray(v)
    ? v.filter((s): s is string => typeof s === "string" && s.trim() !== "").map((s) => s.trim())
    : [];

/**
 * What the `spexr.backdrop.*` preferences ask for. Anything but "photo" is the
 * Game of Life. For the photo: your own URLs win; then the source, with
 * Unsplash falling back to Openverse without a key; the interval is clamped
 * to its minimum.
 */
export function backdropChoice(
  read: (key: BackdropPreference) => unknown,
): BackdropChoice {
  if (read(SPEXR_BACKDROP_KIND_PREFERENCE) !== "photo") return { kind: "life" };
  const seconds = Number(read(SPEXR_BACKDROP_PHOTO_INTERVAL_PREFERENCE));
  const intervalMs =
    1000 *
    Math.max(
      MIN_BACKDROP_PHOTO_INTERVAL_SECONDS,
      Number.isFinite(seconds) && seconds > 0 ? seconds : 60,
    );
  const urls = strings(read(SPEXR_BACKDROP_PHOTOS_PREFERENCE));
  const queries = strings(read(SPEXR_BACKDROP_PHOTO_QUERIES_PREFERENCE));
  const key = strings([read(SPEXR_BACKDROP_UNSPLASH_KEY_PREFERENCE)])[0];
  const wanted = read(SPEXR_BACKDROP_PHOTO_SOURCE_PREFERENCE);
  const source: PhotoSource =
    urls.length > 0
      ? { kind: "list", photos: urls.map((url) => ({ url })) }
      : wanted === "curated"
        ? { kind: "list", photos: CURATED }
        : wanted === "unsplash" && key
          ? {
              kind: "unsplash",
              queries: queries.length > 0 ? queries : DEFAULT_BACKDROP_PHOTO_QUERIES,
              key,
            }
          : {
              kind: "openverse",
              queries: queries.length > 0 ? queries : DEFAULT_BACKDROP_PHOTO_QUERIES,
            };
  return { kind: "photo", source, intervalMs };
}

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
