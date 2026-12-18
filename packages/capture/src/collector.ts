export const COLLECTOR_MESSAGE_TYPE = "orgsaathi:capture";

/**
 * Browser-side collector, injected into the embedded browser by the
 * desktop app preload. On right-click it walks the composed path
 * (piercing shadow roots), snapshots the interactive element, and
 * posts it to the host via window.postMessage and a CustomEvent.
 * Kept as a string so the desktop app can inject it verbatim and so
 * its shape can be unit-tested without a live DOM.
 */
export const COLLECTOR_SCRIPT = `(() => {
  if (window.__orgsaathiCollectorInstalled) return;
  window.__orgsaathiCollectorInstalled = true;

  function textOf(el) {
    return el && el.textContent ? el.textContent.replace(/\\s+/g, " ").trim() : "";
  }

  function labelFor(el) {
    if (!el) return "";
    var aria = el.getAttribute && el.getAttribute("aria-label");
    if (aria) return aria.trim();
    if (el.id) {
      var root = el.getRootNode ? el.getRootNode() : document;
      var lab = root.querySelector && root.querySelector('label[for="' + el.id + '"]');
      if (lab) return textOf(lab);
    }
    var node = el;
    for (var i = 0; i < 6 && node; i++) {
      var host = node.host || node;
      var inner = host.querySelector && host.querySelector("label, .slds-form-element__label, legend");
      if (inner && textOf(inner)) return textOf(inner);
      node = host.parentNode && host.parentNode.host ? host.parentNode.host : host.parentElement;
    }
    return el.getAttribute && (el.getAttribute("placeholder") || el.getAttribute("title") || "") || "";
  }

  function ancestryOf(path) {
    var names = [];
    for (var i = 0; i < path.length && names.length < 12; i++) {
      var n = path[i];
      if (n && n.tagName) names.push(String(n.tagName).toLowerCase());
    }
    return names;
  }

  function pageContext() {
    var ctx = {};
    var m = location.pathname.match(/\\/lightning\\/o\\/([A-Za-z0-9_]+)\\/([^/]+)(?:\\/([^/]+))?/);
    if (m) {
      ctx.objectApiName = m[1];
      if (m[2] === "new") ctx.screen = "New";
      else if (m[3] === "view") { ctx.screen = "Record Detail"; ctx.recordId = m[2]; }
      else if (m[3] === "edit") { ctx.screen = "Edit"; ctx.recordId = m[2]; }
      else ctx.screen = m[2];
    }
    var modal = document.querySelector(".slds-modal__header h1, .slds-modal__header h2, [role='dialog'] h1, [role='dialog'] h2");
    if (modal) ctx.modalTitle = textOf(modal);
    return ctx;
  }

  function isInteractive(el) {
    if (!el || !el.tagName) return false;
    var tag = String(el.tagName).toLowerCase();
    var role = el.getAttribute && el.getAttribute("role");
    return ["input", "select", "textarea", "button", "a"].indexOf(tag) >= 0 ||
      ["button", "link", "combobox", "checkbox", "textbox", "radio", "switch"].indexOf(role) >= 0 ||
      tag.indexOf("lightning-") === 0;
  }

  document.addEventListener("contextmenu", function (event) {
    var path = event.composedPath ? event.composedPath() : [event.target];
    var target = null;
    for (var i = 0; i < path.length; i++) {
      if (isInteractive(path[i])) { target = path[i]; break; }
    }
    if (!target) target = event.target;
    if (!target || !target.tagName) return;

    var options = [];
    if (target.options) {
      for (var j = 0; j < target.options.length; j++) options.push(target.options[j].text);
    }

    var snapshot = {
      label: labelFor(target),
      ariaLabel: target.getAttribute ? target.getAttribute("aria-label") || undefined : undefined,
      role: target.getAttribute ? target.getAttribute("role") || undefined : undefined,
      tagName: String(target.tagName).toLowerCase(),
      inputType: target.type || undefined,
      value: target.value != null ? String(target.value) : undefined,
      text: textOf(target).slice(0, 120) || undefined,
      nameAttribute: target.getAttribute ? target.getAttribute("name") || undefined : undefined,
      placeholder: target.getAttribute ? target.getAttribute("placeholder") || undefined : undefined,
      componentAncestry: ancestryOf(path),
      pageContext: pageContext(),
      disabled: !!target.disabled,
      readOnly: !!target.readOnly,
      options: options.length ? options : undefined
    };

    var message = { type: "${COLLECTOR_MESSAGE_TYPE}", snapshot: snapshot };
    window.postMessage(message, "*");
    window.dispatchEvent(new CustomEvent("${COLLECTOR_MESSAGE_TYPE}", { detail: snapshot }));
  }, true);
})();`;
