import YAML from "yaml";
import type { Namespace, TagDef, Tool } from "./model";
import { intentumdiffRegistry } from "./formats/intentumdiff-registry";
import { rsRichMarketplace } from "./formats/rs-rich-marketplace";
import { ext } from "./formats/types";
import { lockPath, lockToYaml, namespacePath, namespaceToYaml, toolPath, toolToYaml } from "./load";

// Builds the initial catalog repo from the registries it takes over. Every
// imported version is marked `legacy`: it was listed before the hub's
// policies, so it stays installable, but the hub did not vet it. New versions
// come from tags through the release sync.

export interface ImportSources {
  /** A checkout of buchochelliq-labs/intentumdiff-registry. */
  intentumdiff?: string;
  /** A checkout of buchochelliq-labs/rs-rich-marketplace. */
  rsRich?: string;
}

const ORG = "buchochelliq-labs";
const GH = "https://github.com/buchochelliq-labs/";

export function importCatalog(src: ImportSources): Map<string, string> {
  const files = new Map<string, string>();
  const tags = new Map<string, TagDef>();
  const put = (ns: Namespace, tools: Tool[]) => {
    files.set(namespacePath(ns.id), namespaceToYaml(ns));
    for (const t of tools) {
      const versions = t.versions.map((v) => ({ ...v, legacy: true }));
      files.set(toolPath(ns.id, t.id), toolToYaml({ ...t, versions: [] }));
      files.set(lockPath(ns.id, t.id), lockToYaml(versions));
    }
  };

  files.set(namespacePath(ORG), namespaceToYaml({
    id: ORG,
    kind: "organization",
    name: "Buchochelliq Labs",
    homepage: "https://buchochelliq-labs.github.io/",
    repository: "https://github.com/buchochelliq-labs",
    verified: true,
    owners: [],
    review_policy: "maintainers",
    recommends: [],
  }));

  if (src.intentumdiff) {
    const r = intentumdiffRegistry.import!(src.intentumdiff, { namespace: "intentumdiff" });
    for (const t of r.tags) tags.set(t.id, t);
    for (const mode of ["full-parse", "interpret-cst"]) tags.set(mode, { id: mode, label: mode === "full-parse" ? "Full parse" : "Interpret CST", group: "mode" });
    const tools = r.tools.map((t): Tool => ({
      ...t,
      license: "MIT",
      // Each plugin's own repo will tag its releases v1.2.3 with the .wasm attached.
      releases: { tag: "v{version}", assets: ["*.wasm"] },
    }));
    put({
      id: "intentumdiff",
      kind: "project",
      name: "IntentumDiff",
      description: "Semantic diffs. Parser plugins are WebAssembly components, checksum-verified on install.",
      parent: ORG,
      homepage: "https://github.com/buchochelliq-labs/intentumdiff-python",
      repository: `${GH}intentumdiff-registry`,
      verified: true,
      review_policy: "maintainers",
      install: "intentumdiff plugins add intentumdiff-{id}",
      kinds: [{ id: "parser", label: "Parser plugin" }],
      extensions: r.namespace.extensions,
    }, tools);
  }

  if (src.rsRich) {
    const r = rsRichMarketplace.import!(src.rsRich, { namespace: "rs-rich" });
    const tools = r.tools.map((t): Tool => {
      if (t.kind === "crate") {
        const crate = ext<{ crate?: { name: string; features?: string[] } }>(t, "rs-rich-marketplace").crate;
        return {
          ...t,
          install: crate ? `cargo add ${crate.name}${crate.features?.length ? ` --features ${crate.features.join(",")}` : ""}` : undefined,
          // Crates are on crates.io today; mirroring each .crate as a release
          // asset (and adding `releases`) brings them under the GitHub policy.
        };
      }
      // Official artifacts are release assets of the marketplace repo, one release per version.
      return { ...t, releases: { repository: `${GH}rs-rich-marketplace`, tag: `${t.id}-v{version}`, assets: [`${t.id}-{version}.*`] } };
    });
    for (const t of tools) for (const tag of t.tags) if (!tags.has(tag)) tags.set(tag, { id: tag, label: tag });
    put({
      id: "rs-rich",
      kind: "project",
      name: "rs-rich",
      description: "Rich text and diagrams in the terminal. Plugins, micro packs and themes for `rich`.",
      parent: ORG,
      homepage: "https://buchochelliq-labs.github.io/rs-rich-cli/",
      repository: `${GH}rs-rich-marketplace`,
      verified: true,
      review_policy: "maintainers",
      install: "rich plugin install {id}",
      kinds: [
        { id: "wasm-plugin", label: "WASM plugin" },
        { id: "micro-pack", label: "Micro pack" },
        { id: "theme", label: "Theme" },
        { id: "crate", label: "Rust crate", install: "cargo add rs-rich-{id}" },
      ],
    }, tools);
  }

  const vocab = [...tags.values()].sort((a, b) => a.id.localeCompare(b.id));
  files.set("tags.yaml", YAML.stringify({ tags: vocab }, { lineWidth: 0 }));
  return files;
}

/** A FileSource over an in-memory file map (tests, previews). */
export function memorySource(files: Map<string, string>) {
  return {
    list: async () => [...files.keys()],
    read: async (p: string) => {
      const f = files.get(p);
      if (f === undefined) throw new Error(`no file ${p}`);
      return f;
    },
  };
}
