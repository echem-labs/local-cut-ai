/**
 * Report a problem, as the user meets it: from the rail, from a failure,
 * from an engine that will not answer.
 *
 * What is pinned is the promise in the dialog's own subtitle. What it shows
 * is what the link carries, edits included; the user's folder and name are
 * out of it before they see it; and nothing in it reaches the network on
 * its own. The link is an `<a target="_blank">`, which the shell's
 * window-open handler hands to the system browser like every link here, so
 * the click itself is not something jsdom can follow and is not asserted.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import App from "../App";
import type { EngineCrash, NodeState, ProgramInfo, ShellFacts, SystemInfo } from "../api/types";
import { t } from "../i18n";
import { ISSUE_FIELDS } from "../lib/report";
import { useApp } from "../store";
import { EngineCrashBanner } from "./EngineCrashBanner";
import { FailureCard } from "./FailureCard";
import { HelpMenu } from "./Help";
import { ProgramWell } from "./ProgramWell";
import { openReport, ReportHost } from "./ReportProblem";

const FACTS: ShellFacts = {
  platform: "linux",
  version: "6.8.0-48-generic",
  arch: "x64",
  distro: "Ubuntu 26.04 LTS",
  home: "/home/ada",
  user: "ada",
};

const SYSTEM = {
  hardware: {
    os: "linux",
    arch: "x86_64",
    ram_gb: 32,
    disk_free_gb: 400,
    gpus: [],
    primary_gpu: { vendor: "nvidia", name: "RTX 3080", vram_gb: 10, backend: "cuda" },
    tier: "A",
  },
  recommendations: [],
  backend_mode: "local",
} as unknown as SystemInfo;

const failedClip: NodeState = {
  node_id: "s2.clip",
  status: "failed",
  progress: 0,
  error: "could not read /home/ada/.localcut/cache/s2.png for ada",
  artifact_hash: null,
  params: { prompt: "a red kite over the harbour at noon" },
  seed: 0,
  model: null,
  pinned: false,
};

const getReportFacts = vi.fn(async (): Promise<ShellFacts | null> => FACTS);
const writeText = vi.fn(async (_text: string) => {});
let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  localStorage.clear();
  getReportFacts.mockClear();
  writeText.mockClear();
  Object.assign(navigator, { clipboard: { writeText } });
  (window as unknown as { localcut: Record<string, unknown> }).localcut = {
    ...(window as unknown as { localcut: Record<string, unknown> }).localcut,
    getReportFacts,
  };
  fetchSpy = vi.fn(() => Promise.reject(new Error("no network in a problem report")));
  vi.stubGlobal("fetch", fetchSpy);
  useApp.setState({
    connect: vi.fn(async () => {}),
    client: null,
    firstRunDone: true,
    currentProject: null,
    openProjects: [],
    projects: [],
    allJobs: [],
    jobs: [],
    models: [],
    nodeFailures: {},
    nodeRetries: {},
    readiness: null,
    projectReadiness: null,
    programs: null,
    engineVersions: { engine_version: "0.1.0", api_version: 1 },
    remoteEngine: false,
    settingsOpen: false,
    libraryOpen: false,
    engineError: null,
    engineCrash: null,
    system: SYSTEM,
  } as never);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const dialog = () => screen.findByRole("dialog", { name: t("report.title") });
const field = (label: string) => within(screen.getByRole("dialog")).getByLabelText(label);
const value = (label: string) => (field(label) as HTMLInputElement | HTMLTextAreaElement).value;
const openLink = () => screen.getByRole("link", { name: t("report.openGithub") });
const sent = (id: string) => new URL(openLink().getAttribute("href")!).searchParams.get(id);

async function openFromCode(context: Parameters<typeof openReport>[0]) {
  render(<ReportHost />);
  act(() => openReport(context));
  return dialog();
}

describe("the dialog", () => {
  it("shows what it gathered with the user's folder, name and prompt taken out", async () => {
    useApp.setState({ projects: [{ id: "p", title: "Harbour Kites", created_at: 0, mode: "prompt", approvals: [] }] } as never);
    await openFromCode({ kind: "node", node: failedClip });

    expect(value(t("report.fields.title"))).toBe("A scene's video failed");
    expect(value(t("report.fields.failed"))).toBe("A scene's video (s2.clip)");
    expect(value(t("report.fields.error"))).toBe("could not read ~/.localcut/cache/s2.png for ~");
    const setup = value(t("report.fields.setup"));
    expect(setup).toContain("- OS: Ubuntu 26.04 LTS (Linux 6.8.0-48-generic), x64");
    expect(setup).toContain("- GPU: RTX 3080, 10 GB");
    for (const text of [value(t("report.fields.error")), setup]) {
      expect(text).not.toContain("ada");
      expect(text).not.toContain("red kite");
      expect(text).not.toContain("Harbour Kites");
    }
    // The one box only the user can fill, empty and where the cursor is.
    // The dialog is in the DOM at commit; the modal moves focus in a passive
    // effect after it, so the wait covers a loaded runner getting here first.
    expect(value(t("report.fields.summary"))).toBe("");
    await waitFor(() => expect(field(t("report.fields.summary"))).toHaveFocus());
  });

  it("links to the form with exactly what is on screen, edits included", async () => {
    await openFromCode({ kind: "node", node: failedClip });
    expect(sent("template")).toBe("problem.yml");
    expect(sent(ISSUE_FIELDS.error)).toBe(value(t("report.fields.error")));
    expect(sent(ISSUE_FIELDS.setup)).toBe(value(t("report.fields.setup")));

    fireEvent.change(field(t("report.fields.summary")), {
      target: { value: "I pressed Regenerate on scene 2" },
    });
    fireEvent.change(field(t("report.fields.error")), { target: { value: "" } });

    expect(sent(ISSUE_FIELDS.summary)).toBe("I pressed Regenerate on scene 2");
    // Deleted on screen, gone from the link: not quietly put back.
    expect(sent(ISSUE_FIELDS.error)).toBeNull();
    expect(openLink()).toHaveAttribute("target", "_blank");
  });

  it("copies the same text for someone without a GitHub account", async () => {
    await openFromCode({ kind: "node", node: failedClip });
    fireEvent.change(field(t("report.fields.summary")), { target: { value: "It stopped" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: t("report.copy") }));
    });
    const copied = writeText.mock.calls[0][0];
    expect(copied).toContain("### What were you doing?\n\nIt stopped");
    expect(copied).toContain(value(t("report.fields.setup")));
    expect(copied).not.toContain("ada");
    expect(screen.getByRole("button", { name: t("report.copied") })).toBeInTheDocument();
    // And it says where to take it.
    expect(screen.getByRole("link", { name: t("report.discord") })).toHaveAttribute(
      "href",
      "https://discord.gg/S9D622xMqr",
    );
  });

  it("asks nothing of the network, opening or editing or copying", async () => {
    await openFromCode({ kind: "node", node: failedClip });
    fireEvent.change(field(t("report.fields.summary")), { target: { value: "x" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: t("report.copy") }));
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("says when the link carries less than Copy does", async () => {
    await openFromCode({ kind: "engine", error: "x\n".repeat(1400) });
    expect(screen.queryByRole("note")).toBeNull();
    // Long enough that the link has to cut the description too.
    fireEvent.change(field(t("report.fields.summary")), { target: { value: "y ".repeat(4000) } });
    expect(screen.getByRole("note")).toHaveTextContent(t("report.shortened"));
    expect(openLink().getAttribute("href")!.length).toBeLessThanOrEqual(7000);
  });

  it("still opens, redacted by pattern, when the shell cannot say whose computer it is", async () => {
    getReportFacts.mockResolvedValueOnce(null);
    await openFromCode({ kind: "engine", error: "spawn /home/ada/.localcut/engine EACCES" });
    expect(value(t("report.fields.error"))).toBe("spawn ~/.localcut/engine EACCES");
    expect(value(t("report.fields.setup"))).toContain("- OS: linux, x86_64 (as the engine reports it)");
  });
});

describe("where it opens from", () => {
  it("is in the rail's Help menu, on every screen", async () => {
    render(
      <>
        <HelpMenu />
        <ReportHost />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: t("help.menu.help") }));
    fireEvent.click(screen.getByRole("menuitem", { name: new RegExp(t("help.menu.report")) }));
    await dialog();
    // A report nobody started from a failure has nothing to say failed.
    expect(value(t("report.fields.failed"))).toBe("");
    expect(value(t("report.fields.title"))).toBe("");
  });

  it("sits beside a stage that failed", async () => {
    useApp.setState({ currentProject: { id: "p1", title: "t", approvals: [] } } as never);
    render(
      <>
        <FailureCard node={failedClip} />
        <ReportHost />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: t("report.reportThis") }));
    await dialog();
    expect(value(t("report.fields.failed"))).toBe("A scene's video (s2.clip)");
  });

  it("sits beside a program setup that failed", async () => {
    const comfyui: ProgramInfo = {
      id: "comfyui",
      state: "missing",
      problem: "unreachable",
      source: "default",
      location: "http://127.0.0.1:8188",
      setting: "LOCALCUT_COMFY_URL",
      version: null,
      checks: {},
      managed: null,
      setup: {
        available: true,
        unavailable_reason: null,
        takes_effect: true,
        version: "0.42.1",
        url: null,
        download_bytes: 1,
        install_bytes: 1,
        job: null,
        last: {
          job: "j1",
          outcome: "failed",
          reason: "unpack_failed",
          error: "could not unpack into /home/ada/.localcut/programs/comfyui",
        },
      },
    };
    useApp.setState({
      setupProgram: vi.fn(async () => null),
      cancelProgramSetup: vi.fn(async () => null),
      removeProgram: vi.fn(async () => null),
      pullModel: vi.fn(async () => null),
      startProgram: vi.fn(async () => null),
      stopProgram: vi.fn(async () => null),
      openSettings: vi.fn(),
      setupSpeeds: {},
      networkSpeed: null,
      programQueue: [],
      lineMeter: null,
    } as never);
    render(
      <>
        <ProgramWell
          program={comfyui}
          report={{
            platform: "linux-x64",
            programs_dir: "/home/ada/.localcut/programs",
            programs_bytes: 0,
            disk_free_bytes: 1,
            programs: [comfyui],
          }}
          context="wizard"
          host={null}
        />
        <ReportHost />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: t("report.reportThis") }));
    await dialog();
    expect(value(t("report.fields.title"))).toBe("ComfyUI setup failed: unpack_failed");
    expect(value(t("report.fields.error"))).toBe("could not unpack into ~/.localcut/programs/comfyui");
  });

  it("sits in the banner of an engine that will not answer, hosted by App", async () => {
    useApp.setState({ engineError: "The engine did not start: port 7830 is in use" } as never);
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: t("report.reportThis") }));
    await dialog();
    expect(value(t("report.fields.failed"))).toBe(t("report.failed.engine"));
    expect(value(t("report.fields.error"))).toBe("The engine did not start: port 7830 is in use");
  });

  it("sits in the banner of an engine that crashed, carrying its last words", async () => {
    const crash: EngineCrash = {
      code: 1,
      signal: null,
      tail: ["[engine] Traceback (most recent call last):", "[engine] RuntimeError: out of memory"],
      at: "2026-08-09T16:07:33.438Z",
    };
    useApp.setState({ engineCrash: crash } as never);
    render(
      <>
        <EngineCrashBanner />
        <ReportHost />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: t("report.reportThis") }));
    await dialog();
    expect(value(t("report.fields.error"))).toContain("RuntimeError: out of memory");
    await waitFor(() => expect(getReportFacts).toHaveBeenCalledTimes(1));
  });
});
