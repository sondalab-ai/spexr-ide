import { ConfirmDialog as TheiaConfirmDialog } from "@theia/core/lib/browser/dialogs";
import { withDialogMotion } from "./dialog-motion.js";

/** Theia's ConfirmDialog, carrying the shared kit dialog motion. */
const ConfirmDialog = withDialogMotion(TheiaConfirmDialog);

/**
 * Theia's ConfirmDialog with the kit dialog motion. It resolves with the
 * same accept/cancel value as ConfirmDialog, once the out phase has played.
 */
export class SpexrConfirmDialog extends ConfirmDialog {}
