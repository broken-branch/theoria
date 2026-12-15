/* global document, location, history, fetch, navigator, URLSearchParams, FormData, EventSource */
// Static imports, not top-level `await import()`: the browser then runs this module, and binds every form handler
// below, before the page's load event. With awaited imports the page looked ready first, and a quick Continue fell
// through to the form's native submit, which reloaded the page instead of starting intake.
import { initSettings } from "/settings.js";
import { renderDecisionCard } from "/cards.js";
import { addPlanQuestion, refreshPlanCap, renderPlan } from "/plan.js";
import { renderActivity, renderProgress } from "/running.js";
const screens = [...document.querySelectorAll("main > section")];
const error = document.querySelector("#error");
let run;
let answers = [];
let lastProgress;
let pendingNotes = Promise.resolve();

function show(id) {
  screens.forEach((screen) => { screen.hidden = screen.id !== id; });
  document.querySelectorAll("#flow span").forEach((item) => item.classList.toggle("active", item.dataset.screen === id));
  error.textContent = "";
  if (id === "new-screen") renderInterrupted().catch((cause) => { error.textContent = cause.message; });
}

/** Runs the server found `running` when it started: their process died, and each can be resumed or discarded. */
async function renderInterrupted() {
  const response = await fetch("/api/runs/interrupted");
  const runs = await response.json();
  if (!response.ok) throw new Error(runs.error ?? `Request failed (${response.status})`);
  const list = document.querySelector("#interrupted");
  list.hidden = runs.length === 0;
  list.replaceChildren(...runs.map((interrupted) => {
    const item = document.createElement("li");
    const text = document.createElement("span");
    text.textContent = `Interrupted: ${interrupted.brief}, ${new Date(interrupted.createdAt).toLocaleString()}`;
    const resume = document.createElement("button");
    resume.type = "button";
    resume.textContent = "Resume";
    resume.addEventListener("click", async () => {
      try {
        await api(`/api/runs/${interrupted.id}/resume`, {});
        run = { id: interrupted.id };
        history.replaceState(null, "", `/?run=${encodeURIComponent(interrupted.id)}`);
        openEvents(interrupted.id);
      } catch (cause) {
        error.textContent = cause.message;
        await renderInterrupted();
      }
    });
    const discard = document.createElement("button");
    discard.type = "button";
    discard.className = "secondary";
    discard.textContent = "Discard";
    discard.addEventListener("click", async () => {
      try {
        await api(`/api/runs/${interrupted.id}/discard`, {});
        await renderInterrupted();
      } catch (cause) { error.textContent = cause.message; }
    });
    item.append(text, resume, discard);
    return item;
  }));
}

async function api(path, body) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error ?? `Request failed (${response.status})`);
  return value;
}

function openEvents(runId) {
  run = { ...(run ?? {}), id: runId };
  show("events-screen");
  const log = document.querySelector("#events");
  const source = new EventSource(`/runs/${runId}/events`);
  source.onmessage = (message) => {
    const item = JSON.parse(message.data);
    if (item.progress) {
      renderProgress(item.progress, item.controls, renderReview);
      return;
    }
    if (item.intake) {
      renderIntake(item.intake);
      return;
    }
    if (item.decisionCard) {
      renderDecisionCard(item.decisionCard, (decision) => api(`/api/runs/${run.id}/decide`, { decision }));
      return;
    }
    renderActivity(item.event);
    log.textContent += `${new Date(item.at).toLocaleTimeString()}  ${JSON.stringify(item.event)}\n`;
    log.scrollTop = log.scrollHeight;
  };
  source.onerror = () => { source.close(); };
}

function renderReport(html, container) {
  container.innerHTML = html;
  return [...container.querySelectorAll("h2, h3, h4")].map((heading, index) => {
    heading.id = `section-${index + 1}`;
    return { id: heading.id, text: heading.textContent };
  });
}

