#!/usr/bin/env node
// Uso:
//   node scripts/checkit.js modulos [--staged | <commit> | <rango>]  línea "Modules:" del commit
//   node scripts/checkit.js resumen [<desde>]                        qué cambió desde el último tag
//   node scripts/checkit.js changelog <version> [<desde>]            borrador de sección de CHANGELOG
//   node scripts/checkit.js check <archivo>                          valida un mensaje (hook commit-msg)
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const git = (...args) =>
  execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

// Los submódulos de catalog, _frozen y _beta se reportan con su padre porque
// "catalog" a secas no dice qué se tocó.
const NESTED = new Set(["catalog", "_frozen", "_beta"]);

function moduleOf(path) {
  const p = path.split("/");
  if (p[0] === "modules" && p.length > 2) {
    return NESTED.has(p[1]) && p.length > 3 ? `${p[1]}/${p[2]}` : p[1];
  }
  if (p[0] === "shared" && p.length > 2) return `shared/${p[1]}`;
  if (p[0] === "prisma") {
    if (p[1] === "schema.prisma" || p[1] === "migrations") return "prisma/schema";
    if (p.length > 2 && p[1] !== "lib") return `seed:${p[1]}`;
    return "prisma/scripts";
  }
  if (["tests", "docs", "scripts"].includes(p[0])) return p[0];
  return "raíz";
}

const LAST = ["tests", "docs", "scripts", "raíz"];
function sortModules(mods) {
  const rank = (m) => (LAST.includes(m) ? 100 + LAST.indexOf(m) : 0);
  return [...new Set(mods)].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

function filesOf(target) {
  const out =
    target === "--staged"
      ? git("diff", "--cached", "--name-only")
      : target.includes("..")
        ? git("diff", "--name-only", target)
        : git("show", "--name-only", "--format=", target);
  return out ? out.split("\n") : [];
}

function lastTag() {
  try {
    return git("describe", "--tags", "--abbrev=0");
  } catch {
    return null;
  }
}

// git solo reconoce claves de trailer ASCII: por eso Modules/Task/API y no "Módulos".
const SEP = "\x1f";
function commits(since) {
  const fmt = [
    "%h",
    "%ad",
    "%s",
    "%(trailers:key=Modules,valueonly,separator=%x2C)",
    "%(trailers:key=API,valueonly,separator=%x3B)",
    "%(trailers:key=Task,valueonly,separator=%x2C)",
  ].join(SEP);
  const args = ["log", "--date=short", `--format=${fmt}${SEP}%x1e`];
  args.push(...(since ? [`${since}..HEAD`] : ["-15", "HEAD"]));
  return git(...args)
    .split("\x1e")
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => {
      const [hash, date, subject, mods, api, task] = r.split(SEP).map((s) => s.trim());
      const m = subject.match(/^(\w+)(\(([^)]+)\))?!?:\s*(.*)$/);
      return {
        hash,
        date,
        subject,
        type: m ? m[1] : "otros",
        title: m ? m[4] : subject,
        // Los commits anteriores al formato no tienen trailer: se deducen de los archivos.
        modules: mods
          ? mods.split(",").map((s) => s.trim()).filter(Boolean)
          : sortModules(filesOf(hash).map(moduleOf)),
        legacy: !mods,
        api: api || null,
        task: task || null,
      };
    });
}

// Un refactor que toca 25 módulos no dice nada listándolos todos.
const short = (mods) => (mods.length > 6 ? `${mods.slice(0, 5).join(", ")} +${mods.length - 5}` : mods.join(", "));

const changesApi = (c) => c.api && !/^sin cambios/i.test(c.api);

function resumen(since) {
  const from = since ?? lastTag();
  const list = commits(from);
  console.log(from ? `Desde ${from}: ${list.length} commits` : `Sin tags todavía: últimos ${list.length} commits`);
  console.log();
  for (const c of list) {
    const extra = [c.task, changesApi(c) ? `API: ${c.api}` : null].filter(Boolean).join(" · ");
    console.log(`${c.hash} ${c.date} ${c.subject}`);
    console.log(`        [${short(c.modules)}]${c.legacy ? " (deducido)" : ""}${extra ? `  ${extra}` : ""}`);
  }
  const count = {};
  for (const c of list) for (const m of c.modules) count[m] = (count[m] ?? 0) + 1;
  console.log();
  console.log(
    "Por módulo:",
    Object.entries(count)
      .sort((a, b) => b[1] - a[1])
      .map(([m, n]) => `${m} ${n}`)
      .join(", ")
  );
  const api = list.filter(changesApi);
  if (api.length) console.log(`Cambios de API para el front: ${api.map((c) => c.hash).join(", ")}`);
}

const SECTIONS = [
  ["feat", "Agregado"],
  ["fix", "Arreglado"],
  ["refactor", "Cambiado"],
  ["perf", "Cambiado"],
  ["docs", "Documentación"],
  ["test", "Tests"],
  ["build", "Infraestructura"],
  ["ci", "Infraestructura"],
];

