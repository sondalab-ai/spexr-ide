import * as React from "react";
import { Tip } from "@spexr/ui-kit";
import { mountArt } from "@spexr/ui-kit/art";
import { dissolveOut } from "@spexr/ui-kit/motion";
import type { ReleaseNote } from "../../common/changelog.js";
import { httpsHref } from "./external-link.js";
import type { KeyCaps } from "./key-caps.js";

/**
 * The action cards and What's New are glass panes under the kit's drifting
 * light columns (the pillars aurora), marked ambiently live so the columns keep
 * moving rather than lighting on focus only. Static on purpose: the kit dresses
 * a host once, when it is inserted.
 */
const CURTAIN_CARD = "sl-fx-glass sl-fx-glass--pane sl-fx-aurora sl-fx-aurora--pillars";

export interface WelcomeSplashProps {
  readonly onNewProject: () => void;
  readonly onOpenFolder: () => void;
  readonly onFocusAgent: () => void;
  /** The keys bound to the agent's focus command, if any (the welcome widget reads the keybinding registry). */
  readonly agentShortcut?: KeyCaps | undefined;
  /** True when a workspace is open but has no specs yet. */
  readonly emptyProject?: boolean;
  readonly onStartFirstSpec?: () => void;
  /** Latest release note to show in the "What's new" panel. */
  readonly releaseNote?: ReleaseNote | undefined;
}

interface ActionCard {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly shortcut?: KeyCaps;
  readonly onClick: () => void;
  readonly primary?: boolean;
}

interface WorkflowStep {
  readonly id: string;
  readonly label: string;
  readonly description: string;
}

const WORKFLOW_STEPS: readonly WorkflowStep[] = [
  {
    id: "initialize",
    label: "Initialize",
    description:
      "Open or create a workspace. The onboarding wizard captures role, conventions, glossary, and runbooks into memory — your project constitution.",
  },
  {
    id: "specify",
    label: "Specify",
    description:
      "Author specs/NNNN-<slug>.md with goal, non-goals, and acceptance criteria. The spec is the contract; everything else is derived.",
  },
  {
    id: "context",
    label: "Add context",
    description:
      "From the spec toolbar, attach reference files and URLs. They land under docs/specs/.context/<slug>/ ready for the agent to load.",
  },
  {
    id: "clarify",
    label: "Clarify",
    description:
      "Hand the spec to the agent and resolve open AC questions in chat before planning. Ambiguity caught here is cheap; caught after implementation, it isn't.",
  },
  {
    id: "plan",
    label: "Plan & tasks",
    description:
      "Ask the agent to draft a plan: numbered steps, each linked to the acceptance criteria it covers. Steps decompose into trackable tasks.",
  },
  {
    id: "implement",
    label: "Implement & validate",
    description:
      "Agent edits, you review the diff. Drift detector and tests check coverage against the AC — divergence is flagged before merge.",
  },
  {
    id: "ship",
    label: "Ship",
    description:
      "Open a PR with a Spec: <slug> trailer so the change traces back to its acceptance criterion. Memory carries the context into the next spec.",
  },
];

const WHATS_NEW_STORAGE_KEY = "spexr.whatsNewDismissed";

function renderInline(text: string): React.ReactNode {
  const result: React.ReactNode[] = [];
  const re = /\[([^\]]+)\]\(([^)]+)\)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) result.push(text.slice(last, m.index));
    const href = httpsHref(m[2]!);
    result.push(
      href ? (
        <a key={m.index} href={href} target="_blank" rel="noopener noreferrer">
          {m[1]}
        </a>
      ) : (
        m[1]
      ),
    );
    last = m.index + m[0].length;
  }
  if (last < text.length) result.push(text.slice(last));
  return result.length === 1 ? result[0] : result;
}

const WhatsNewPanel: React.FC<{ note: ReleaseNote }> = ({ note }) => {
  const [dismissed, setDismissed] = React.useState(() => {
    try {
      return localStorage.getItem(WHATS_NEW_STORAGE_KEY) === note.version;
    } catch {
      return false;
    }
  });

  const cardRef = React.useRef<HTMLElement>(null);
  const leaving = React.useRef(false);

  // The card dissolves out with the kit disclosure motion, and only then leaves the DOM.
  const dismiss = React.useCallback(async () => {
    if (leaving.current) return;
    leaving.current = true;
    try {
      localStorage.setItem(WHATS_NEW_STORAGE_KEY, note.version);
    } catch {}
    const el = cardRef.current;
    if (el) {
      try {
        await dissolveOut(el, "disclosure");
      } catch {
        // A failed motion must never keep the card on screen.
      }
    }
    setDismissed(true);
  }, [note.version]);

  if (dismissed) return null;

  return (
    <section ref={cardRef} className={`spexr-whats-new ${CURTAIN_CARD}`} data-sl-fx-live="on" aria-labelledby="spexr-whats-new-title">
      <div className="spexr-whats-new__head">
        <div>
          <p className="sl-eyebrow sl-eyebrow--accent spexr-whats-new__eyebrow">What&rsquo;s new &mdash; v{note.version}</p>
          {note.tagline && (
            <h2 id="spexr-whats-new-title" className="spexr-whats-new__title">
              {note.tagline}
            </h2>
          )}
        </div>
        <button
          type="button"
          className="sl-btn sl-btn--ghost sl-btn--sm spexr-whats-new__dismiss sl-fx-glass sl-fx-glass--pane sl-fx-press"
          onClick={() => void dismiss()}
        >
          Dismiss
        </button>
      </div>
      <ul className="spexr-whats-new__list">
        {note.changes.map((change, i) => (
          <li key={i} className="spexr-whats-new__item">
            {renderInline(change)}
          </li>
        ))}
      </ul>
    </section>
  );
};

