/* global document */

const dialog = document.querySelector("#decision-card");
dialog.addEventListener("cancel", (event) => event.preventDefault());

function optionButton(option, onAnswer) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `decision-option${option.recommended ? " recommended" : ""}`;
  const label = document.createElement("strong");
  label.textContent = option.label;
  const detail = document.createElement("span");
  detail.textContent = option.detail;
  button.append(label, detail);
  button.addEventListener("click", () => onAnswer(option));
  return button;
}

export function renderDecisionCard(card, answer) {
  const question = document.querySelector("#decision-question");
  const options = document.querySelector("#decision-options");
  const strength = document.querySelector("#decision-strength");
  const why = document.querySelector("#decision-why-row");

  const submit = async (option) => {
    dialog.close();
    try {
      await answer(option.value);
    } catch (cause) {
      document.querySelector("#error").textContent = cause.message;
      dialog.showModal();
    }
  };
  const showCard = () => {
    question.textContent = card.question;
    strength.hidden = false;
    why.hidden = false;
    strength.textContent = `Recommendation strength: ${card.strength.toLowerCase()}`;
    document.querySelector("#decision-why").textContent = card.why;
    options.replaceChildren(...card.options.map((option) => optionButton(option, (selected) => {
      if (!selected.confirmation) {
        void submit(selected);
        return;
      }
      question.textContent = selected.confirmation;
      strength.hidden = true;
      why.hidden = true;
      const yes = optionButton({ label: "Yes, run until finished", detail: "", recommended: false }, () => { void submit(selected); });
      const back = optionButton({ label: "Back", detail: "", recommended: false }, showCard);
      back.classList.add("secondary");
      options.replaceChildren(yes, back);
    })));
  };

  showCard();
  if (!dialog.open) dialog.showModal();
}