function changelog(version, since) {
  const list = commits(since ?? lastTag());
  const out = [`## [${version}] — ${new Date().toISOString().slice(0, 10)}`, ""];
  const api = list.filter(changesApi);
  if (api.length) {
    out.push("### Cambios de API", "");
    for (const c of api) out.push(`- ${c.api} (${c.hash})`);
    out.push("");
  }
  const groups = new Map();
  for (const c of list) {
    const name = SECTIONS.find(([t]) => t === c.type)?.[1] ?? "Otros";
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(c);
  }
  for (const name of [...new Set(SECTIONS.map(([, n]) => n)), "Otros"]) {
    if (!groups.has(name)) continue;
    out.push(`### ${name}`, "");
    for (const c of groups.get(name)) out.push(`- **${short(c.modules)}**: ${c.title} (${c.hash})`);
    out.push("");
  }
  console.log(out.join("\n"));
}

const TYPES = ["feat", "fix", "refactor", "perf", "docs", "test", "build", "ci", "chore"];
const NEEDS_BODY = new Set(["feat", "fix", "refactor", "perf"]);
const TITLE = new RegExp(String.raw`^(${TYPES.join("|")})(\([^)]+\))?(!)?: \S`);
// Los que arma git solo (merge, revert, autosquash) no se escriben a mano.
const AUTOMATIC = /^(Merge |Revert |fixup! |squash! |amend! )/;
const EXAMPLE = `Formato esperado:

  fix(orders): lo que cambia, en minúscula y sin punto

  Por qué se hizo (obligatorio en feat, fix, refactor y perf).

  Modules: orders, tests
  Task: AUDIT #15
  API: sin cambios
  Co-Authored-By: ...

Los trailers van juntos en el último párrafo. Detalle: skill checkit.`;

function cleanMessage(raw) {
  const lines = [];
  for (const line of raw.replace(/\r\n/g, "\n").split("\n")) {
    if (/^# -+ >8 -+$/.test(line)) break;
    if (!line.startsWith("#")) lines.push(line.trimEnd());
  }
  return lines.join("\n").trim();
}

function parseTrailers(message) {
  const out = execFileSync("git", ["interpret-trailers", "--parse"], {
    input: `${message}\n`,
    encoding: "utf8",
  });
  const trailers = {};
  for (const line of out.split("\n")) {
    const i = line.indexOf(":");
    if (i > 0) (trailers[line.slice(0, i).trim()] ??= []).push(line.slice(i + 1).trim());
  }
  return trailers;
}

function stagedModules() {
  try {
    return sortModules(filesOf("--staged").map(moduleOf));
  } catch {
    return [];
  }
}

function check(file) {
  const message = cleanMessage(readFileSync(file, "utf8"));
  if (!message || AUTOMATIC.test(message)) return;

  const errors = [];
  const [title, ...rest] = message.split("\n");
  const m = title.match(TITLE);
  if (!m) errors.push(`El título tiene que ser "<tipo>(<módulo>): ..." con tipo ${TYPES.join(", ")}.`);
  if (title.length > 100) errors.push(`El título tiene ${title.length} caracteres (máximo 100).`);
  if (title.endsWith(".")) errors.push("El título no lleva punto final.");

  const trailers = parseTrailers(message);
  const hasTrailers = Object.keys(trailers).length > 0;
  for (const key of ["Modules", "API"]) {
    if (trailers[key]?.some(Boolean)) continue;
    const written = new RegExp(`^${key}:`, "m").test(message);
    errors.push(
      written
        ? `${key}: está escrito pero git no lo lee como trailer: los trailers van juntos en el último párrafo, sin líneas en blanco entre ellos.`
        : `Falta el trailer ${key}:.`
    );
  }
  if (m?.[3] && /^sin cambios/i.test(trailers.API?.[0] ?? "")) {
    errors.push('El título tiene "!" (rompe la API) pero API: dice "sin cambios".');
  }

  const paragraphs = rest
    .join("\n")
    .split(/\n\s*\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (hasTrailers) paragraphs.pop();
  if (m && NEEDS_BODY.has(m[1]) && !paragraphs.length) {
    errors.push(`Un ${m[1]} lleva cuerpo con el porqué entre el título y los trailers.`);
  }

  if (errors.length) {
    console.error(
      ["Commit rechazado por el formato de checkit:", ...errors.map((e) => `  - ${e}`), "", EXAMPLE].join("\n")
    );
    process.exit(1);
  }

  const declared = new Set((trailers.Modules ?? []).flatMap((v) => v.split(",")).map((s) => s.trim()));
  const missing = stagedModules().filter((mod) => !declared.has(mod));
  if (missing.length) console.error(`Aviso: en stage hay cambios de ${missing.join(", ")} que no figuran en Modules:.`);
}

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === "modulos") {
  const files = filesOf(rest[0] ?? "--staged");
  if (!files.length) {
    console.error("No hay archivos: ¿nada en stage?");
    process.exit(1);
  }
  console.log(`Modules: ${sortModules(files.map(moduleOf)).join(", ")}`);
} else if (cmd === "resumen") {
  resumen(rest[0]);
} else if (cmd === "changelog" && rest[0]) {
  changelog(rest[0], rest[1]);
} else if (cmd === "check" && rest[0]) {
  check(rest[0]);
} else {
  console.error("Uso: checkit.js modulos [--staged|<commit>|<rango>] | resumen [<desde>] | changelog <version> [<desde>] | check <archivo>");
  process.exit(1);
}
