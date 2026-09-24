/* global document */

export function refreshPlanCap() {
  const tier = document.querySelector("#tiers input[name=\"tier\"]:checked");
  const add = document.querySelector("#add-question");
  if (!tier || !add) return;
  const cap = Number(tier.dataset.subQuestions);
  add.disabled = document.querySelector("#tree").children.length >= cap;
}

export function renderPlan(run, treeRow) {
  const tree = document.querySelector("#tree");
  tree.replaceChildren(...run.proposal.tree.map(treeRow));
  const tiers = document.querySelector("#tiers");
  tiers.querySelectorAll("label").forEach((label) => label.remove());
  Object.entries(run.tiers).forEach(([tier, estimate]) => {
    const label = document.createElement("label");
    label.className = "tier";
    const input = document.createElement("input");
    input.type = "radio";
    input.name = "tier";
    input.value = tier;
    input.dataset.subQuestions = String(estimate.subQuestions);
    input.checked = tier === run.proposal.tier;
    input.addEventListener("change", refreshPlanCap);
    const detail = document.createElement("span");
    detail.textContent = `${estimate.calls} model calls · ${estimate.time} · up to ${estimate.subQuestions} sub-questions`;
    label.append(input, ` ${tier[0].toUpperCase()}${tier.slice(1)}`, detail);
    tiers.append(label);
  });
  refreshPlanCap();
}

export function addPlanQuestion(treeRow) {
  const tree = document.querySelector("#tree");
  const tier = document.querySelector("#tiers input[name=\"tier\"]:checked");
  if (!tier || tree.children.length >= Number(tier.dataset.subQuestions)) return;
  tree.append(treeRow());
  refreshPlanCap();
}
