import * as React from "react";
import { createPortal } from "@theia/core/shared/react-dom";
import { SpexrConfirmDialog } from "../dialogs/spexr-confirm-dialog.js";
import { useSwapContent } from "../motion/swap-content.js";
import { closeTooltip, openTooltip } from "@spexr/ui-kit/motion";
import {
  WORKFLOW_STEP_HINT,
  WORKFLOW_STEP_LABEL,
  WORKFLOW_STEP_ORDER,
  WORKFLOW_STEP_PROMPT_PREVIEW,
  type PlanTask,
  type WorkflowProgress,
  type WorkflowStep,
} from "@spexr/spec";

export interface SpecWorkflowStepperProps {
  readonly progress: WorkflowProgress;
  readonly onStepClick: (step: WorkflowStep) => void;
  readonly busy?: boolean;
  readonly planTasks?: readonly PlanTask[];
  readonly onTaskToggle?: (taskId: string) => void;
  readonly unverifiedForcedSteps?: readonly WorkflowStep[];
  readonly undoableStep?: WorkflowStep;
  readonly onForceStep?: (step: WorkflowStep) => void;
  readonly onUnforceStep?: (step: WorkflowStep) => void;
}

const TOOLTIP_WIDTH = 260;
const TOOLTIP_GAP = 8;

interface TooltipPos {
  readonly top: number;
  readonly left: number;
  readonly placement: "above" | "below";
}

/** The value a step mark shows: its check once done, else its 1-based number. */
const DONE_MARK = "done";

const writeStepMark = (el: HTMLElement, mark: string): void => {
  if (mark === DONE_MARK) {
    const check = el.ownerDocument.createElement("span");
    check.className = "codicon codicon-check";
    el.replaceChildren(check);
  } else {
    el.textContent = mark;
  }
};

/** A step's number, which swaps to a check with the kit motion when the step is done. */
const StepMark: React.FC<{ readonly done: boolean; readonly index: number }> = ({ done, index }) => {
  const ref = useSwapContent<HTMLSpanElement>(done ? DONE_MARK : String(index + 1), writeStepMark);
  return <span ref={ref} className="spexr-stepper__num" aria-hidden />;
};

const StepButton: React.FC<{
  readonly step: WorkflowStep;
  readonly index: number;
  readonly state: WorkflowProgress["stateByStep"][WorkflowStep];
  readonly busy: boolean;
  readonly onStepClick: (step: WorkflowStep) => void;
  readonly isLastForced: boolean;
  readonly isUnverified: boolean;
  readonly onForceStep?: (step: WorkflowStep) => void;
  readonly onUnforceStep?: (step: WorkflowStep) => void;
}> = ({ step, index, state, busy, onStepClick, isLastForced, isUnverified, onForceStep, onUnforceStep }) => {
  const label = WORKFLOW_STEP_LABEL[step];
  const hint = WORKFLOW_STEP_HINT[step];
  const preview = WORKFLOW_STEP_PROMPT_PREVIEW[step];
  const btnRef = React.useRef<HTMLButtonElement>(null);
  const tipRef = React.useRef<HTMLDivElement>(null);
  // Where the tooltip sits; kept after it hides, so it fades out in place.
  const [pos, setPos] = React.useState<TooltipPos>({ top: 0, left: 0, placement: "below" });
  const [open, setOpen] = React.useState(false);
  const shownRef = React.useRef(false);

  const show = React.useCallback(() => {
    const el = btnRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const above = rect.top - TOOLTIP_GAP;
    const placement = above > 160 ? "above" : "below";
    let left = rect.left + rect.width / 2 - TOOLTIP_WIDTH / 2;
    left = Math.max(8, Math.min(left, window.innerWidth - TOOLTIP_WIDTH - 8));
    const top = placement === "above" ? rect.top - TOOLTIP_GAP : rect.bottom + TOOLTIP_GAP;
    setPos({ top, left, placement });
    setOpen(true);
  }, []);

  const hide = React.useCallback(() => setOpen(false), []);

  // The tooltip stays mounted, hidden while not shown; the kit tooltip motion
  // shows and hides it (and owns its hidden attribute after the first render).
  React.useLayoutEffect(() => {
    const tip = tipRef.current;
    if (!tip || shownRef.current === open) return;
    shownRef.current = open;
    const settle = (): void => {
      tip.hidden = !open;
    };
    try {
      void Promise.resolve(open ? openTooltip(tip) : closeTooltip(tip)).catch(settle);
    } catch {
      settle();
    }
  }, [open]);

  return (
    <li className={`spexr-stepper__item spexr-stepper__item--${state}`}>
      <div className="spexr-stepper__stack">
        <button
          ref={btnRef}
          type="button"
          className={`sl-btn ${state === "current" ? "sl-btn--primary" : "sl-btn--ghost"} spexr-stepper__btn sl-fx-glass sl-fx-glass--pane sl-fx-press`}
          onClick={() => onStepClick(step)}
          onMouseEnter={show}
          onMouseLeave={hide}
          onFocus={show}
          onBlur={hide}
          disabled={busy}
          aria-current={state === "current" ? "step" : undefined}
          aria-label={`${label} — ${hint}`}
        >
          <StepMark done={state === "done"} index={index} />
          <span className="spexr-stepper__label">{label}</span>
        </button>
        <div className="spexr-stepper__actions">
          {state === "current" && onForceStep ? (
            <button
              type="button"
              className="sl-icon-btn sl-icon-btn--round sl-fx-glass sl-fx-glass--pane sl-fx-press spexr-stepper__action spexr-stepper__action--force"
              onClick={(e) => {
                e.stopPropagation();
                onForceStep(step);
              }}
              title="Force this step complete"
              aria-label={`Force ${label} complete`}
            >
              <span className="codicon codicon-check" aria-hidden />
            </button>
          ) : null}
          {isLastForced && onUnforceStep ? (
            <button
              type="button"
              className="sl-icon-btn sl-icon-btn--round sl-fx-glass sl-fx-glass--pane sl-fx-press spexr-stepper__action spexr-stepper__action--undo"
              onClick={(e) => {
                e.stopPropagation();
                onUnforceStep(step);
              }}
              title="Undo forced completion"
              aria-label={`Undo forced completion of ${label}`}
            >
              <span className="codicon codicon-discard" aria-hidden />
            </button>
          ) : null}
          {isUnverified ? (
            <button
              type="button"
              className="sl-icon-btn sl-icon-btn--round sl-fx-glass sl-fx-glass--pane sl-fx-press spexr-stepper__action spexr-stepper__action--warning"
              onClick={(e) => {
                e.stopPropagation();
                void new SpexrConfirmDialog({
                  title: `${label} — marked complete manually`,
                  msg: "Its automatic check hasn't passed yet (e.g. an expected file is missing, or drift isn't clean). If the work is actually done, no action needed — the warning clears once the check catches up. Otherwise, use the rollback icon to undo.",
                  ok: "Got it",
                  maxWidth: 380,
                }).open();
              }}
              title="Marked complete manually — automatic check for this step has not passed. Click for details."
              aria-label={`${label} was marked complete manually and has not passed its automatic check. Click for details.`}
            >
              <span className="codicon codicon-warning" aria-hidden />
            </button>
          ) : null}
        </div>
      </div>
      {createPortal(
        <div
          ref={tipRef}
          role="tooltip"
          hidden
          className={`spexr-stepper__tooltip spexr-stepper__tooltip--${pos.placement} sl-fx-glass sl-fx-glass--pane`}
          style={{
            top: pos.top,
            left: pos.left,
            width: TOOLTIP_WIDTH,
            transform: pos.placement === "above" ? "translateY(-100%)" : undefined,
          }}
        >
          <span className="spexr-stepper__tooltip-title">{label}</span>
          <span className="spexr-stepper__tooltip-body">{preview}</span>
        </div>,
        document.body,
      )}
    </li>
  );
};

