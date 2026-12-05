/**
 * The Sondalab motion helpers: the dissolve in and out of a panel, and the
 * thinking indicator, and the reveal of content over its skeleton blocks. A
 * subpath of its own, never the package root: the kit ships it as an ES
 * module for the browser, and the root is also loaded on the Node side. And
 * the swap of an in-place value (a count, a badge, an icon). And the open and
 * close of a disclosure panel and of a tooltip, which stay mounted with
 * `hidden` while closed.
 */
export {
  closeDisclosure,
  closeTooltip,
  dissolveIn,
  dissolveOut,
  mountThinking,
  openDisclosure,
  openTooltip,
  revealBlocks,
  swapContent,
  toggleDisclosure,
} from "@sondalab/ui-kit/motion.js";
