/** The services the Settings page lists. Nothing here touches the server, so the page can import it. */

export type IntegrationId =
  | "anthropic"
  | "shippo"
  | "cart_reminders"
  | "google_ads"
  | "google_business"
  | "x"
  | "linkedin"
  | "meta"
  | "sms";

export type IntegrationField = {
  key: string;
  label: string;
  /** A key or token. Stored encrypted and never shown back. */
  secret?: boolean;
  required?: boolean;
  placeholder?: string;
  help?: string;
  options?: { value: string; label: string }[];
};

export type Integration = {
  id: IntegrationId;
  name: string;
  group: "AI" | "Shipping" | "Sales" | "Marketing" | "Social";
  /** What turns on when this is connected. */
  enables: string;
  /** False for a service that is listed but not built yet. */
  available: boolean;
  /** Whether a Test button makes sense. */
  testable: boolean;
  where?: string;
  fields: IntegrationField[];
};

export const DEFAULT_CLAUDE_MODEL = "claude-sonnet-5-5";
export const DEFAULT_GOOGLE_ADS_VERSION = "v26";

export const INTEGRATIONS: readonly Integration[] = [
  {
    id: "anthropic",
    name: "Claude API key",
    group: "AI",
    enables: "Lead scoring, drafted messages and posts, sequences, reply labels and the support chat run on your Claude key.",
    available: true,
    testable: true,
    where: "Create a key in the Claude Console under API keys.",
    fields: [
      { key: "apiKey", label: "API key", secret: true, required: true, placeholder: "sk-ant-…" },
      { key: "model", label: "Model", placeholder: DEFAULT_CLAUDE_MODEL, help: `Leave blank for ${DEFAULT_CLAUDE_MODEL}.` },
    ],
  },
  {
    id: "shippo",
    name: "Shippo (USPS labels)",
    group: "Shipping",
    enables: "Staff get a USPS Priority rate and buy the label from the Shipping section. The tracking number is saved and emailed to the customer.",
    available: true,
    testable: true,
    where: "Shippo, Settings, API. A key that starts with shippo_test_ makes test labels that cost nothing.",
    fields: [
      { key: "apiToken", label: "API token", secret: true, required: true, placeholder: "shippo_live_… or shippo_test_…" },
      { key: "fromName", label: "Return name", required: true, placeholder: "CredPronto" },
      { key: "fromStreet1", label: "Return street", required: true },
      { key: "fromStreet2", label: "Suite or unit" },
      { key: "fromCity", label: "City", required: true },
      { key: "fromState", label: "State", required: true, placeholder: "CA" },
      { key: "fromZip", label: "ZIP code", required: true },
      { key: "fromPhone", label: "Phone", required: true, help: "USPS requires a sender phone number." },
      { key: "fromEmail", label: "Email", required: true },
      { key: "weightOz", label: "Envelope weight in ounces", placeholder: "4", help: "Leave blank for 4 oz in a 12.5 x 9.5 inch flat envelope." },
    ],
  },
  {
    id: "cart_reminders",
    name: "Cart reminders",
    group: "Sales",
    enables: "Someone who starts an order and does not pay gets a card under New lead. A reminder email moves the card to Contacted.",
    available: true,
    testable: false,
    fields: [
      { key: "hours", label: "Hours to wait before the reminder", placeholder: "2", help: "Leave blank for 2 hours." },
      {
        key: "mode",
        label: "Who sends the reminder",
        required: true,
        options: [
          { value: "approve", label: "Staff approve each reminder" },
          { value: "auto", label: "Send automatically" },
          { value: "off", label: "Do not send reminders" },
        ],
      },
    ],
  },
  {
    id: "google_ads",
    name: "Google Ads",
    group: "Marketing",
    enables: "Daily impressions, clicks, click rate and spend appear in the Marketing section. This reads reports only and changes no campaign or budget.",
    available: true,
    testable: true,
    where: "Needs a Google Ads developer token, and an OAuth client with a refresh token for the Google Ads scope.",
    fields: [
      { key: "developerToken", label: "Developer token", secret: true, required: true },
      { key: "clientId", label: "OAuth client ID", required: true },
      { key: "clientSecret", label: "OAuth client secret", secret: true, required: true },
      { key: "refreshToken", label: "Refresh token", secret: true, required: true },
      { key: "customerId", label: "Customer ID", required: true, placeholder: "1234567890", help: "Ten digits, no dashes." },
      { key: "loginCustomerId", label: "Manager account ID", help: "Only when the account sits under a manager account." },
      { key: "apiVersion", label: "API version", placeholder: DEFAULT_GOOGLE_ADS_VERSION, help: `Leave blank for ${DEFAULT_GOOGLE_ADS_VERSION}.` },
    ],
  },
  {
    id: "google_business",
    name: "Google Business Profile",
    group: "Marketing",
    enables: "A Google Business post written by the content channels agent can be posted from the Marketing section.",
    available: true,
    testable: true,
    where: "Needs an OAuth client with a refresh token for the business.manage scope, and the account and location IDs.",
    fields: [
      { key: "clientId", label: "OAuth client ID", required: true },
      { key: "clientSecret", label: "OAuth client secret", secret: true, required: true },
      { key: "refreshToken", label: "Refresh token", secret: true, required: true },
      { key: "accountId", label: "Account ID", required: true, help: "The number after accounts/." },
      { key: "locationId", label: "Location ID", required: true, help: "The number after locations/." },
    ],
  },
  { id: "x", name: "X (Twitter)", group: "Social", enables: "Posting approved threads.", available: false, testable: false, fields: [] },
  { id: "linkedin", name: "LinkedIn", group: "Social", enables: "Posting approved posts.", available: false, testable: false, fields: [] },
  {
    id: "meta",
    name: "Facebook, Instagram and Meta ads",
    group: "Social",
    enables: "Posting approved posts and reading ad results.",
    available: false,
    testable: false,
    fields: [],
  },
  { id: "sms", name: "Text messages", group: "Sales", enables: "Texting a lead after staff approve the message.", available: false, testable: false, fields: [] },
];

export function integrationById(id: string): Integration {
  const found = INTEGRATIONS.find((item) => item.id === id);
  if (!found) throw new Error(`Unknown integration ${id}`);
  return found;
}

export function isIntegrationId(value: unknown): value is IntegrationId {
  return typeof value === "string" && INTEGRATIONS.some((item) => item.id === value);
}

/** What the Settings page receives. A key is never included, only a hint that one is stored. */
export type IntegrationView = {
  id: IntegrationId;
  configured: boolean;
  config: Record<string, string>;
  keys: Record<string, string>;
  testedAt: string | null;
  testOk: boolean | null;
  testMessage: string | null;
};