function renderReview(progress) {
  lastProgress = progress;
  const review = progress.review;
  show("review-screen");
  document.querySelector("#review-title").textContent = progress.mode === "decision" ? "Decision complete" : "Research complete";
  const sections = renderReport(progress.reportHtml ?? "", document.querySelector("#report-body"));
  document.querySelector("#report-sections").replaceChildren(...sections.map((section) => {
    const item = document.createElement("li");
    const link = document.createElement("a");
    link.href = `#${section.id}`;
    link.textContent = section.text;
    item.append(link);
    return item;
  }));
  document.querySelector("#review-claims").replaceChildren(...review.claims.map((claim) => {
    const item = document.createElement("li");
    const text = document.createElement("span");
    text.textContent = claim.text;
    const badge = document.createElement("span");
    badge.className = `badge ${claim.verification}`;
    badge.textContent = claim.priorRun ? `${claim.verification} · from run ${claim.priorRun}` : claim.verification;
    const controls = document.createElement("div");
    controls.className = "claim-controls";
    const excludeLabel = document.createElement("label");
    const exclude = document.createElement("input");
    exclude.type = "checkbox";
    exclude.checked = claim.excluded ?? false;
    excludeLabel.append(exclude, " Exclude from export");
    const noteLabel = document.createElement("label");
    noteLabel.textContent = "Note";
    const note = document.createElement("input");
    note.type = "text";
    note.value = claim.note ?? "";
    note.placeholder = "Add a note to exported research";
    noteLabel.append(note);
    const save = () => {
      Object.assign(claim, { excluded: exclude.checked, note: note.value });
      pendingNotes = pendingNotes.then(() => api(`/api/runs/${run.id}/claim-note`, {
        claimId: claim.id,
        excluded: exclude.checked,
        note: note.value,
      }));
    };
    exclude.addEventListener("change", save);
    note.addEventListener("change", save);
    controls.append(excludeLabel, noteLabel);
    item.append(text, badge, controls);
    return item;
  }));
  document.querySelector("#review-sources").replaceChildren(...review.sources.map((source) => {
    const item = document.createElement("li");
    const link = document.createElement("a");
    link.href = source;
    link.textContent = source;
    link.target = "_blank";
    link.rel = "noreferrer";
    item.append(link);
    return item;
  }));
  const open = review.openQuestions.length ? review.openQuestions : ["None"];
  document.querySelector("#review-open").replaceChildren(...open.map((question) => {
    const item = document.createElement("li");
    item.textContent = question;
    return item;
  }));
  const facts = [
    ["Stopped because", review.stopReason],
    ["Usage", `${progress.spend.inputTokens.toLocaleString()} in · ${progress.spend.outputTokens.toLocaleString()} out · $${progress.spend.costUsdEstimate.toFixed(3)} est.`],
    ["Model-call time", `${Math.round(progress.spend.elapsedMs / 1000)}s`],
  ];
  document.querySelector("#review-run").replaceChildren(...facts.flatMap(([term, value]) => {
    const dt = document.createElement("dt");
    dt.textContent = term;
    const dd = document.createElement("dd");
    dd.textContent = value;
    return [dt, dd];
  }));
}

function renderExportFormats(audience) {
  const formats = document.querySelector("#export-formats");
  formats.hidden = audience === "ai";
  const options = [["txt", "TXT"], ["markdown", "Markdown"], ["pdf", "PDF"]].map(([value, name]) => [value, audience === "both" ? `${name} + AI bundle` : name]);
  formats.querySelectorAll("label").forEach((label) => label.remove());
  options.forEach(([value, labelText], index) => {
    const label = document.createElement("label");
    const input = document.createElement("input");
    input.type = "radio";
    input.name = "format";
    input.value = value;
    input.checked = index === 0;
    label.append(input, ` ${labelText}`);
    formats.append(label);
  });
}

