/**
 * The Sondalab motion helpers: the dissolve in and out of a panel, and the
 * thinking indicator. A subpath of its own, never the package root: the kit
 * ships it as an ES module for the browser, and the root is also loaded on
 * the Node side.
 */
export { dissolveIn, dissolveOut, mountThinking } from "@sondalab/ui-kit/motion.js";
