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
    // Visualforce: <td class="labelCol"><label>Name</label></td>
    //              <td class="dataCol"><input></td>
    var cell = el;
    for (var c = 0; c < 5 && cell; c++) {
      if (cell.tagName && String(cell.tagName).toLowerCase() === "td") {
        var prev = cell.previousElementSibling;
        if (prev && textOf(prev)) return textOf(prev);
      }
      cell = cell.parentElement;
    }
    var wrap = el.closest ? el.closest("label") : null;
    if (wrap && textOf(wrap)) return textOf(wrap);
    var sibling = el.previousElementSibling;
    if (sibling && /^(label|span|div)$/i.test(sibling.tagName || "") && textOf(sibling)) {
      return textOf(sibling);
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

  // Lightning host attributes carry identity a label snapshot loses:
  // field-name (field API name), object-api-name (form object),
  // label / alternative-text (host label), data-label (datatable
  // column). Scan the composed path innermost-first for each.
  function attrFromPath(path, name, lightningOnly) {
    for (var i = 0; i < path.length; i++) {
      var n = path[i];
      if (n && n.getAttribute) {
        if (lightningOnly && String(n.tagName || "").toLowerCase().indexOf("lightning-") !== 0) continue;
        var v = n.getAttribute(name);
        if (v) return v;
      }
    }
    return undefined;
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
    // Visualforce pages live under /apex/<page>, usually in an iframe
    // inside Lightning. Aura pages expose the $A runtime.
    var vf = location.pathname.match(/\\/apex\\/([A-Za-z0-9_]+)/);
    if (vf) { ctx.visualforcePage = vf[1]; ctx.screen = ctx.screen || "Visualforce"; }
    if (window.$A) ctx.aura = true;
    ctx.title = document.title || undefined;
    ctx.url = location.href;
    try {
      if (window.top !== window.self) ctx.frameUrl = location.href;
    } catch (e) { ctx.frameUrl = location.href; }
    return ctx;
  }

  function isInteractive(el) {
    if (!el || !el.tagName) return false;
    var tag = String(el.tagName).toLowerCase();
    var role = el.getAttribute && el.getAttribute("role");
    return ["input", "select", "textarea", "button", "a"].indexOf(tag) >= 0 ||
      ["button", "link", "combobox", "checkbox", "textbox", "radio", "switch", "option", "tab", "menuitem", "gridcell", "cell"].indexOf(role) >= 0 ||
      (el.getAttribute && el.getAttribute("data-label")) ||
      tag.indexOf("lightning-") === 0;
  }

  function isField(el) {
    if (!el || !el.tagName) return false;
    var tag = String(el.tagName).toLowerCase();
    var role = el.getAttribute && el.getAttribute("role");
    if (["input", "select", "textarea"].indexOf(tag) >= 0) return true;
    if (["combobox", "checkbox", "textbox", "radio", "switch"].indexOf(role) >= 0) return true;
    if (el.getAttribute && el.getAttribute("field-name")) return true;
    return /^lightning-(input|combobox|textarea|dual-listbox|radio-group|checkbox-group|slider|file-upload)/.test(tag);
  }

  function isButtonLike(el) {
    if (!el || !el.tagName) return false;
    var tag = String(el.tagName).toLowerCase();
    var role = el.getAttribute && el.getAttribute("role");
    return tag === "button" || tag === "a" ||
      ["button", "link", "tab", "menuitem", "option"].indexOf(role) >= 0 ||
      /^lightning-(button|tab)/.test(tag);
  }

  function ownText(el) {
    if (!el || !el.childNodes) return "";
    var out = "";
    for (var i = 0; i < el.childNodes.length; i++) {
      if (el.childNodes[i].nodeType === 3) out += el.childNodes[i].textContent;
    }
    return out.replace(/\s+/g, " ").trim();
  }

  function sendPageContext() {
    var ctx = pageContext();
    window.postMessage({ type: "orgsaathi:page-context", pageContext: ctx }, "*");
    window.dispatchEvent(new CustomEvent("orgsaathi:page-context", { detail: ctx }));
  }

  // Left-click navigation updates the panel's page context. In
  // Record mode every click on a button/link/tab/nav item is also
  // sent as a recorded navigation step.
  document.addEventListener("click", function (event) {
    setTimeout(sendPageContext, 900);
    if (!window.__orgsaathiRecordClicks) return;
    var path = event.composedPath ? event.composedPath() : [event.target];
    for (var i = 0; i < path.length; i++) {
      var el = path[i];
      if (isButtonLike(el)) {
        var label = (el.getAttribute && (el.getAttribute("aria-label") || el.getAttribute("title"))) ||
          textOf(el).slice(0, 80);
        if (!label) return;
        var detail = { label: label, pageContext: pageContext() };
        window.postMessage({ type: "orgsaathi:record-click", detail: detail }, "*");
        window.dispatchEvent(new CustomEvent("orgsaathi:record-click", { detail: detail }));
        return;
      }
      if (isField(el)) return; // field clicks are not navigation
    }
  }, true);
  sendPageContext();

  document.addEventListener("contextmenu", function (event) {
    // Our capture handler runs in the capture phase, before the
    // page's own handlers, and suppresses the native menu so a
    // right-click always means "capture this" and never looks dead.
    if (event.preventDefault) event.preventDefault();
    if (event.stopPropagation) event.stopPropagation();
    if (event.stopImmediatePropagation) event.stopImmediatePropagation();
    var path = event.composedPath ? event.composedPath() : [event.target];
    var target = null;
    var captureKind = "empty";
    for (var i = 0; i < path.length; i++) {
      if (isField(path[i])) { target = path[i]; captureKind = "field"; break; }
      if (isButtonLike(path[i])) { target = path[i]; captureKind = "button"; break; }
    }
    if (!target) {
      // Text/record: innermost element carrying its own short text.
      for (var j = 0; j < path.length; j++) {
        var el = path[j];
        if (!el || !el.tagName) continue;
        var tag = String(el.tagName).toLowerCase();
        if (["body", "html", "main"].indexOf(tag) >= 0) continue;
        var own = ownText(el);
        var all = textOf(el);
        if (own && own.length <= 200) { target = el; captureKind = "text"; break; }
        if (all && all.length <= 120 && el.children && el.children.length === 0) {
          target = el; captureKind = "text"; break;
        }
      }
    }
    if (!target) target = event.target;
    if (!target || !target.tagName) return;

    var options = [];
    if (target.options) {
      for (var j = 0; j < target.options.length; j++) options.push(target.options[j].text);
    }

    var snapshot = {
      captureKind: captureKind,
      label: captureKind === "text" ? (ownText(target) || textOf(target).slice(0, 120)) : labelFor(target),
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
      isVisualforce: /\\/apex\\//.test(location.pathname) || undefined,
      auraComponent: ancestryOf(path).filter(function (t) {
        return t.indexOf("lightning-") === 0 || t.indexOf("aura") >= 0 || t.indexOf("-") > 0;
      })[0],
      fieldNameAttribute: attrFromPath(path, "field-name"),
      objectApiNameAttribute: attrFromPath(path, "object-api-name"),
      componentLabel: attrFromPath(path, "label", true) || attrFromPath(path, "alternative-text", true),
      dataLabel: attrFromPath(path, "data-label"),
      disabled: !!target.disabled,
      readOnly: !!target.readOnly,
      options: options.length ? options : undefined
    };

    var message = { type: "${COLLECTOR_MESSAGE_TYPE}", snapshot: snapshot };
    window.postMessage(message, "*");
    window.dispatchEvent(new CustomEvent("${COLLECTOR_MESSAGE_TYPE}", { detail: snapshot }));
  }, true);
})();`;