document.querySelector("#open-export").addEventListener("click", async () => {
  await pendingNotes;
  const audience = lastProgress.audience;
  document.querySelector(`#export-form input[value="${audience}"]`).checked = true;
  renderExportFormats(audience);
  show("export-screen");
});
document.querySelector("#back-to-review").addEventListener("click", () => renderReview(lastProgress));
document.querySelectorAll('input[name="export-audience"]').forEach((input) => {
  input.addEventListener("change", () => renderExportFormats(input.value));
});
document.querySelectorAll('input[name="delivery"]').forEach((input) => {
  input.addEventListener("change", () => { document.querySelector("#path-label").hidden = document.querySelector("#export-path").hidden = input.value === "copy"; });
});
document.querySelector("#export-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = new FormData(event.currentTarget);
  try {
    await pendingNotes;
    const result = await api(`/api/runs/${run.id}/export`, {
      audience: data.get("export-audience"),
      delivery: data.get("delivery"),
      format: data.get("format") ?? undefined,
      path: data.get("path"),
    });
    if (result.copied !== undefined) {
      await navigator.clipboard.writeText(result.copied);
      document.querySelector("#export-result").textContent = data.get("export-audience") === "human" ? "Copied to clipboard." : "Copied the JSON bundle.";
    } else {
      document.querySelector("#export-result").textContent = `Saved ${result.written.join(", ")}`;
    }
  } catch (cause) { error.textContent = cause.message; }
});

document.querySelector("#pause").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  const action = button.textContent === "Pause" ? "pause" : "resume";
  try {
    await api(`/api/runs/${run.id}/${action}`, {});
    button.textContent = action === "pause" ? "Resume" : "Pause";
  } catch (cause) { error.textContent = cause.message; }
});

document.querySelector("#stop").addEventListener("click", async () => {
  try {
    await api(`/api/runs/${run.id}/stop`, {});
    document.querySelector("#stop").disabled = true;
    document.querySelector("#stop").textContent = "Writing up after this round…";
  } catch (cause) { error.textContent = cause.message; }
});

document.querySelectorAll('input[name="mode"]').forEach((input) => {
  input.addEventListener("change", () => { document.querySelector("#stakes-row").hidden = input.value !== "decision"; });
});

document.querySelector("#brief-file").addEventListener("change", async (event) => {
  const [file] = event.target.files;
  if (file) document.querySelector("#brief").value = await file.text();
});

function renderIntake(intake) {
  run = intake;
  const saved = history.state?.runId === run.id ? history.state : undefined;
  history.replaceState(saved ?? { runId: run.id, screen: "clarify", answers: [] }, "", `/?run=${encodeURIComponent(run.id)}`);
  const questions = document.querySelector("#questions");
  questions.replaceChildren(...run.proposal.questions.map((question, index) => {
    const row = document.createElement("fieldset");
    row.className = "question";
    const legend = document.createElement("legend");
    legend.textContent = `${index + 1}. ${question.question}`;
    const other = document.createElement("input");
    other.type = "text";
    other.className = "other-answer";
    other.placeholder = "Enter another answer";
    other.hidden = true;
    const option = (value, text) => {
      const label = document.createElement("label");
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = `question-${index}`;
      radio.value = value;
      radio.addEventListener("change", () => { other.hidden = value !== ""; if (value === "") other.focus(); });
      label.append(radio, ` ${text}`);
      return label;
    };
    const choices = question.choices.map((choice) => option(choice, choice === question.default ? `${choice} (default)` : choice));
    row.dataset.default = question.default;
    row.append(legend, ...choices, option("", "Other"), other);
    takeDefault(row);
    return row;
  }));
  const criteria = document.querySelector("#criteria");
  criteria.hidden = !run.proposal.criteria?.length;
  if (run.proposal.criteria?.length) {
    criteria.className = "criteria";
    const title = document.createElement("h3");
    title.textContent = "Decision criteria";
    const hint = document.createElement("p");
    hint.textContent = "Rename, reweight, remove or add a criterion; weights run from 0 to 1.";
    const list = document.createElement("div");
    list.id = "criteria-rows";
    list.append(...run.proposal.criteria.map(criterionRow));
    const add = document.createElement("button");
    add.type = "button";
    add.className = "text-button";
    add.textContent = "+ Add criterion";
    add.addEventListener("click", () => { if (list.children.length < 8) list.append(criterionRow()); });
    criteria.replaceChildren(title, hint, list, add);
  }
  if (saved?.screen === "plan") {
    answers = saved.answers;
    renderPlan(run, treeRow);
    show("plan-screen");
  } else if (run.proposal.questions.length === 0 && criteria.hidden) {
    reviewPlan();
  } else {
    show("clarify-screen");
  }
}

