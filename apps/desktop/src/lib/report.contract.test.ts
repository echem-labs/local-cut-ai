/**
 * The problem form's field ids, written down twice.
 *
 * `.github/ISSUE_TEMPLATE/problem.yml` declares the fields GitHub's form
 * shows. `ISSUE_FIELDS` in report.ts names the query parameters "Open on
 * GitHub" fills them through. Nothing errors when the two disagree: GitHub
 * ignores a parameter that names no field, so a renamed id opens the form
 * with that box empty and the report quietly loses its error text or its
 * setup list. Nobody filing it can tell anything was meant to be there.
 *
 * Neither file can see the other and no build step reconciles them, which is
 * the shape CLAUDE.md says gets a contract test. Read as text, like
 * `electron/test/appId.ts` reads electron-builder.yml, so the test sees the
 * bytes GitHub reads and needs no YAML library.
 */
/// <reference types="node" />
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { DISCORD_URL, ISSUE_FIELDS, ISSUE_TEMPLATE, QA_URL } from "./report";

/** Joined before `new URL` sees it: Vite rewrites a literal first argument
 * into an asset import, which refuses a file outside the app's root. */
const TEMPLATE_DIR = "../../../../.github/ISSUE_TEMPLATE/";
const templates = (name: string): string =>
  fileURLToPath(new URL(TEMPLATE_DIR + name, import.meta.url));

const read = (name: string): string => readFileSync(templates(name), "utf8");

/** Each body block's type and id, in order. A block opens at `- type:` and
 * its id is the first `id:` before the next one; markdown blocks have none.
 * A quoted id and a trailing comment mean the same to GitHub and are
 * tolerated, so neither reads as drift. */
function formFields(yaml: string): { type: string; id: string | null }[] {
  const fields: { type: string; id: string | null }[] = [];
  for (const line of yaml.split(/\r?\n/)) {
    const type = /^\s*-\s+type:\s+["']?([\w-]+)["']?\s*(?:#.*)?$/.exec(line)?.[1];
    if (type) {
      fields.push({ type, id: null });
      continue;
    }
    const id = /^\s+id:\s+["']?([\w-]+)["']?\s*(?:#.*)?$/.exec(line)?.[1];
    const open = fields.at(-1);
    if (id && open && open.id === null) open.id = id;
  }
  return fields;
}

describe("the problem form and the link that fills it", () => {
  it("is the template the link names", () => {
    expect(existsSync(templates(ISSUE_TEMPLATE))).toBe(true);
  });

  it("declares exactly the field ids the app fills", () => {
    const declared = formFields(read(ISSUE_TEMPLATE))
      .map((field) => field.id)
      .filter((id): id is string => id !== null);
    // Guard the reader itself: a layout change that made it find nothing
    // would otherwise compare an empty list with an empty list.
    expect(declared.length).toBeGreaterThan(0);
    expect([...declared].sort()).toEqual(Object.values(ISSUE_FIELDS).sort());
  });

  it("gives every field the app fills a type a query parameter can fill", () => {
    // GitHub fills inputs and textareas from the address and nothing else,
    // so an id kept while its field became a dropdown passes the test above
    // and still arrives empty.
    const filled = new Set<string>(Object.values(ISSUE_FIELDS));
    const types = formFields(read(ISSUE_TEMPLATE))
      .filter((field) => field.id !== null && filled.has(field.id))
      .map((field) => [field.id, field.type]);
    expect(types.length).toBe(filled.size);
    for (const [, type] of types) expect(["input", "textarea"]).toContain(type);
  });

  it("sends people without an account to the places the app's dialog names", () => {
    // The chooser's contact links and the dialog's Discord line are the two
    // ways round the form; a server moved in one place and not the other
    // sends half of them to a dead invite.
    const urls = [...read("config.yml").matchAll(/^\s+url:\s+["']?(\S+?)["']?\s*$/gm)].map(
      (match) => match[1],
    );
    expect(urls).toContain(DISCORD_URL);
    expect(urls).toContain(QA_URL);
  });
});
