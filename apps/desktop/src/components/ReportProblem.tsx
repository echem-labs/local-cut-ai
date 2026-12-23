import { Check, Copy, ExternalLink, MessageSquareWarning } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";

import type { Job, ShellFacts } from "../api/types";
import { t } from "../i18n";
import {
  DISCORD_URL,
  gatherReport,
  issueUrl,
  type ReportContext,
  type ReportDraft,
  type ReportField,
  type ReportSnapshot,
  reportText,
  SHOW_AND_TELL_URL,
} from "../lib/report";
import { useApp } from "../store";
import { Modal } from "./Modal";
import { LINK_SLOT, withLink } from "./PipelineStrip";
import { Tip } from "./Tooltip";

/**
 * Report a problem: one dialog, opened from wherever the user is when
 * something breaks.
 *
 * Every entry point dispatches this event with what it knows about the
 * failure. `ReportHost` in App renders the one dialog. The same trick
 * `Help` uses for the glossary, for the same reason: a failure is shown in
 * half a dozen places, so half a dozen dialogs would be half a dozen
 * chances to forget the redaction.
 */
export const OPEN_REPORT_EVENT = "localcut:report-problem";

export function openReport(context: ReportContext = { kind: "general" }): void {
  window.dispatchEvent(new CustomEvent<ReportContext>(OPEN_REPORT_EVENT, { detail: context }));
}

/** How long the dialog waits for the shell's facts before opening without
 * them. The IPC answers in a millisecond; this is for a shell that never
 * answers, where a report redacted by pattern alone beats no report. */
const FACTS_TIMEOUT_MS = 1500;

function readFacts(): Promise<ShellFacts | null> {
  const ask = window.localcut?.getReportFacts;
  if (!ask) return Promise.resolve(null);
  return Promise.race([
    Promise.resolve()
      .then(ask)
      .catch(() => null),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), FACTS_TIMEOUT_MS)),
  ]);
}

/** The store's facts at the moment the dialog opens. */
function snapshotOf(state: ReturnType<typeof useApp.getState>): ReportSnapshot {
  // The project's own jobs and the engine-wide list overlap. The project's
  // are fresher; a quick tool's may only be in the wide one.
  const jobs = new Map<string, Job>();
  for (const job of [...state.allJobs, ...state.jobs]) jobs.set(job.id, job);
  const titles = state.projects.map((project) => project.title);
  if (state.currentProject) titles.push(state.currentProject.title);
  return {
    appVersion: __APP_VERSION__,
    engineVersions: state.engineVersions,
    remote: state.remoteEngine,
    system: state.system,
    programs: state.programs,
    models: state.models,
    jobs: [...jobs.values()],
    readiness: state.projectReadiness ?? state.readiness,
    nodeFailures: state.nodeFailures,
    projectTitles: titles,
  };
}

/** Mounted once, in App. */
export function ReportHost() {
  const [open, setOpen] = useState<{ context: ReportContext; key: number } | null>(null);
  useEffect(() => {
    let opened = 0;
    const onOpen = (event: Event) => {
      opened += 1;
      const context = (event as CustomEvent<ReportContext | undefined>).detail;
      setOpen({ context: context ?? { kind: "general" }, key: opened });
    };
    window.addEventListener(OPEN_REPORT_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_REPORT_EVENT, onOpen);
  }, []);
  if (!open) return null;
  // Keyed, so a second report asked for while one is open gathers afresh
  // rather than showing the first failure's facts under the second.
  return <ReportDialog key={open.key} context={open.context} onClose={() => setOpen(null)} />;
}

/**
 * The dialog itself. Nothing in it reaches the network. "Open on GitHub" is
 * a link, so the click goes through the shell's window-open handler to the
 * system browser like every other link in the app. Copy is the clipboard.
 *
 * Opens once the facts are gathered, which is the few milliseconds one IPC
 * call takes. Mounting the modal first would put focus somewhere before the
 * field it belongs in exists.
 */
