/* global document, setInterval, URL */
let lastProgress;
let snapshotAt = 0;
// A failed call ends the run without a done snapshot, so it is what stops the clock.
let stoppedAt;
const openCalls = new Map();

const roleName = (role) => role[0].toUpperCase() + role.slice(1);

function renderSpend() {
  if (!lastProgress) return;
  const spend = lastProgress.spend;
  document.querySelector("#tokens").textContent = spend.tokenCeiling === 0
    ? "no limit"
    : `${spend.tokens.toLocaleString()} / ${spend.tokenCeiling.toLocaleString()} tokens`;
  const tickingMs = lastProgress.done ? spend.elapsedMs : spend.elapsedMs + (stoppedAt ?? Date.now()) - snapshotAt;
  document.querySelector("#cost").textContent = `$${spend.costUsdEstimate.toFixed(3)} · ${Math.round(tickingMs / 1000)}s`;
  const bar = document.querySelector("#spend-bar");
  bar.hidden = spend.tokenCeiling === 0;
  if (!bar.hidden) {
    bar.max = spend.tokenCeiling;
    bar.value = spend.tokens;
  }
}

setInterval(renderSpend, 1_000);

export function renderActivity(event) {
  const now = document.querySelector("#run-now");
  if (event.type === "call.started") {
    const sameRole = [...openCalls.values()].filter((call) => call.role === event.role);
    const ordinal = sameRole.length === 0 ? 1 : Math.max(...sameRole.map((call) => call.ordinal)) + 1;
    openCalls.set(event.callId, { role: event.role, ordinal });
    now.textContent = `Now: ${roleName(event.role)}${ordinal > 1 ? ` ${ordinal}` : ""} working…`;
  } else if (event.type === "call.tool") {
    if (event.tool === "WebSearch") {
      now.textContent = event.detail ? `Now: Searching: ${event.detail}` : "Now: Searching…";
    } else if (event.tool === "WebFetch") {
      // The detail is a URL when the provider had one; anything else is shown as it came.
      const host = URL.canParse(event.detail) ? new URL(event.detail).host : event.detail;
      now.textContent = host ? `Now: Fetching: ${host}` : "Now: Fetching…";
    }
  } else if (event.type === "call.finished" || event.type === "call.failed") {
    openCalls.delete(event.callId);
    if (event.type === "call.failed") stoppedAt = Date.now();
  }
}

export function renderProgress(progress, controls, renderReview) {
  lastProgress = progress;
  snapshotAt = Date.now();
  const stage = progress.stage === "research" ? `Research round ${progress.round}` : progress.stage[0].toUpperCase() + progress.stage.slice(1);
  const complete = progress.mode === "decision" ? "Decision complete" : "Research complete";
  document.querySelector("#run-stage").textContent = progress.done ? complete : stage;
  renderSpend();
  document.querySelector("#claims").textContent = `${progress.claims} claim${progress.claims === 1 ? "" : "s"}`;
  document.querySelector("#novelty").textContent = progress.novelty.length
    ? progress.novelty.map((round) => `Round ${round.round}: ${Math.round(round.value * 100)}% novel`).join(" · ")
    : "No rounds completed";
  const questions = document.querySelector("#question-progress");
  questions.replaceChildren(...progress.questions.map((question) => {
    const row = document.createElement("li");
    if (question.sufficient) row.className = "sufficient";
    const state = document.createElement("span");
    state.className = "state";
    state.textContent = question.sufficient ? "Sufficient" : "Open";
    const text = document.createElement("span");
    text.textContent = question.question;
    row.append(state, text);
    if (question.claims !== undefined) {
      const claims = document.createElement("span");
      claims.textContent = `${question.claims} claim${question.claims === 1 ? "" : "s"}`;
      if (question.known) claims.textContent += ` · ${question.known.claims} known from run ${question.known.run}`;
      row.append(claims);
    }
    return row;
  }));
  document.querySelector("#run-actions").hidden = progress.stage === "decision" || progress.stage === "verify" || progress.stage === "critic" || progress.stage === "write" || progress.done;
  if (controls) {
    document.querySelector("#pause").textContent = controls.paused ? "Resume" : "Pause";
    document.querySelector("#pause").disabled = controls.stopped;
    document.querySelector("#stop").disabled = controls.stopped;
    document.querySelector("#stop").textContent = controls.stopped ? "Writing up after this round…" : "Stop and write up what we have";
  }
  if (progress.done) {
    document.querySelector("#run-now").textContent = "";
    renderReview(progress);
  }
}
