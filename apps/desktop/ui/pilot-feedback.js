"use strict";
// Feedback is created only on the operator's request. The main process constructs
// the payload; the text displayed here is the exact text approved for saving.
(() => {
  const CATEGORIES = Object.freeze(["usability", "import", "validation", "reporting", "performance", "other"]);
  function create({ container, trigger, api, t }) {
    let visible = false, generation = 0, token = null, busy = false;
    const el = (tag, className = "") => {
      const node = document.createElement(tag);
      if (className) node.className = className;
      return node;
    };
    const panel = el("section", "pilot-feedback panel");
    panel.setAttribute("aria-labelledby", "pilot-feedback-title");
    panel.hidden = true;
    const title = el("h2"); title.id = "pilot-feedback-title"; title.tabIndex = -1;
    const help = el("p", "pilot-feedback-help");
    const form = el("form"); form.noValidate = true;
    const field = (name, tag) => {
      const label = el("label", "pilot-feedback-field"), caption = el("span"), control = el(tag);
      control.name = name; control.id = "pilot-feedback-" + name;
      label.htmlFor = control.id; label.append(caption, control); form.append(label);
      return { caption, control };
    };
    const category = field("category", "select");
    const options = CATEGORIES.map(value => {
      const option = el("option"); option.value = value; category.control.append(option); return option;
    });
    const description = field("description", "textarea"), steps = field("steps", "textarea"), expected = field("expected", "textarea");
    description.control.required = true; description.control.maxLength = 500;
    steps.control.maxLength = 2000; expected.control.maxLength = 2000;
    const approval = field("diagnosticsApproved", "input"); approval.control.type = "checkbox";
    const controls = el("div", "pilot-feedback-actions");
    const previewButton = el("button", "btn primary"); previewButton.type = "submit";
    const closeButton = el("button", "btn ghost"); closeButton.type = "button";
    controls.append(previewButton, closeButton); form.append(controls);
    const status = el("p", "pilot-feedback-status"); status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite");
    const review = el("section", "pilot-feedback-review"); review.hidden = true;
    review.setAttribute("aria-labelledby", "pilot-feedback-preview-title");
    const reviewTitle = el("h3"); reviewTitle.id = "pilot-feedback-preview-title"; reviewTitle.tabIndex = -1;
    const reviewHelp = el("p"), payload = el("pre", "pilot-feedback-payload");
    payload.tabIndex = 0;
    const confirm = el("button", "btn primary"); confirm.type = "button";
    const cancel = el("button", "btn secondary"); cancel.type = "button";
    const reviewActions = el("div", "pilot-feedback-actions"); reviewActions.append(confirm, cancel);
    review.append(reviewTitle, reviewHelp, payload, reviewActions);
    panel.append(title, help, form, status, review); container.append(panel);

    function sync() {
      trigger.textContent = t("pilotFeedback.open"); trigger.setAttribute("aria-expanded", String(visible));
      title.textContent = t("pilotFeedback.title"); help.textContent = t("pilotFeedback.help");
      category.caption.textContent = t("pilotFeedback.category");
      for (let i = 0; i < options.length; i++) options[i].textContent = t("pilotFeedback.category." + CATEGORIES[i]);
      description.caption.textContent = t("pilotFeedback.description"); steps.caption.textContent = t("pilotFeedback.steps");
      expected.caption.textContent = t("pilotFeedback.expected"); approval.caption.textContent = t("pilotFeedback.diagnostics");
      previewButton.textContent = t("pilotFeedback.preview"); closeButton.textContent = t("pilotFeedback.close");
      reviewTitle.textContent = t("pilotFeedback.reviewTitle"); reviewHelp.textContent = t("pilotFeedback.reviewHelp");
      confirm.textContent = t("pilotFeedback.confirm"); cancel.textContent = t("pilotFeedback.edit");
      previewButton.disabled = busy; confirm.disabled = busy || !token; cancel.disabled = busy;
      panel.hidden = !visible;
    }
    function invalidate() {
      generation++; token = null; payload.textContent = ""; review.hidden = true; status.textContent = "";
    }
    function show() {
      visible = true; invalidate(); sync(); title.focus();
    }
    function close() {
      visible = false; invalidate(); sync(); trigger.focus();
    }
    function message(error) {
      const code = String(error?.message || "");
      const allowed = ["feedback.invalidRequest", "feedback.sensitiveText", "feedback.expired", "feedback.protectedDestination"];
      // Electron prefixes rejected invoke errors with the channel name. Match only
      // a known complete code at the end; never display the original message.
      const known = allowed.find(value => code === value || code.endsWith(": " + value));
      return t(known ? "pilotFeedback.error." + known.slice(9) : "pilotFeedback.error.generic");
    }
    trigger.addEventListener("click", show); closeButton.addEventListener("click", close);
    form.addEventListener("input", invalidate); form.addEventListener("change", invalidate);
    cancel.addEventListener("click", () => { invalidate(); sync(); description.control.focus(); });
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (!visible || busy) return;
      invalidate(); const requestGeneration = generation;
      busy = true; sync();
      try {
        const result = await api.previewFeedback({ category: category.control.value, description: description.control.value,
          steps: steps.control.value, expected: expected.control.value, diagnosticsApproved: approval.control.checked === true });
        if (!visible || generation !== requestGeneration) return;
        if (!result || typeof result.token !== "string" || typeof result.preview !== "string") throw new Error("feedback.invalidRequest");
        token = result.token; payload.textContent = result.preview; review.hidden = false; reviewTitle.focus();
      } catch (error) {
        if (visible && generation === requestGeneration) status.textContent = message(error);
      } finally { busy = false; sync(); }
    });
    confirm.addEventListener("click", async () => {
      if (!visible || busy || !token) return;
      const approvedToken = token, requestGeneration = generation;
      token = null; busy = true; sync();
      try {
        const result = await api.saveFeedback(approvedToken, true);
        if (!visible || generation !== requestGeneration) return;
        payload.textContent = ""; review.hidden = true;
        status.textContent = t(result?.success === true ? "pilotFeedback.saved" : "pilotFeedback.cancelled");
      } catch (error) {
        if (visible && generation === requestGeneration) {
          payload.textContent = ""; review.hidden = true; status.textContent = message(error);
        }
      } finally { busy = false; sync(); }
    });
    sync();
    return Object.freeze({ sync, show, close });
  }
  window.PilotFeedback = Object.freeze({ create, CATEGORIES });
})();