export const WelcomeSplash: React.FC<WelcomeSplashProps> = ({
  onNewProject,
  onOpenFolder,
  onFocusAgent,
  agentShortcut,
  emptyProject,
  onStartFirstSpec,
  releaseNote,
}) => {
  const startFirstSpec: readonly ActionCard[] =
    emptyProject && onStartFirstSpec
      ? [
          {
            id: "first-spec",
            title: "Start with the first spec",
            description:
              "This project has no specs yet. Create docs/specs/0001-<slug>.md and begin the workflow.",
            onClick: onStartFirstSpec,
            primary: true,
          },
        ]
      : [];

  const cards: readonly ActionCard[] = [
    ...startFirstSpec,
    {
      id: "new",
      title: "New project",
      description: "Start a fresh workspace. SPEXR seeds docs/memory/ and docs/specs/ at the root.",
      onClick: onNewProject,
      primary: startFirstSpec.length === 0,
    },
    {
      id: "open-folder",
      title: "Open folder",
      description: "Open an existing repository as a workspace.",
      onClick: onOpenFolder,
    },
    {
      id: "agent",
      title: "Talk to the agent",
      description: "Focus the Claude session in the left panel and start a conversation.",
      ...(agentShortcut ? { shortcut: agentShortcut } : {}),
      onClick: onFocusAgent,
    },
  ];

  const rootRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const el = rootRef.current;
    if (!el) return undefined;
    const handle = mountArt(el);
    return () => handle.stop();
  }, []);

  return (
    <div ref={rootRef} className="spexr-welcome sl-stage">
      <header className="spexr-welcome__header sl-art-wash sl-art-wash--mist sl-art-wash--subtle" data-sl-art-seed="spexr-welcome">
        <div className="spexr-welcome__intro">
          <p className="sl-eyebrow sl-eyebrow--accent spexr-welcome__eyebrow">SPEXR</p>
          <h1 className="spexr-welcome__title">Spec-based development, agent-first.</h1>
          <p className="spexr-welcome__subtitle">
            Author a spec, let the agent draft a plan, review the diff, ship the PR. Memory persists
            across sessions — your context, your conventions, always loaded.
          </p>
        </div>
      </header>

      {/* Keyed on the card set: the kit dresses glass and columns only when a
          card is inserted, so a changed set remounts the row rather than patch it. */}
      <section
        key={cards.map((c) => `${c.id}${c.primary ? "*" : ""}`).join("|")}
        className="spexr-welcome__actions"
        aria-label="Get started"
      >
        {cards.map((card, cardIndex) => (
          <button
            key={card.id}
            type="button"
            className={`spexr-welcome-card ${CURTAIN_CARD} sl-fx-press${card.primary ? " spexr-welcome-card--primary" : ""}`}
            data-sl-fx-live="on"
            aria-keyshortcuts={card.shortcut?.aria}
            onClick={card.onClick}
          >
            <span className="spexr-welcome-card__title">{card.title}</span>
            <span className="spexr-welcome-card__desc">{card.description}</span>
            {card.shortcut ? (
              // One cap per key (the kit's .sl-kbd); the button names the
              // shortcut in aria-keyshortcuts, so the caps stay out of its name.
              <span className="spexr-welcome-card__keys" aria-hidden>
                {card.shortcut.chords.map((keys, chord) => (
                  <span key={chord} className="spexr-welcome-card__chord">
                    {keys.map((key, index) => (
                      <kbd key={index} className="sl-kbd">
                        {key}
                      </kbd>
                    ))}
                  </span>
                ))}
              </span>
            ) : null}
            {/* The kit's corner art, on the first card only (one piece beside the
                weave). It paints on ::after, which the card's glass already
                owns, so it rides on a child of its own. */}
            {cardIndex === 0 ? <span className="sl-art-corner spexr-welcome-card__corner" aria-hidden /> : null}
          </button>
        ))}
      </section>

      <hr className="sl-rule sl-rule--weave spexr-welcome__weave" aria-hidden />

      <section className="spexr-welcome__workflow sl-art-horizon sl-art-horizon--dawn"aria-labelledby="spexr-welcome-workflow-title">
        <header className="spexr-welcome__section-head">
          <h2 id="spexr-welcome-workflow-title" className="spexr-welcome__section-title">
            Typical workflow
          </h2>
          <p className="spexr-welcome__section-sub">
            Seven phases from blank repo to merged PR. Each phase maps to a SPEXR surface — no
            scripts to memorize.
          </p>
        </header>
        <ol className="spexr-workflow">
          {WORKFLOW_STEPS.map((step, index) => (
            <li key={step.id} className="spexr-workflow__item">
              <span className="spexr-workflow__index" aria-hidden>
                {String(index + 1).padStart(2, "0")}
              </span>
              <div className="spexr-workflow__body">
                <span className="spexr-workflow__label">{step.label}</span>
                <span className="spexr-workflow__desc">{step.description}</span>
              </div>
            </li>
          ))}
        </ol>
      </section>

      {releaseNote ? <WhatsNewPanel note={releaseNote} /> : null}

      <footer className="spexr-welcome__footer">
        <Tip />
      </footer>
    </div>
  );
};
