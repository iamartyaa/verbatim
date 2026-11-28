import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import {
  type ExpectedField,
  type ExtractionOutput,
  extractionOutputSchema,
  openExtractionOutputSchema,
} from "@verbatim/core";

// The one seam in the worker: the real Claude client and the fake share this shape,
// so processVersion never knows which one it is talking to.

export type LlmRequest = {
  system: string;
  user: string;
  /** The parsed text again, so the fake can read it without picking the prompt apart. */
  documentText: string;
  fields: ExpectedField[];
  /** The "other" type: the model picks the fields and gives each one a type. */
  open?: boolean;
};

/** A failure here is an answer that came back but cannot be used. Transport errors are thrown. */
export type LlmAnswer =
  | { ok: true; output: ExtractionOutput; rawResponse: string }
  | { ok: false; error: string; rawResponse: string | null };

export type LlmClient = {
  model: string;
  extract(request: LlmRequest): Promise<LlmAnswer>;
};

const LIMIT_MS = 60_000;

/**
 * Picks the client from the environment on every call, so a changed setting is seen on the
 * next try. Null means real mode with no key: the caller fails the version with a hint.
 */
export function llmFromEnv(): LlmClient | null {
  if (process.env.LLM_MODE === "fake") return fakeLlm();
  // Only checks that a key is present. The SDK reads the value itself; we never touch it.
  if (!process.env.ANTHROPIC_API_KEY) return null;
  return anthropicLlm(process.env.ANTHROPIC_MODEL || "claude-opus-5-5");
}

export function anthropicLlm(model: string): LlmClient {
  // timeout caps each HTTP request. maxRetries stays at the SDK default (2): it retries
  // rate limits and server errors inside one try (DECISIONS.md A4).
  const client = new Anthropic({ timeout: LIMIT_MS });
  // The SDK's zod helper turns our schema into the JSON schema for structured output,
  // and gives us its parse() so we can keep the raw text even when parsing fails.
  const format = zodOutputFormat(extractionOutputSchema);
  const openFormat = zodOutputFormat(openExtractionOutputSchema);

  return {
    model,
    async extract({ system, user, open }) {
      const answerFormat = open ? openFormat : format;
      let message: Anthropic.Message;
      try {
        message = await client.messages.create(
          {
            model,
            max_tokens: 16000,
            system,
            messages: [{ role: "user", content: user }],
            output_config: { format: answerFormat },
            // No temperature and no tool_choice: this model rejects both (spec section 7).
          },
          // The signal caps the whole call, retries included, so one try can never
          // outlive the 90 second lease. The per-request timeout alone would not.
          { signal: AbortSignal.timeout(LIMIT_MS) },
        );
      } catch (error) {
        return { ok: false, error: describeSdkError(error), rawResponse: null };
      }

      // The whole message, stop reason and usage included, is what we keep for the log.
      const rawResponse = JSON.stringify(message);
      if (message.stop_reason === "refusal") {
        const why = message.stop_details?.explanation;
        return {
          ok: false,
          error: why
            ? `The model refused this document: ${why}`
            : "The model refused this document.",
          rawResponse,
        };
      }
      if (message.stop_reason === "max_tokens") {
        return {
          ok: false,
          error: "The model's answer was cut off before it finished.",
          rawResponse,
        };
      }
      const text = message.content
        .map((block) => (block.type === "text" ? block.text : ""))
        .join("");
      try {
        return { ok: true, output: answerFormat.parse(text), rawResponse };
      } catch {
        return {
          ok: false,
          error: "The model's answer did not match the expected shape.",
          rawResponse,
        };
      }
    },
  };
}

/** Plain words for the document's error line. Typed SDK errors, never string matching. */
function describeSdkError(error: unknown): string {
  if (
    error instanceof Anthropic.APIUserAbortError ||
    error instanceof Anthropic.APIConnectionTimeoutError
  ) {
    return "The LLM did not answer within 60 seconds.";
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return "Could not reach the LLM.";
  }
  if (error instanceof Anthropic.APIError) {
    return `LLM said ${error.status}.`;
  }
  return error instanceof Error ? error.message : String(error);
}

// ---------- the fake ----------

type Rule = {
  pattern: RegExp;
  /** Turns the first capture group into the stored value. Default: as written. */
  toValue?: (captured: string) => string;
};

