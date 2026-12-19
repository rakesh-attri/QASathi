import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import {
  chromium,
  firefox,
  webkit,
  type Browser,
  type BrowserContext,
  type BrowserType,
  type Frame,
  type Locator,
  type Page,
} from "playwright";
import type {
  AssertFieldStep,
  ClickStep,
  ScreenStep,
  SetFieldStep,
  UiActionResult,
  UiDriver,
} from "@orgsaathi/runner";
import { labelCandidates } from "./labels.js";

/** Browser engines the driver can launch through Playwright. */
export type BrowserEngine = "chromium" | "firefox" | "webkit";

/**
 * Branded Chromium channels installed on the machine. Only valid with
 * the chromium engine; Firefox and WebKit have no channel concept.
 */
export type BrowserChannel = "chrome" | "msedge";

export const BROWSER_ENGINES: readonly BrowserEngine[] = [
  "chromium",
  "firefox",
  "webkit",
];

export const BROWSER_CHANNELS: readonly BrowserChannel[] = ["chrome", "msedge"];

/**
 * Resolve and validate the browser engine/channel from options and the
 * ORGSAATHI_BROWSER / ORGSAATHI_BROWSER_CHANNEL environment variables.
 * Explicit options win over the environment. Throws a plain-language
 * error for unknown values or a channel combined with Firefox/WebKit,
 * instead of silently launching a different browser than requested.
 */
export function resolveBrowserSelection(options: {
  browser?: string;
  channel?: string;
}): { engine: BrowserEngine; channel?: BrowserChannel; explicit: boolean } {
  const rawEngine = options.browser ?? process.env.ORGSAATHI_BROWSER;
  const rawChannel = options.channel ?? process.env.ORGSAATHI_BROWSER_CHANNEL;
  const engine = (rawEngine ?? "chromium").toLowerCase() as BrowserEngine;
  if (!BROWSER_ENGINES.includes(engine)) {
    throw new Error(
      `Unknown browser "${rawEngine}". Use one of: ${BROWSER_ENGINES.join(", ")} ` +
        `(driver option "browser" or ORGSAATHI_BROWSER).`,
    );
  }
  let channel: BrowserChannel | undefined;
  if (rawChannel) {
    channel = rawChannel.toLowerCase() as BrowserChannel;
    if (!BROWSER_CHANNELS.includes(channel)) {
      throw new Error(
        `Unknown browser channel "${rawChannel}". Use one of: ${BROWSER_CHANNELS.join(", ")} ` +
          `(driver option "channel" or ORGSAATHI_BROWSER_CHANNEL), or omit it for the bundled Chromium.`,
      );
    }
    if (engine !== "chromium") {
      throw new Error(
        `Browser channel "${channel}" only works with the chromium engine, not ${engine}. ` +
          `Remove the channel, or set the browser to chromium.`,
      );
    }
  }
  return { engine, channel, explicit: Boolean(rawEngine || rawChannel) };
}

export interface PlaywrightUiDriverOptions {
  /** Org base URL, e.g. https://example.my.salesforce.com (no trailing slash needed). */
  baseUrl?: string;
  /** Front-door session URL used by connect() to establish the session. */
  frontDoorUrl?: string;
  /**
   * Custom screen URL template. Placeholders: {baseUrl}, {object}, {screen},
   * {recordId}, plus any test variable as {Name}.
   */
  screenUrlTemplate?: string | ((step: ScreenStep, variables: Readonly<Record<string, string>>) => string);
  /** Directory for failure screenshots. Default: ./orgsaathi-screenshots */
  screenshotDir?: string;
  headless?: boolean;
  /**
   * Browser engine to launch. Default "chromium" (or ORGSAATHI_BROWSER).
   * Install an engine once with `npx playwright install firefox` /
   * `npx playwright install webkit`. An explicitly requested engine is
   * never silently replaced with another browser: launch fails with a
   * plain-language error when it is missing.
   */
  browser?: BrowserEngine;
  /**
   * Branded Chromium channel ("chrome" for Google Chrome, "msedge" for
   * Microsoft Edge) instead of the bundled Chromium. Chromium only.
   * Defaults to ORGSAATHI_BROWSER_CHANNEL when set.
   */
  channel?: BrowserChannel;
  /** Per-action timeout in ms. Default 15000. */
  timeoutMs?: number;
  /**
   * Explicit browser executable; overrides bundled discovery. For the
   * chromium engine ORGSAATHI_CHROMIUM_PATH is honoured when this is
   * unset; for Firefox/WebKit the path must point at that engine.
   */
  executablePath?: string;
  /**
   * Directory for the run video (WebM). When set, the browser context
   * records video; after close() the file path is on `videoPath`.
   * If recording cannot start (for example Playwright's ffmpeg binary
   * is missing) the run continues without video and `videoWarning`
   * explains why — recording never crashes a run.
   */
  recordVideoDir?: string;
  /** Video frame size. Default 1280x720. */
  recordVideoSize?: { width: number; height: number };
  /** Called with a plain-language warning when video cannot be recorded. */
  onWarning?: (message: string) => void;
}

/** Plain-language warning for a video-recording failure. */
export function describeVideoError(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error);
  if (/ffmpeg/i.test(detail)) {
    return (
      "Run video was not recorded: Playwright's ffmpeg binary is missing. " +
      "Run `npx playwright install ffmpeg` once, then run again. The test itself was not affected."
    );
  }
  return `Run video was not recorded (${detail.split("\n")[0]}). The test itself was not affected.`;
}