export function ReportDialog({
  context,
  onClose,
}: {
  context: ReportContext;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<ReportDraft | null>(null);
  useEffect(() => {
    let live = true;
    void readFacts().then((facts) => {
      if (live) setDraft(gatherReport(context, snapshotOf(useApp.getState()), facts));
    });
    return () => {
      live = false;
    };
  }, [context]);
  if (!draft) return null;
  return <ReportForm draft={draft} onChange={setDraft} onClose={onClose} />;
}

function ReportForm({
  draft,
  onChange,
  onClose,
}: {
  draft: ReportDraft;
  onChange: (draft: ReportDraft) => void;
  onClose: () => void;
}) {
  const summaryRef = useRef<HTMLTextAreaElement>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const { url, shortened } = useMemo(() => issueUrl(draft), [draft]);
  const edit =
    (field: ReportField) => (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      onChange({ ...draft, [field]: event.target.value });
  const copy = () => {
    void navigator.clipboard
      .writeText(reportText(draft))
      .then(() => setCopied(true))
      .catch(() => {});
  };

  return (
    <Modal
      title={t("report.title")}
      subtitle={t("report.subtitle")}
      size="l"
      className="report-dialog"
      initialFocus={summaryRef}
      onClose={onClose}
      footer={
        <>
          <Tip label={t("report.copy")} hint={t("report.copyHint")}>
            <button type="button" className="btn-ghost" onClick={copy}>
              {copied ? (
                <Check size={14} strokeWidth={2} aria-hidden="true" />
              ) : (
                <Copy size={14} strokeWidth={1.8} aria-hidden="true" />
              )}
              {copied ? t("report.copied") : t("report.copy")}
            </button>
          </Tip>
          <Tip label={t("report.openGithub")} hint={t("report.openGithubHint")}>
            <a className="btn-primary report-open" href={url} target="_blank" rel="noreferrer">
              <ExternalLink size={14} strokeWidth={2} aria-hidden="true" />
              {t("report.openGithub")}
            </a>
          </Tip>
        </>
      }
    >
      <p className="hint">{t("report.privacy")}</p>
      <label className="field">
        <span>{t("report.fields.title")}</span>
        <input
          value={draft.title}
          placeholder={t("report.fields.titlePlaceholder")}
          onChange={edit("title")}
        />
      </label>
      <label className="field">
        <span>{t("report.fields.summary")}</span>
        <textarea
          ref={summaryRef}
          rows={3}
          value={draft.summary}
          placeholder={t("report.fields.summaryPlaceholder")}
          onChange={edit("summary")}
        />
      </label>
      <label className="field">
        <span>{t("report.fields.failed")}</span>
        <input
          value={draft.failed}
          placeholder={t("report.fields.failedPlaceholder")}
          onChange={edit("failed")}
        />
      </label>
      <label className="field">
        <span>{t("report.fields.error")}</span>
        <textarea
          className="report-mono"
          rows={draft.error ? 5 : 2}
          value={draft.error}
          placeholder={t("report.fields.errorPlaceholder")}
          spellCheck={false}
          onChange={edit("error")}
        />
      </label>
      <label className="field">
        <span>{t("report.fields.setup")}</span>
        <textarea
          className="report-mono"
          rows={Math.min(12, Math.max(4, draft.setup.split("\n").length))}
          value={draft.setup}
          spellCheck={false}
          onChange={edit("setup")}
        />
      </label>
      {/* Said only when it is true. Most reports fit. A standing note
          about a limit nobody reached is one more line nobody reads. */}
      {shortened.length > 0 && (
        <p className="hint report-shortened" role="note">
          {t("report.shortened")}
        </p>
      )}
      <p className="hint report-discord">
        {withLink(
          t("report.noAccount", { link: LINK_SLOT }),
          <a href={DISCORD_URL} target="_blank" rel="noreferrer">
            {t("report.discord")}
          </a>,
        )}
      </p>
    </Modal>
  );
}

/** "Report this problem", set beside a failure. A link-styled button, quiet
 * next to the actions that fix things, which stay the ones to try first. */
export function ReportLink({ context }: { context: ReportContext }) {
  return (
    <Tip label={t("report.reportThis")} hint={t("report.openHint")}>
      <button type="button" className="link report-link" onClick={() => openReport(context)}>
        <MessageSquareWarning size={12} strokeWidth={1.8} aria-hidden="true" />
        {t("report.reportThis")}
      </button>
    </Tip>
  );
}

/** "Tell us how it went": a plain link to Show and tell. Nothing pops up and
 * nothing asks twice; it is there for whoever wants it. */
export function TellUsLink({
  className = "",
  side = "top",
}: {
  className?: string;
  /** Where the bubble goes. A top bubble is centred on the link, so one at
   * the window's left edge needs "right" or half of it is drawn off screen. */
  side?: "top" | "bottom" | "right";
}) {
  return (
    <Tip label={t("report.tellUs")} hint={t("report.tellUsHint")} side={side}>
      <a
        className={`tell-us${className ? ` ${className}` : ""}`}
        href={SHOW_AND_TELL_URL}
        target="_blank"
        rel="noreferrer"
      >
        {t("report.tellUs")}
      </a>
    </Tip>
  );
}