document.querySelector("#new-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  const button = form.querySelector('button[type="submit"]');
  const hint = form.querySelector("#intake-hint");
  const working = form.querySelector("#intake-working");
  form.setAttribute("aria-busy", "true");
  button.disabled = true;
  button.textContent = "Working…";
  hint.hidden = true;
  working.hidden = false;
  try {
    const intake = await api("/api/runs", {
      brief: data.get("brief"),
      mode: data.get("mode"),
      audience: data.get("audience"),
      stakes: data.get("mode") === "decision" && data.get("stakes") ? "high" : "normal",
    });
    renderIntake(intake);
  } catch (cause) { error.textContent = cause.message; }
  finally {
    form.removeAttribute("aria-busy");
    button.disabled = false;
    button.textContent = "Continue";
    hint.hidden = false;
    working.hidden = true;
  }
});

document.querySelector("#defaults").addEventListener("click", () => {
  document.querySelectorAll("#questions .question").forEach(takeDefault);
  reviewPlan();
});
document.querySelector("#clarify-form").addEventListener("submit", (event) => { event.preventDefault(); reviewPlan(); });

function takeDefault(row) {
  row.querySelectorAll('input[type="radio"]').forEach((radio) => { radio.checked = radio.value === row.dataset.default; });
  row.querySelector(".other-answer").hidden = true;
}

function reviewPlan() {
  answers = [...document.querySelectorAll("#questions .question")].map((row) => {
    const choice = row.querySelector('input[type="radio"]:checked').value;
    if (choice !== "") return choice;
    return row.querySelector(".other-answer").value.trim() || row.dataset.default;
  });
  history.replaceState({ runId: run.id, screen: "plan", answers }, "", `/?run=${encodeURIComponent(run.id)}`);
  renderPlan(run, treeRow);
  show("plan-screen");
}

function criterionRow(criterion = { name: "", weight: 0.5 }) {
  const row = document.createElement("div");
  row.className = "criterion-row";
  const name = document.createElement("input");
  name.type = "text";
  name.setAttribute("aria-label", "Criterion");
  name.value = criterion.name;
  name.required = true;
  const weight = document.createElement("input");
  weight.type = "number";
  weight.setAttribute("aria-label", `${criterion.name || "Criterion"} weight`);
  weight.min = "0";
  weight.max = "1";
  weight.step = "0.05";
  weight.value = String(criterion.weight);
  weight.required = true;
  name.addEventListener("input", () => weight.setAttribute("aria-label", `${name.value || "Criterion"} weight`));
  const remove = document.createElement("button");
  remove.type = "button";
  remove.textContent = "Remove";
  remove.addEventListener("click", () => row.remove());
  row.append(name, weight, remove);
  return row;
}

function confirmedCriteria() {
  if (document.querySelector("#criteria").hidden) return undefined;
  return [...document.querySelectorAll("#criteria-rows .criterion-row")]
    .map((row) => ({ name: row.querySelector('input[type="text"]').value.trim(), weight: Number(row.querySelector('input[type="number"]').value) }))
    .filter((criterion) => criterion.name);
}

function treeRow(value = "") {
  const row = document.createElement("div");
  row.className = "tree-row";
  const input = document.createElement("input");
  input.type = "text";
  input.value = value;
  input.required = true;
  const remove = document.createElement("button");
  remove.type = "button";
  remove.textContent = "Remove";
  remove.addEventListener("click", () => { row.remove(); refreshPlanCap(); });
  row.append(input, remove);
  return row;
}

document.querySelector("#add-question").addEventListener("click", () => {
  addPlanQuestion(treeRow);
});

document.querySelector("#plan-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const tier = new FormData(event.currentTarget).get("tier");
  const tree = [...document.querySelectorAll("#tree input")].map((input) => input.value.trim()).filter(Boolean);
  try {
    await api(`/api/runs/${run.id}/confirm`, { answers, tree, tier, criteria: confirmedCriteria() });
    history.replaceState(null, "", `/?run=${encodeURIComponent(run.id)}`);
    openEvents(run.id);
  } catch (cause) { error.textContent = cause.message; }
});

const pageParams = new URLSearchParams(location.search);
const brief = pageParams.get("brief");
if (brief !== null) document.querySelector("#brief").value = brief;
const resumedRunId = pageParams.get("run");
if (resumedRunId) openEvents(resumedRunId); else show("new-screen");

initSettings(show, error);
