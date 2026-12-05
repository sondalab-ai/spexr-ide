import { injectable } from "@theia/core/shared/inversify";
import type { Message } from "@theia/core/lib/browser";
import { type AbstractDialog, DialogError } from "@theia/core/lib/browser/dialogs";
import { dissolveIn, dissolveOut } from "@spexr/ui-kit/motion";

/* eslint-disable @typescript-eslint/no-explicit-any */
type DialogCtor = abstract new (...args: any[]) => AbstractDialog<any>;
/* eslint-enable @typescript-eslint/no-explicit-any */

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
}

/**
 * Adds the kit's dialog motion to a Theia dialog: the `.dialogBlock`
 * dissolves in when the dialog opens, and dissolves out before the dialog
 * resolves and is disposed (on close/cancel and on accept). Under reduced
 * motion the dialog opens and closes at once.
 */
export function withDialogMotion<B extends DialogCtor>(Base: B): B {
  @injectable()
  abstract class DialogMotion extends Base {
    protected motionClosing = false;

    protected motionBlock(): HTMLElement | null {
      return this.node.querySelector<HTMLElement>(".dialogBlock");
    }

    /** Plays the out phase; resolves at once under reduced motion. */
    protected async playMotionOut(): Promise<void> {
      const block = this.motionBlock();
      if (!block || prefersReducedMotion()) return;
      try {
        await dissolveOut(block, "dialog");
      } catch {
        // A failed animation must never keep the dialog open.
      }
    }

    protected override onAfterAttach(msg: Message): void {
      super.onAfterAttach(msg);
      this.motionClosing = false;
      const block = this.motionBlock();
      if (block && !prefersReducedMotion()) {
        void dissolveIn(block, "dialog");
      }
    }

    override close(): void {
      if (this.motionClosing) return;
      if (!this.isAttached || !this.motionBlock() || prefersReducedMotion()) {
        super.close();
        return;
      }
      this.motionClosing = true;
      void this.playMotionOut().then(() => super.close());
    }

    protected override async accept(): Promise<void> {
      if (!this.resolve || this.motionClosing) return;
      const error = await this.isValid(this.value, "open");
      if (DialogError.getResult(error)) {
        this.motionClosing = true;
        await this.playMotionOut();
      }
      return super.accept();
    }
  }
  return DialogMotion as unknown as B;
}