/** Plain-language error for a browser that could not launch. */
export function describeBrowserLaunchError(
  engine: BrowserEngine,
  channel: BrowserChannel | undefined,
  error: unknown,
): string {
  const detail = error instanceof Error ? error.message : String(error);
  const firstLine = detail.split("\n").find((line) => line.trim()) ?? detail;
  const what = channel
    ? `the "${channel}" channel (branded Chromium)`
    : `the ${engine} browser engine`;
  const missingDeps = /missing dependencies|host system is missing/i.test(detail);
  const hint = channel
    ? `Install ${channel === "chrome" ? "Google Chrome" : "Microsoft Edge"} on this machine, ` +
      `or remove the channel to use the bundled Chromium (npx playwright install chromium).`
    : missingDeps
      ? `The ${engine} browser is downloaded but this machine is missing system libraries for it. ` +
        `Run \`npx playwright install-deps ${engine}\` once (needs administrator rights), then run again.`
      : `Install it once with \`npx playwright install ${engine}\`, then run again.`;
  return `Could not launch ${what}: ${firstLine} ${hint}`;
}

function interpolate(template: string, values: Record<string, string>): string {
  return template.replace(/\{([A-Za-z0-9_]+)\}/g, (match, name: string) =>
    name in values ? values[name]! : match,
  );
}

/** Default Lightning URL for a screen context. */
export function defaultScreenUrl(
  baseUrl: string,
  step: ScreenStep,
  variables: Readonly<Record<string, string>>,
): string {
  const base = baseUrl.replace(/\/$/, "");
  const object = step.object ?? "";
  const screen = (step.screen ?? "").toLowerCase();
  const recordId = step.recordId ? interpolate(step.recordId, { ...variables }) : "";
  if (recordId) return `${base}/lightning/r/${object}/${recordId}/view`;
  if (screen === "new") return `${base}/lightning/o/${object}/new`;
  if (screen === "list" || screen === "") return `${base}/lightning/o/${object}/list`;
  return `${base}/lightning/o/${object}/list?filterName=__Recent`;
}

/**
 * Runner UiDriver backed by Playwright (Chromium by default; Firefox
 * and WebKit selectable through the browser option).
 *
 * Fields are found by accessible label (metadata-first: the step stores
 * object + field API name, and label variants such as "Lead Status" and
 * "Status" are both tried). Waits are for component readiness — network
 * idle and the target label becoming visible — never fixed sleeps.
 */
export class PlaywrightUiDriver implements UiDriver {
  readonly #options: PlaywrightUiDriverOptions;
  readonly #selection: ReturnType<typeof resolveBrowserSelection>;
  #browser?: Browser;
  #context?: BrowserContext;
  #page?: Page;
  #frame?: Frame;
  #screenshotCount = 0;
  #videoPath?: string;
  #videoWarning?: string;

  constructor(options: PlaywrightUiDriverOptions = {}) {
    this.#options = options;
    // Validate eagerly so a bad browser/channel fails at setup with a
    // clear message, not halfway through a run.
    this.#selection = resolveBrowserSelection(options);
  }

  /** Browser engine this driver launches (chromium unless requested). */
  get browserEngine(): BrowserEngine {
    return this.#selection.engine;
  }

  /** Branded Chromium channel in use, when one was requested. */
  get browserChannel(): BrowserChannel | undefined {
    return this.#selection.channel;
  }

  /** Launched browser version; set after launch(), cleared on close(). */
  get browserVersion(): string | undefined {
    return this.#browser?.version();
  }

  /** Path of the recorded run video; set after close() when recording worked. */
  get videoPath(): string | undefined {
    return this.#videoPath;
  }

  /** Why no video was recorded, when recordVideoDir was set but recording failed. */
  get videoWarning(): string | undefined {
    return this.#videoWarning;
  }