export const SpecWorkflowStepper: React.FC<SpecWorkflowStepperProps> = ({
  progress,
  onStepClick,
  busy = false,
  planTasks,
  onTaskToggle,
  unverifiedForcedSteps,
  undoableStep,
  onForceStep,
  onUnforceStep,
}) => (
  <>
    <ol className="spexr-stepper" role="list" aria-label="Spec workflow">
      {WORKFLOW_STEP_ORDER.map((step, index) => {
        const isLastForced = step === undoableStep;
        const isUnverified = (unverifiedForcedSteps ?? []).includes(step);
        return (
          <StepButton
            key={step}
            step={step}
            index={index}
            state={progress.stateByStep[step]}
            busy={busy}
            onStepClick={onStepClick}
            isLastForced={isLastForced}
            isUnverified={isUnverified}
            {...(onForceStep ? { onForceStep } : {})}
            {...(onUnforceStep ? { onUnforceStep } : {})}
          />
        );
      })}
    </ol>
    {planTasks && planTasks.length > 0 ? (
      <PlanChecklist tasks={planTasks} {...(onTaskToggle ? { onToggle: onTaskToggle } : {})} />
    ) : null}
  </>
);

const PlanChecklist: React.FC<{
  readonly tasks: readonly PlanTask[];
  readonly onToggle?: (taskId: string) => void;
}> = ({ tasks, onToggle }) => {
  const doneCount = tasks.filter((t) => t.done).length;
  return (
    <div className="spexr-plan-checklist sl-fx-glass sl-fx-glass--pane" aria-label="Implementation tasks">
      <div className="spexr-plan-checklist__header">
        Tasks — {doneCount}/{tasks.length}
      </div>
      <ul className="spexr-plan-checklist__list" role="list">
        {tasks.map((task) => (
          <li key={task.id} className="spexr-plan-checklist__item">
            <label className="sl-check spexr-plan-checklist__label">
              <input
                type="checkbox"
                className="sl-check__input"
                checked={task.done}
                onChange={() => onToggle?.(task.id)}
                aria-label={`${task.id} (${task.acRef}): ${task.description}`}
              />
              <span className="sl-check__box" aria-hidden="true" />
              <span className={`spexr-plan-checklist__text${task.done ? " spexr-plan-checklist__text--done" : ""}`}>
                <span className="spexr-plan-checklist__ac-ref">{task.acRef}</span>
                {task.description}
              </span>
            </label>
          </li>
        ))}
      </ul>
    </div>
  );
};

export interface WorkspaceProgressBarProps {
  readonly percent: number;
  readonly specCount: number;
  /** What the bar covers. Defaults to the whole workspace; a multi-folder
   * workspace passes a folder name to head each folder's own bar. */
  readonly label?: string;
}

export const WorkspaceProgressBar: React.FC<WorkspaceProgressBarProps> = ({
  percent,
  specCount,
  label = "Workspace progression",
}) => (
  <div className="spexr-progress" role="group" aria-label={`${label} workflow progression`}>
    <div className="spexr-progress__head">
      <span className="spexr-progress__label">{label}</span>
      <span className="spexr-progress__value">
        {percent}% · {specCount} {specCount === 1 ? "spec" : "specs"}
      </span>
    </div>
    <div
      className="sl-progress"
      role="progressbar"
      aria-label={label}
      aria-valuenow={percent}
      aria-valuemin={0}
      aria-valuemax={100}
      style={{ "--sl-progress": `${percent}%` } as React.CSSProperties}
    >
      <span className="sl-progress__bar" />
    </div>
  </div>
);
