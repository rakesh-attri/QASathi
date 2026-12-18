import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from "playwright";
import type {
  AssertFieldStep,
  ClickStep,
  ScreenStep,
  SetFieldStep,
  UiDriver,
} from "@orgsaathi/runner";
import { labelCandidates } from "./labels.js";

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
  /** Per-action timeout in ms. Default 15000. */
  timeoutMs?: number;
  /** Explicit Chromium executable; overrides bundled Chromium discovery. */
  executablePath?: string;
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
 * Runner UiDriver backed by Playwright Chromium.
 *
 * Fields are found by accessible label (metadata-first: the step stores
 * object + field API name, and label variants such as "Lead Status" and
 * "Status" are both tried). Waits are for component readiness — network
 * idle and the target label becoming visible — never fixed sleeps.
 */
export class PlaywrightUiDriver implements UiDriver {
  readonly #options: PlaywrightUiDriverOptions;
  #browser?: Browser;
  #context?: BrowserContext;
  #page?: Page;
  #screenshotCount = 0;

  constructor(options: PlaywrightUiDriverOptions = {}) {
    this.#options = options;
  }

  get page(): Page {
    if (!this.#page) throw new Error("PlaywrightUiDriver is not launched; call launch() or connect() first.");
    return this.#page;
  }

  async launch(): Promise<void> {
    if (this.#browser) return;
    const headless = this.#options.headless ?? true;
    const executablePath =
      this.#options.executablePath ?? process.env.ORGSAATHI_CHROMIUM_PATH;
    try {
      this.#browser = await chromium.launch({ headless, executablePath });
    } catch (bundledError) {
      // Fall back to a system Chrome/Chromium install when the bundled
      // browser is unavailable (for example, download blocked).
      let launched = false;
      for (const channel of ["chrome", "chromium", "msedge"]) {
        try {
          this.#browser = await chromium.launch({ headless, channel });
          launched = true;
          break;
        } catch {
          // try next channel
        }
      }
      if (!launched) throw bundledError;
    }
    this.#context = await this.#browser!.newContext();
    this.#page = await this.#context.newPage();
    this.#page.setDefaultTimeout(this.#options.timeoutMs ?? 15000);
  }

  async close(): Promise<void> {
    await this.#context?.close().catch(() => undefined);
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
      const option = this.page.getByRole("option", { name: step.value, exact: true }).first();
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
    const page = this.page;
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

  /** Wait for component readiness: network settles, no fixed sleeps. */
  async #waitReady(): Promise<void> {
    await this.page
      .waitForLoadState("networkidle", { timeout: 5000 })
      .catch(() => undefined);
  }

  async #fieldLocator(
    step: { object?: string; field?: string; label?: string },
    options: { allowText?: boolean } = {},
  ): Promise<Locator> {
    const labels = labelCandidates(step);
    if (labels.length === 0) {
      throw new Error("Step has no field or label to identify the element.");
    }
    const perTry = Math.max(1000, Math.floor((this.#options.timeoutMs ?? 15000) / (labels.length * 2)));
    for (const label of labels) {
      for (const exact of [true, false]) {
        const locator = this.page.getByLabel(label, { exact }).first();
        try {
          await locator.waitFor({ state: "visible", timeout: perTry });
          return locator;
        } catch {
          // try next variant
        }
      }
    }
    if (options.allowText) {
      for (const label of labels) {
        const locator = this.page.getByText(label, { exact: true }).first();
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