  /** True when this driver was asked to record video. */
  get recordingVideo(): boolean {
    return Boolean(this.#options.recordVideoDir);
  }

  get page(): Page {
    if (!this.#page) throw new Error("PlaywrightUiDriver is not launched; call launch() or connect() first.");
    return this.#page;
  }

  async launch(): Promise<void> {
    if (this.#browser) return;
    const headless = this.#options.headless ?? true;
    const { engine, channel, explicit } = this.#selection;
    const browserType: BrowserType = { chromium, firefox, webkit }[engine];
    const executablePath =
      this.#options.executablePath ??
      (engine === "chromium" ? process.env.ORGSAATHI_CHROMIUM_PATH : undefined);
    try {
      this.#browser = await browserType.launch({
        headless,
        executablePath,
        ...(channel ? { channel } : {}),
      });
    } catch (launchError) {
      // Only the default (nothing requested) Chromium launch may fall
      // back to a system Chrome/Chromium/Edge install, for example
      // when the bundled download is unavailable. An explicitly
      // requested engine, channel, or executable must fail loudly:
      // silently running a different browser would fake the result.
      const mayFallBack =
        engine === "chromium" && !explicit && !executablePath;
      if (!mayFallBack) {
        throw new Error(describeBrowserLaunchError(engine, channel, launchError));
      }
      let launched = false;
      for (const fallbackChannel of ["chrome", "chromium", "msedge"]) {
        try {
          this.#browser = await chromium.launch({ headless, channel: fallbackChannel });
          launched = true;
          break;
        } catch {
          // try next channel
        }
      }
      if (!launched) {
        throw new Error(describeBrowserLaunchError(engine, channel, launchError));
      }
    }
    await this.#openContext();
    this.#page!.setDefaultTimeout(this.#options.timeoutMs ?? 15000);
  }

  /**
   * Open the browser context, recording video when recordVideoDir is set.
   * Recording failures (missing ffmpeg, unwritable directory) warn and
   * fall back to a plain context so the run itself never crashes.
   */
  async #openContext(): Promise<void> {
    const dir = this.#options.recordVideoDir;
    if (dir) {
      try {
        await mkdir(dir, { recursive: true });
        this.#context = await this.#browser!.newContext({
          recordVideo: {
            dir,
            size: this.#options.recordVideoSize ?? { width: 1280, height: 720 },
          },
        });
        // Missing ffmpeg surfaces here, at first page creation.
        this.#page = await this.#context.newPage();
        return;
      } catch (error) {
        this.#videoWarning = describeVideoError(error);
        this.#options.onWarning?.(this.#videoWarning);
        await this.#context?.close().catch(() => undefined);
        this.#context = undefined;
        this.#page = undefined;
      }
    }
    this.#context = await this.#browser!.newContext();
    this.#page = await this.#context.newPage();
  }

  async close(): Promise<void> {
    // Capture the video handle before closing; the file is finalised
    // when the context closes, then its path becomes available.
    const video = this.#page?.video() ?? null;
    await this.#context?.close().catch(() => undefined);
    if (video && this.#options.recordVideoDir && !this.#videoWarning) {
      try {
        this.#videoPath = await video.path();
      } catch (error) {
        this.#videoWarning = describeVideoError(error);
        this.#options.onWarning?.(this.#videoWarning);
      }
    }
    await this.#browser?.close().catch(() => undefined);
    this.#browser = undefined;
    this.#context = undefined;
    this.#page = undefined;
  }

  async connect(_connection: string): Promise<void> {
    await this.launch();
    const target = this.#options.frontDoorUrl ?? this.#options.baseUrl;
    if (target) {
      await this.page.goto(target, { waitUntil: "domcontentloaded" });
      await this.#waitReady();
    }
  }

  async navigateScreen(
    step: ScreenStep,
    variables: Readonly<Record<string, string>>,
  ): Promise<void> {
    await this.launch();
    const template = this.#options.screenUrlTemplate;
    let url: string;
    if (typeof template === "function") {
      url = template(step, variables);
    } else if (typeof template === "string") {
      url = interpolate(template, {
        ...variables,
        baseUrl: (this.#options.baseUrl ?? "").replace(/\/$/, ""),
        object: step.object ?? "",
        screen: step.screen ?? "",
        recordId: step.recordId ? interpolate(step.recordId, { ...variables }) : "",
      });
    } else {
      if (!this.#options.baseUrl) {
        throw new Error("PlaywrightUiDriver needs baseUrl or screenUrlTemplate to navigate screens.");
      }
      url = defaultScreenUrl(this.#options.baseUrl, step, variables);
    }
    this.#frame = undefined;
    if (this.page.url() !== url) {
      await this.page.goto(url, { waitUntil: "domcontentloaded" });
    }
    await this.#waitReady();
  }

  async setField(step: SetFieldStep): Promise<void> {
    const locator = await this.#fieldLocator(step);
    const tag = await locator.evaluate((el) => el.tagName.toLowerCase());
    const type = (await locator.getAttribute("type"))?.toLowerCase() ?? "";
    if (tag === "select") {
      try {
        await locator.selectOption({ label: step.value });
      } catch {
        await locator.selectOption(step.value);
      }
      return;
    }
    if (type === "checkbox" || type === "radio") {
      const want = /^(true|yes|checked|1)$/i.test(step.value);
      if (want) await locator.check();
      else await locator.uncheck();
      return;
    }
    const role = (await locator.getAttribute("role"))?.toLowerCase() ?? "";
    if (role === "combobox" || role === "listbox") {
      // Lightning picklist: open, then choose the option by name.
      await locator.click();
      const option = this.#root().getByRole("option", { name: step.value, exact: true }).first();
      try {
        await option.waitFor({ state: "visible", timeout: 3000 });
        await option.click();
        return;
      } catch {
        // Not a listbox-style combobox; fall through to typing.
      }
    }
    await locator.fill(step.value);
  }

  async click(step: ClickStep): Promise<void> {
    const page = this.#root();
    const candidates: Locator[] = [
      page.getByRole("button", { name: step.label, exact: true }).first(),
      page.getByRole("link", { name: step.label, exact: true }).first(),
      page.getByRole("button", { name: step.label }).first(),
      page.getByText(step.label, { exact: true }).first(),
    ];
    for (const candidate of candidates) {
      try {
        await candidate.waitFor({ state: "visible", timeout: 3000 });
        await candidate.click();
        await this.#waitReady();
        return;
      } catch {
        // try next candidate
      }
    }
    throw new Error(`Could not find a button or link labelled "${step.label}".`);
  }

  async readField(step: AssertFieldStep): Promise<string> {
    const locator = await this.#fieldLocator(step, { allowText: true });
    const tag = await locator.evaluate((el) => el.tagName.toLowerCase());
    if (tag === "input" || tag === "textarea" || tag === "select") {
      const value = await locator.inputValue();
      if (tag === "select") {
        const text = await locator.evaluate(
          (el) => (el as unknown as { selectedOptions: ArrayLike<{ textContent: string | null }> }).selectedOptions[0]?.textContent?.trim() ?? "",
        );
        return text || value;
      }
      return value;
    }
    return (await locator.textContent())?.trim() ?? "";
  }

  async screenshot(): Promise<string> {
    const dir = this.#options.screenshotDir ?? join(process.cwd(), "orgsaathi-screenshots");
    await mkdir(dir, { recursive: true });
    this.#screenshotCount += 1;
    const path = join(
      dir,
      `screenshot-${new Date().toISOString().replace(/[:.]/g, "-")}-${this.#screenshotCount}.png`,
    );
    await this.page.screenshot({ path, fullPage: true });
    return path;
  }


  /** Root for locators: the switched frame, or the main page. */
  #root(): Page | Frame {
    return this.#frame ?? this.page;
  }

  async lookup(step: Record<string, unknown>): Promise<void> {
    const root = this.#root();
    const locator = await this.#fieldLocator(step as never);
    const value = String(step.value ?? "");
    const searchText = String(step.searchText ?? value);
    const matchMode = String(step.match ?? "exact");
    if (!value) throw new Error("Lookup step needs a value (the record name to select).");
    await locator.click();
    await locator.fill("").catch(() => undefined);
    await locator.pressSequentially(searchText, { delay: 30 }).catch(async () => {
      await locator.fill(searchText);
    });
    const options = root.locator(
      '[role="option"], lightning-base-combobox-item, .slds-listbox__option, [role="listbox"] li',
    );
    const deadline = Date.now() + (this.#options.timeoutMs ?? 15000);
    let texts: string[] = [];
    for (;;) {
      const count = await options.count().catch(() => 0);
      texts = [];
      for (let i = 0; i < count; i++) {
        const option = options.nth(i);
        if (await option.isVisible().catch(() => false)) {
          texts.push(((await option.textContent().catch(() => "")) ?? "").replace(/\s+/g, " ").trim());
        }
      }
      texts = texts.filter(Boolean);
      if (texts.length > 0) break;
      if (Date.now() > deadline) {
        throw new Error(
          `Lookup "${String(step.label ?? step.fieldLabel ?? step.field ?? "")}" showed no results for "${searchText}". ` +
            "Check the spelling, or that a matching record exists and is visible to this user.",
        );
      }
      await this.page.waitForTimeout(300);
    }
    const firstLine = (text: string) => text.split(/\s{2,}|\n/)[0].trim();
    let index = texts.findIndex((text) => text === value || firstLine(text) === value);
    if (index < 0 && matchMode === "contains") {
      const contains = texts
        .map((text, i) => ({ text, i }))
        .filter(({ text }) => text.toLowerCase().includes(value.toLowerCase()));
      if (contains.length === 1) index = contains[0].i;
      else if (contains.length > 1) {
        throw new Error(
          `Lookup value "${value}" matches ${contains.length} results (${contains.map((c) => `"${c.text}"`).join(", ")}). ` +
            "Use the full exact record name to pick one.",
        );
      }
    }
    if (index < 0) {
      // Exact mode still accepts a single unambiguous contains match.
      const contains = texts.filter((text) => text.toLowerCase().includes(value.toLowerCase()));
      if (matchMode !== "contains" && contains.length === 1) index = texts.indexOf(contains[0]);
    }
    if (index < 0) {
      throw new Error(
        `Lookup result "${value}" was not found for "${searchText}". Visible options: ${texts.map((t) => `"${t}"`).join(", ")}.`,
      );
    }
    // Click the visible option at the matched position.
    let visibleIndex = -1;
    const total = await options.count();
    for (let i = 0; i < total; i++) {
      const option = options.nth(i);
      if (!(await option.isVisible().catch(() => false))) continue;
      visibleIndex += 1;
      if (visibleIndex === index) {
        await option.click();
        await this.#waitReady();
        return;
      }
    }
    throw new Error(`Lookup result "${value}" disappeared before it could be selected. Visible options were: ${texts.join(", ")}.`);
  }

  async #targetLocator(
    request: Record<string, unknown>,
    options: { allowText?: boolean; timeoutMs?: number } = {},
  ): Promise<Locator> {
    const root = this.#root();
    if (typeof request.selector === "string" && request.selector) {
      const bySelector = root.locator(request.selector).first();
      await bySelector.waitFor({ state: "visible", timeout: options.timeoutMs ?? 5000 }).catch(() => {
        throw new Error(`Element matching page-object selector "${request.selector}" was not found on this screen.`);
      });
      return bySelector;
    }
    if (request.field || request.fieldLabel || request.object) {
      try {
        return await this.#fieldLocator(request as never, { allowText: options.allowText });
      } catch (error) {
        if (!request.label) throw error;
      }
    }
    const label = String(request.label ?? "");
    if (!label) throw new Error("Step needs a label, field, or page object field to identify the element.");
    const candidates = [
      root.getByLabel(label, { exact: true }).first(),
      root.getByRole("button", { name: label, exact: true }).first(),
      root.getByRole("link", { name: label, exact: true }).first(),
      root.getByText(label, { exact: true }).first(),
      root.getByText(label).first(),
    ];
    for (const candidate of candidates) {
      try {
        await candidate.waitFor({ state: "visible", timeout: 2000 });
        return candidate;
      } catch { /* try next */ }
    }
    throw new Error(`Could not find an element labelled "${label}" on this screen.`);
  }

  async #isVisible(request: Record<string, unknown>): Promise<boolean> {
    try {
      const locator = await this.#targetLocator(request, { allowText: true, timeoutMs: 1500 });
      return await locator.isVisible().catch(() => false);
    } catch {
      return false;
    }
  }

  async #rowLocator(rowText: string, tableLabel?: string): Promise<Locator> {
    const root = this.#root();
    let scope: Locator | Page | Frame = root;
    if (tableLabel) {
      const heading = root.getByText(tableLabel, { exact: false }).first();
      if (await heading.isVisible().catch(() => false)) {
        scope = heading.locator(
          'xpath=ancestor::*[self::section or self::article or contains(@class,"slds-card")][1]',
        );
        if ((await scope.count().catch(() => 0)) === 0) scope = root;
      }
    }
    const rows = (scope as Page).locator("table tbody tr, [role='row']").filter({ hasText: rowText });
    return rows.first();
  }

  async performUiAction(request: Record<string, unknown>): Promise<UiActionResult> {
    await this.launch();
    const root = this.#root();
    const action = String(request.action);
    const label = String(request.label ?? request.fieldLabel ?? request.field ?? "");
    switch (action) {
      case "lookup":
        await this.lookup(request);
        return {};
      case "frameSwitch": {
        const frameName = String(request.frame ?? "");
        if (!frameName || frameName === "main") { this.#frame = undefined; return {}; }
        const deadline = Date.now() + 10000;
        for (;;) {
          for (const frame of this.page.frames()) {
            if (frame === this.page.mainFrame()) continue;
            const title = await frame.title().catch(() => "");
            if (frame.name() === frameName || frame.url().includes(frameName) || title.includes(frameName)) {
              this.#frame = frame;
              return { url: frame.url() };
            }
          }
          if (Date.now() > deadline) {
            const available = this.page.frames()
              .filter((f) => f !== this.page.mainFrame())
              .map((f) => `"${f.name() || f.url()}"`).join(", ");
            throw new Error(
              `Frame "${frameName}" was not found on this page. Available frames: ${available || "(none)"}. ` +
                "For a Visualforce page, switch after the page has loaded, using part of its /apex/ URL.",
            );
          }
          await this.page.waitForTimeout(300);
        }
      }
      case "relatedListAction": case "relatedListAssertRow": {
        const relatedList = String(request.relatedList ?? "");
        const heading = root.getByRole("heading", { name: new RegExp(relatedList, "i") }).first();
        let scope: Locator | Page | Frame = root;
        if (await heading.isVisible().catch(() => false)) {
          const container = heading.locator(
            'xpath=ancestor::*[self::section or self::article or contains(@class,"slds-card")][1]',
          );
          if ((await container.count().catch(() => 0)) > 0) scope = container;
        } else {
          throw new Error(`Related list "${relatedList}" was not found on this record page. Check the heading text and that the list is on the page layout.`);
        }
        if (action === "relatedListAssertRow") {
          const rowText = String(request.rowText ?? "");
          const text = ((await (scope as Locator).textContent().catch(() => "")) ?? "").replace(/\s+/g, " ").trim();
          return { visible: text.includes(rowText), text: text.slice(0, 500) };
        }
        const actionLabel = String(request.actionLabel ?? request.action ?? "");
        // request.action is the dispatch verb; the step's action label
        // arrives as request.actionLabel from the engine mapping below.
        const clickLabel = String((request as Record<string, unknown>).clickAction ?? actionLabel);
        let clickScope: Locator | Page | Frame = scope;
        if (request.rowText) {
          const row = (scope as Locator).locator("[role='row'], tr, li").filter({ hasText: String(request.rowText) }).first();
          if (!(await row.isVisible().catch(() => false))) {
            const text = ((await (scope as Locator).textContent().catch(() => "")) ?? "").replace(/\s+/g, " ").trim();
            throw new Error(`Row "${String(request.rowText)}" was not found in the ${relatedList} related list. Visible content: ${text.slice(0, 300)}`);
          }
          clickScope = row;
        }
        const button = (clickScope as Locator).getByRole("button", { name: clickLabel, exact: false }).first();
        const link = (clickScope as Locator).getByRole("link", { name: clickLabel, exact: false }).first();
        const target = (await button.isVisible().catch(() => false)) ? button : link;
        try {
          await target.waitFor({ state: "visible", timeout: 5000 });
          await target.click();
        } catch {
          throw new Error(`Action "${clickLabel}" was not found in the ${relatedList} related list. It may need a row menu (Show actions) first.`);
        }
        await this.#waitReady();
        return {};
      }
      case "listViewSelect": {
        const listView = String(request.listView ?? "");
        const direct = root.getByRole("button", { name: listView, exact: true }).first();
        if (await direct.isVisible().catch(() => false)) { await direct.click(); await this.#waitReady(); return {}; }
        const picker = root.locator(
          'button[title="Select List View"], button[aria-label*="Select List View" i], [data-aura-class*="listView"] button',
        ).first();
        if (await picker.isVisible().catch(() => false)) await picker.click();
        const option = root.getByRole("option", { name: listView, exact: false }).first();
        const menuItem = root.getByRole("menuitem", { name: listView, exact: false }).first();
        const text = root.getByText(listView, { exact: true }).first();
        for (const candidate of [option, menuItem, text]) {
          try {
            await candidate.waitFor({ state: "visible", timeout: 3000 });
            await candidate.click();
            await this.#waitReady();
            return {};
          } catch { /* next */ }
        }
        throw new Error(`List view "${listView}" was not found. Open the list view picker and check the exact name.`);
      }
      case "listViewSearch": {
        const searchText = String(request.searchText ?? "");
        const input = root.locator(
          'input[placeholder*="Search this list" i], input[aria-label*="Search this list" i], input[placeholder*="Search" i][type="search"], input[type="search"]',
        ).first();
        try {
          await input.waitFor({ state: "visible", timeout: 5000 });
        } catch {
          throw new Error("The list view search box was not found on this page. Open an object list view first.");
        }
        await input.fill(searchText);
        await input.press("Enter");
        await this.#waitReady();
        return {};
      }
      case "tableRowClick": case "tableRowAssert": {
        const rowText = String(request.rowText ?? "");
        const row = await this.#rowLocator(rowText, request.tableLabel ? String(request.tableLabel) : undefined);
        const visible = await row.isVisible().catch(() => false);
        if (action === "tableRowClick") {
          if (!visible) throw new Error(`Table row containing "${rowText}" was not found. It may be on another page of the table or filtered out.`);
          const link = row.getByRole("link").first();
          if (await link.isVisible().catch(() => false)) await link.click();
          else await row.click();
          await this.#waitReady();
          return {};
        }
        const text = visible ? (((await row.textContent().catch(() => "")) ?? "").replace(/\s+/g, " ").trim()) : "";
        let value: string | undefined;
        if (visible && request.column) {
          const headers = await root.locator("th, [role='columnheader']").allTextContents().catch(() => [] as string[]);
          const index = headers.findIndex((h) => h.replace(/\s+/g, " ").trim().toLowerCase() === String(request.column).toLowerCase());
          const cells = await row.locator("td, th, [role='gridcell'], [role='cell']").allTextContents().catch(() => [] as string[]);
          if (index >= 0 && cells[index] !== undefined) value = cells[index].replace(/\s+/g, " ").trim();
          else if (index < 0) {
            throw new Error(`Column "${String(request.column)}" was not found in the table. Visible columns: ${headers.map((h) => h.trim()).filter(Boolean).join(", ") || "(none)"}.`);
          }
        }
        return { visible, text, ...(value !== undefined ? { value } : {}) };
      }
      case "dragDrop": {
        const source = await this.#targetLocator({ label: request.sourceLabel }, { allowText: true });
        const target = await this.#targetLocator({ label: request.targetLabel }, { allowText: true });
        try {
          await source.dragTo(target);
        } catch {
          // HTML5 drag-and-drop fallback with a real DataTransfer.
          const dataTransfer = await this.page.evaluateHandle(
            () => new (globalThis as unknown as { DataTransfer: new () => unknown }).DataTransfer(),
          );
          await source.dispatchEvent("dragstart", { dataTransfer });
          await target.dispatchEvent("dragenter", { dataTransfer });
          await target.dispatchEvent("dragover", { dataTransfer });
          await target.dispatchEvent("drop", { dataTransfer });
          await source.dispatchEvent("dragend", { dataTransfer });
        }
        await this.#waitReady();
        return {};
      }
      case "fileUpload": {
        const path = String(request.path ?? "");
        if (!path) throw new Error("Upload step needs a file path.");
        let input: Locator;
        try {
          input = await this.#targetLocator(request);
          const type = await input.getAttribute("type").catch(() => null);
          if (type !== "file") input = root.locator('input[type="file"]').first();
        } catch {
          input = root.locator('input[type="file"]').first();
        }
        if ((await input.count().catch(() => 0)) === 0) {
          throw new Error(`No file upload field was found for "${label || "file"}". Open the upload dialog or Files related list first.`);
        }
        try {
          await input.setInputFiles(path);
        } catch (error) {
          throw new Error(`Could not upload "${path}": ${error instanceof Error ? error.message.split("\n")[0] : String(error)}. Check the file exists relative to the project folder.`);
        }
        await this.#waitReady();
        return {};
      }
      case "datePicker": {
        const value = String(request.value ?? "");
        if (!/^\d{4}-\d{2}-\d{2}/.test(value)) {
          throw new Error(`Date value "${value}" is not in YYYY-MM-DD form. Use an ISO date, for example 2027-01-31.`);
        }
        const locator = await this.#fieldLocator(request as never);
        await locator.click().catch(() => undefined);
        try {
          await locator.fill(value);
        } catch {
          await locator.pressSequentially(value).catch(() => {
            throw new Error(`Could not set the ${label} date to ${value}. The field may be read-only or use a calendar-only picker.`);
          });
        }
        await this.page.keyboard.press("Escape").catch(() => undefined);
        return {};
      }
      case "multiSelect": {
        const values = (request.values as unknown[] | undefined)?.map(String) ?? [];
        if (values.length === 0) throw new Error("Multi-select step needs at least one value.");
        const locator = await this.#fieldLocator(request as never);
        const tag = await locator.evaluate((el) => el.tagName.toLowerCase()).catch(() => "");
        if (tag === "select") {
          try {
            await locator.selectOption(values.map((v) => ({ label: v })));
          } catch {
            const options = await locator.locator("option").allTextContents().catch(() => [] as string[]);
            throw new Error(`Could not select ${values.join(", ")} in ${label}. Visible options: ${options.map((o) => o.trim()).filter(Boolean).join(", ")}.`);
          }
          return {};
        }
        // Lightning dual listbox / combobox: choose each value in turn.
        for (const value of values) {
          await locator.click().catch(() => undefined);
          const option = root.getByRole("option", { name: value, exact: true }).first();
          const textOption = root.getByText(value, { exact: true }).first();
          let chosen = false;
          for (const candidate of [option, textOption]) {
            try {
              await candidate.waitFor({ state: "visible", timeout: 2500 });
              await candidate.click();
              chosen = true;
              break;
            } catch { /* next */ }
          }
          if (!chosen) {
            const visible = await root.getByRole("option").allTextContents().catch(() => [] as string[]);
            throw new Error(`Multi-select value "${value}" was not found in ${label}. Visible options: ${visible.map((o) => o.trim()).filter(Boolean).join(", ") || "(none)"}.`);
          }
          const move = root.getByRole("button", { name: /move.*chosen|move selection/i }).first();
          if (await move.isVisible().catch(() => false)) await move.click();
        }
        return {};
      }
      case "setChecked": case "assertChecked": {
        const want = Boolean(request.checked);
        let locator: Locator;
        try {
          locator = root.getByRole("checkbox", { name: label, exact: false }).first();
          await locator.waitFor({ state: "visible", timeout: 2500 });
        } catch {
          try {
            locator = root.getByRole("switch", { name: label, exact: false }).first();
            await locator.waitFor({ state: "visible", timeout: 2500 });
          } catch {
            locator = await this.#targetLocator(request, { allowText: true });
          }
        }
        const readChecked = async (): Promise<boolean> => {
          const aria = await locator.getAttribute("aria-checked").catch(() => null);
          if (aria !== null) return aria === "true";
          return locator.isChecked().catch(async () => {
            const input = locator.locator('input[type="checkbox"]').first();
            return input.isChecked().catch(() => false);
          });
        };
        if (action === "assertChecked") return { checked: await readChecked() };
        const current = await readChecked();
        if (current !== want) {
          try {
            if (want) await locator.check({ timeout: 3000 });
            else await locator.uncheck({ timeout: 3000 });
          } catch {
            await locator.click();
          }
        }
        const after = await readChecked();
        if (after !== want) {
          throw new Error(`Could not ${want ? "check" : "uncheck"} ${label}; it is still ${after ? "checked" : "unchecked"}. The field may be read-only.`);
        }
        return { checked: after };
      }
      case "selectRadio": {
        const value = String(request.value ?? "");
        const radio = root.getByRole("radio", { name: value, exact: false }).first();
        try {
          await radio.waitFor({ state: "visible", timeout: 4000 });
          await radio.check({ timeout: 3000 }).catch(async () => radio.click());
          return {};
        } catch {
          const labels = await root.getByRole("radio").evaluateAll(
            (els) => els.map((el) => el.getAttribute("aria-label") || el.closest("label")?.textContent?.trim() || ""),
          ).catch(() => [] as string[]);
          throw new Error(`Radio option "${value}" was not found${label ? ` in ${label}` : ""}. Visible options: ${labels.filter(Boolean).join(", ") || "(none)"}.`);
        }
      }
      case "hover": {
        const locator = await this.#targetLocator(request, { allowText: true });
        await locator.hover();
        return {};
      }
      case "keyboard": {
        const key = String(request.key ?? "");
        if (!key) throw new Error("Keyboard step needs a key name, for example Enter or Tab.");
        if (request.label || request.field) {
          const locator = await this.#targetLocator(request, { allowText: true });
          await locator.focus().catch(() => undefined);
        }
        await this.page.keyboard.press(key);
        await this.#waitReady();
        return {};
      }
      case "scrollTo": {
        const locator = await this.#targetLocator(request, { allowText: true });
        await locator.scrollIntoViewIfNeeded();
        return {};
      }
      case "waitForText": {
        const text = String(request.text ?? request.label ?? "");
        const timeoutMs = Number(request.timeoutMs ?? this.#options.timeoutMs ?? 15000);
        try {
          await root.getByText(text).first().waitFor({ state: "visible", timeout: timeoutMs });
          return { visible: true, text };
        } catch {
          throw new Error(`Timed out after ${timeoutMs} ms waiting for the text "${text}" to appear.`);
        }
      }
      case "waitForElement": {
        const timeoutMs = Number(request.timeoutMs ?? this.#options.timeoutMs ?? 15000);
        const deadline = Date.now() + timeoutMs;
        for (;;) {
          if (await this.#isVisible(request)) return { visible: true };
          if (Date.now() > deadline) {
            throw new Error(`Timed out after ${timeoutMs} ms waiting for ${label || "the element"} to appear.`);
          }
          await this.page.waitForTimeout(300);
        }
      }
      case "assertVisible": {
        const deadline = Date.now() + 5000;
        for (;;) {
          if (await this.#isVisible(request)) return { visible: true };
          if (Date.now() > deadline) return { visible: false };
          await this.page.waitForTimeout(300);
        }
      }
      case "assertHidden":
        return { visible: await this.#isVisible(request) };
      case "assertText": {
        const text = String(request.text ?? "");
        const visible = await root.getByText(text).first().isVisible().catch(() => false);
        return { visible, text: visible ? text : "" };
      }
      case "assertUrl":
        return { url: this.page.url() };
      case "getText": {
        const locator = await this.#targetLocator(request, { allowText: true });
        const tag = await locator.evaluate((el) => el.tagName.toLowerCase()).catch(() => "");
        const text = tag === "input" || tag === "textarea" || tag === "select"
          ? await locator.inputValue().catch(() => "")
          : ((await locator.textContent().catch(() => "")) ?? "").replace(/\s+/g, " ").trim();
        return { text, value: text };
      }
      case "doubleClick": {
        const locator = await this.#targetLocator(request, { allowText: true });
        await locator.dblclick();
        await this.#waitReady();
        return {};
      }
      case "rightClick": {
        const locator = await this.#targetLocator(request, { allowText: true });
        await locator.click({ button: "right" });
        return {};
      }
      case "clearField": {
        const locator = await this.#fieldLocator(request as never);
        await locator.fill("");
        return {};
      }
      case "typeText": {
        const locator = await this.#fieldLocator(request as never);
        await locator.click();
        await locator.pressSequentially(String(request.value ?? ""), { delay: 20 });
        return {};
      }
      case "selectTab": {
        const tab = root.getByRole("tab", { name: label, exact: false }).first();
        try {
          await tab.waitFor({ state: "visible", timeout: 4000 });
          await tab.click();
        } catch {
          const text = root.getByText(label, { exact: true }).first();
          try {
            await text.waitFor({ state: "visible", timeout: 3000 });
            await text.click();
          } catch {
            throw new Error(`Tab "${label}" was not found on this page.`);
          }
        }
        await this.#waitReady();
        return {};
      }
      case "refreshPage":
        await this.page.reload({ waitUntil: "domcontentloaded" });
        this.#frame = undefined;
        await this.#waitReady();
        return {};
      case "goBack":
        await this.page.goBack({ waitUntil: "domcontentloaded" }).catch(() => {
          throw new Error("There is no previous page to go back to in this run.");
        });
        this.#frame = undefined;
        await this.#waitReady();
        return {};
      case "globalSearch": {
        const searchText = String(request.searchText ?? "");
        const input = root.locator(
          'input[placeholder*="Search" i][type="search"], input[aria-label*="Search" i], input[placeholder="Search..."]',
        ).first();
        try {
          await input.waitFor({ state: "visible", timeout: 5000 });
        } catch {
          throw new Error("The Salesforce global search box was not found. Connect and open the app first.");
        }
        await input.fill(searchText);
        await input.press("Enter");
        await this.#waitReady();
        return {};
      }
      case "openApp": {
        const appName = String(request.appName ?? "");
        const launcher = root.locator(
          'button[title="App Launcher"], button[aria-label*="App Launcher" i], .slds-icon-waffle',
        ).first();
        try {
          await launcher.waitFor({ state: "visible", timeout: 5000 });
          await launcher.click();
        } catch {
          throw new Error("The App Launcher button was not found. Connect and open Lightning first.");
        }
        const search = root.locator('input[placeholder*="Search apps" i]').first();
        if (await search.isVisible().catch(() => false)) await search.fill(appName);
        const app = root.getByRole("link", { name: appName, exact: true }).first();
        const option = root.getByRole("option", { name: appName, exact: false }).first();
        for (const candidate of [app, option]) {
          try {
            await candidate.waitFor({ state: "visible", timeout: 4000 });
            await candidate.click();
            await this.#waitReady();
            return {};
          } catch { /* next */ }
        }
        throw new Error(`App "${appName}" was not found in the App Launcher. Check the exact app name and that this user can access it.`);
      }
      default:
        throw new Error(`UI action "${action}" is not supported by the Playwright driver yet.`);
    }
  }

  /** Wait for component readiness: network settles, no fixed sleeps. */
  async #waitReady(): Promise<void> {
    await this.page
      .waitForLoadState("networkidle", { timeout: 5000 })
      .catch(() => undefined);
  }

  async #fieldLocator(
    step: { object?: string; field?: string; label?: string; fieldLabel?: string },
    options: { allowText?: boolean } = {},
  ): Promise<Locator> {
    const selector = (step as { selector?: string }).selector;
    if (selector) {
      const bySelector = this.#root().locator(selector).first();
      try {
        await bySelector.waitFor({ state: "visible", timeout: 5000 });
        return bySelector;
      } catch {
        throw new Error(`Element matching page-object selector "${selector}" was not found on this screen.`);
      }
    }
    const labels = labelCandidates(step);
    if (labels.length === 0) {
      throw new Error("Step has no field or label to identify the element.");
    }
    const perTry = Math.max(1000, Math.floor((this.#options.timeoutMs ?? 15000) / (labels.length * 2)));
    for (const label of labels) {
      for (const exact of [true, false]) {
        const locator = this.#root().getByLabel(label, { exact }).first();
        try {
          await locator.waitFor({ state: "visible", timeout: perTry });
          return locator;
        } catch {
          // try next variant
        }
      }
    }
    // Visualforce/Aura fallback: a visible label whose row/cell holds
    // the input (labelCol/dataCol tables, Aura form elements). This
    // runs before the plain-text fallback so readField returns the
    // input's value, not the label's own text.
    for (const label of labels) {
      const labelEl = this.#root().locator("label, .labelCol, .slds-form-element__label")
        .filter({ hasText: label }).first();
      if (!(await labelEl.isVisible().catch(() => false))) continue;
      const container = labelEl.locator(
        'xpath=ancestor::*[self::tr or contains(@class,"slds-form-element")][1]',
      );
      const input = container.locator("input, textarea, select").first();
      if (await input.isVisible().catch(() => false)) return input;
      const forId = await labelEl.getAttribute("for").catch(() => null);
      if (forId) {
        const byId = this.#root().locator(`[id="${forId.replace(/"/g, "")}"]`).first();
        if (await byId.isVisible().catch(() => false)) return byId;
      }
    }
    if (options.allowText) {
      for (const label of labels) {
        const locator = this.#root().getByText(label, { exact: true }).first();
        try {
          await locator.waitFor({ state: "visible", timeout: perTry });
          return locator;
        } catch {
          // try next variant
        }
      }
    }
    throw new Error(
      `Could not find a field labelled ${labels.map((l) => `"${l}"`).join(" or ")} on this screen.`,
    );
  }
}
