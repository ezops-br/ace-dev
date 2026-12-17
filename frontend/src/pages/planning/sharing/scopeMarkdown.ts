import type { Plan, PlanTask } from "../../../api";

export type SavedTaskScope = Pick<Plan, "phases" | "revision" | "tasks">;
export type SavedPlanScope = SavedTaskScope & Pick<Plan, "id" | "projectId" | "title" | "brief" | "overview" | "assumptions" | "status" | "visibility">;

const markdown = (blocks: string[]) => `${blocks.join("\n\n")}\n`;

function taskBlocks(task: PlanTask, titles: ReadonlyMap<string, string>, heading: string) {
  const metadata = [`Task ID \`${task.key}\``];
  const prerequisites = (task.dependsOn ?? []).flatMap((key) => {
    const title = titles.get(key);
    if (key === task.key || title === undefined) return [];
    const label = title.replace(/\s*[\r\n]+\s*/g, " ");
    return [`${label} (\`${key}\`)`];
  });
  if (prerequisites.length) metadata.push(`Depends on ${prerequisites.join(", ")}`);

  return [`${heading} ${task.title}`, metadata.join("  \n"), ...(task.description ? [task.description] : [])];
}

/** Export the saved scope fields. Conversation history and proposals are outside this input. */
export function planMarkdown(plan: SavedPlanScope): string {
  const phases = plan.phases ?? [];
  const titles = new Map(plan.tasks.map((task) => [task.key, task.title]));
  const blocks = [
    `# ${plan.title}`,
    `Revision ${plan.revision} · ${plan.status === "published" ? "Published" : "Draft"} · ${plan.visibility === "project" ? "Project scope" : "Private scope"}`,
  ];
  if (plan.brief) blocks.push("## Brief", plan.brief);
  if (plan.overview && plan.overview !== plan.brief) blocks.push("## Overview", plan.overview);
  if (plan.assumptions.length) {
    blocks.push("## Assumptions", plan.assumptions.map((line) => `- ${line.replaceAll("\n", "\n  ")}`).join("\n"));
  }

  blocks.push(`## Tasks (${plan.tasks.length})`);
  if (!plan.tasks.length) blocks.push("No tasks yet.");

  for (const phase of phases) {
    blocks.push(`### ${phase.label}`, `Phase ID \`${phase.id}\``);
    for (const task of plan.tasks.filter((one) => one.phaseId === phase.id)) {
      blocks.push(...taskBlocks(task, titles, "####"));
    }
  }
  const phaseIds = new Set(phases.map((phase) => phase.id));
  const unphased = plan.tasks.filter((task) => !task.phaseId || !phaseIds.has(task.phaseId));
  if (phases.length && unphased.length) blocks.push("### Unphased");
  for (const task of unphased) blocks.push(...taskBlocks(task, titles, phases.length ? "####" : "###"));
  return markdown(blocks);
}

/** A task export includes its own phase and prerequisite references. */
export function taskMarkdown(plan: SavedTaskScope, task: PlanTask): string {
  const phase = plan.phases?.find((one) => one.id === task.phaseId);
  const titles = new Map(plan.tasks.map((one) => [one.key, one.title]));
  const [heading, metadata, ...description] = taskBlocks(task, titles, "#");
  const facts = [`Revision ${plan.revision}`, metadata];
  if (phase) facts.push(`Phase ${phase.label} (\`${phase.id}\`)`);
  return markdown([heading, facts.join("  \n"), ...description]);
}

export function markdownFilename(title: string, revision: number, fallback: "plan" | "task"): string {
  const words = title.match(/[\p{L}\p{N}]+/gu)?.join("-").toLowerCase() ?? "";
  const name = Array.from(words).slice(0, 72).join("").replace(/-$/, "");
  return `${name || fallback}-revision-${revision}.md`;
}
