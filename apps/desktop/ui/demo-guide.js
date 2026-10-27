"use strict";
// An optional, presentation-only tour. It never reads or writes application data.
(() => {
  const STEPS = Object.freeze([
    Object.freeze({ key: "overview", view: "overview" }),
    Object.freeze({ key: "files", view: "imports" }),
    Object.freeze({ key: "findings", view: "imports" }),
    Object.freeze({ key: "mapping", view: "imports" }),
    Object.freeze({ key: "monitoring", view: "monitoring" }),
    Object.freeze({ key: "issues", view: "issues" }),
    Object.freeze({ key: "readiness", view: "readiness" }),
    Object.freeze({ key: "reports", view: "reports" }),
    Object.freeze({ key: "evidence", view: "audit" }),
  ]);

  /** The host supplies the current demo status and ordinary screen navigation. */
  function create({ container, trigger, t, isDemo, navigate }) {
    let open = false, index = 0;
    const element = (tag, className) => {
      const node = document.createElement(tag);
      if (className) node.className = className;
      return node;
    };
    const panel = element("section", "demo-guide");
    panel.setAttribute("aria-labelledby", "demo-guide-title");
    const heading = element("h2", "demo-guide-title");
    heading.id = "demo-guide-title";
    heading.tabIndex = -1;
    const progress = element("p", "demo-guide-progress");
    const body = element("p", "demo-guide-body");
    body.setAttribute("aria-live", "polite");
    body.setAttribute("aria-atomic", "true");
    const actions = element("div", "demo-guide-actions");
    const button = (action, className) => {
      const node = element("button", className);
      node.type = "button";
      node.dataset.guideAction = action;
      actions.append(node);
      return node;
    };
    const back = button("back", "btn secondary"), next = button("next", "btn secondary"),
      go = button("go", "btn primary"), close = button("close", "btn ghost");
    panel.append(progress, heading, body, actions);
    container.append(panel);

    function sync() {
      const allowed = isDemo() === true;
      if (!allowed) open = false;
      trigger.hidden = !allowed;
      panel.hidden = !allowed || !open;
      trigger.textContent = t("guide.start");
      trigger.setAttribute("aria-expanded", String(allowed && open));
      if (panel.hidden) return;
      const step = STEPS[index];
      progress.textContent = t("guide.progress", { n: index + 1, total: STEPS.length });
      heading.textContent = t("guide." + step.key + ".title");
      body.textContent = t("guide." + step.key + ".body");
      back.textContent = t("guide.back");
      back.disabled = index === 0;
      next.textContent = t(index === STEPS.length - 1 ? "guide.finish" : "guide.skip");
      go.textContent = t("guide.openScreen");
      close.textContent = t("guide.close");
    }
    function show() {
      if (isDemo() !== true) { sync(); return false; }
      index = 0;
      open = true;
      sync();
      heading.focus();
      return true;
    }
    function dismiss() {
      open = false;
      sync();
      if (isDemo() === true) trigger.focus();
    }
    trigger.addEventListener("click", show);
    actions.addEventListener("click", event => {
      const target = event.target.closest("[data-guide-action]");
      if (!target || !actions.contains(target) || !open || isDemo() !== true) return;
      switch (target.dataset.guideAction) {
        case "back":
          index = Math.max(0, index - 1);
          sync();
          heading.focus();
          break;
        case "next":
          if (index === STEPS.length - 1) dismiss();
          else { index++; sync(); heading.focus(); }
          break;
        case "go": navigate(STEPS[index].view); break;
        case "close": dismiss(); break;
      }
    });
    sync();
    return Object.freeze({ sync, show, close: dismiss });
  }
  window.DemoGuide = Object.freeze({ STEPS, create });
})();