const plainDigits = (captured: string) => captured.replaceAll(",", "");

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** "March 1, 2025" -> "2025-03-01". By hand, because Date parsing depends on the time zone. */
function isoDate(written: string): string {
  const [month = "", day = "", year = ""] = written.replace(",", "").split(" ");
  const m = String(MONTHS.indexOf(month) + 1).padStart(2, "0");
  return `${year}-${m}-${day.padStart(2, "0")}`;
}

// One pattern per field of the three sample types. The whole match is the quote; \s+
// between words so a phrase that wraps onto the next line is still found.
const RULES: Record<string, Rule> = {
  invoice_number: { pattern: /Invoice Number:\s*(\S+)/ },
  issue_date: { pattern: /Issue Date:\s*(\d{4}-\d{2}-\d{2})/ },
  due_date: { pattern: /Due Date:\s*(\d{4}-\d{2}-\d{2})/ },
  // The first non-empty line is the letterhead.
  vendor_name: { pattern: /^\s*(\S[^\n]*)/ },
  // The one field the fake picks by itself for an "other" document.
  first_line: { pattern: /^\s*(\S[^\n]*)/ },
  total_amount: {
    pattern: /Total Due:\s*\$([\d,]+\.\d{2})/,
    toValue: plainDigits,
  },
  tenant_name: { pattern: /([A-Z][a-z]+\s+[A-Z][a-z]+)\s+\("Tenant"\)/ },
  monthly_rent: {
    pattern: /monthly\s+rent\s+of\s+\$([\d,]+\.\d{2})/,
    toValue: plainDigits,
  },
  security_deposit: {
    pattern: /the\s+sum\s+of\s+\$([\d,]+\.\d{2})/,
    toValue: plainDigits,
  },
  lease_start: {
    pattern: /commencing\s+on\s+([A-Z][a-z]+\s+\d{1,2},\s+\d{4})/,
    toValue: (captured) => isoDate(captured.replace(/\s+/g, " ")),
  },
  term_months: { pattern: /\((\d+)\)\s+months/ },
  report_quarter: { pattern: /Reporting Period:\s*(Q\d \d{4})/ },
  market_area: { pattern: /Market Area:\s*([^\n]+)/ },
  vacancy_rate: {
    pattern: /vacancy\s+rate\s+declined\s+to\s+(\d+(?:\.\d+)?)%/,
  },
  average_rent_1br: {
    pattern: /one-bedroom\s+unit\s+reached\s+\$([\d,]+)/,
    toValue: plainDigits,
  },
  year_over_year_rent_growth: {
    pattern: /year-over-year\s+increase\s+of\s+(\d+(?:\.\d+)?)%/,
  },
  // The market report never states it, so this finds nothing and the field is a gap.
  median_household_income: {
    pattern: /median\s+household\s+income[^.]*?\$([\d,]+)/i,
    toValue: plainDigits,
  },
};

/**
 * Scripted answers for tests and the Docker check (LLM_MODE=fake). Never the default.
 * Switches are read on every call so a test can flip them between runs.
 */
export function fakeLlm(): LlmClient {
  return {
    model: "fake",
    async extract({ documentText, fields, open }) {
      const delay = Number(process.env.FAKE_LLM_DELAY_MS ?? 0);
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
      if (process.env.FAKE_LLM_FAIL === "1")
        throw new Error("Fake LLM failure");
      const badQuote = process.env.FAKE_LLM_BAD_QUOTE;

      // For "other" the fake picks one field of its own, the first line of the text: a real
      // quote from any PDF, so the open path can be tested end to end without a model.
      const asked =
        open && !fields.some((f) => f.field === "first_line")
          ? [...fields, { field: "first_line", type: "string" as const }]
          : fields;
      const output: ExtractionOutput = {
        fields: asked.map(({ field, type }) => {
          // Only the open answer carries a type, like the real model's two answer shapes.
          const typed = open ? { type } : {};
          const rule = RULES[field];
          const match = rule?.pattern.exec(documentText);
          const captured = match?.[1];
          if (!rule || !match || captured === undefined) {
            return {
              field,
              ...typed,
              value: null,
              evidence: null,
              reason: "The fake model found nothing.",
            };
          }
          const quote = match[0].trim();
          return {
            field,
            ...typed,
            value: rule.toValue ? rule.toValue(captured) : captured.trim(),
            // A quote with a word added is not in the document, so the check must reject it.
            evidence: field === badQuote ? `${quote} (made up)` : quote,
            reason: null,
          };
        }),
      };
      return { ok: true, output, rawResponse: JSON.stringify(output) };
    },
  };
}
