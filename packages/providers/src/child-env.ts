import { z, type ZodType } from "zod";

const STRIPPED_ENV = new Set(["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_FOUNDRY", "OPENAI_BASE_URL"]);

/** The child environment: the parent's, minus every variable that could bill an API key instead of a subscription (0003). */
export function childEnv(parent: NodeJS.ProcessEnv, apiKeyEnvs: readonly string[] = []): Record<string, string | undefined> {
  const stripped = new Set([...STRIPPED_ENV, ...apiKeyEnvs]);
  return Object.fromEntries(
    Object.entries(parent).filter(([name]) => !stripped.has(name) && !name.endsWith("_API_KEY")),
  );
}

/** The JSON schema handed to a model process; the `$schema` dialect key is dropped because the CLIs validate with draft-07. */
export function outputSchema(schema: ZodType): Record<string, unknown> {
  const json: Record<string, unknown> = z.toJSONSchema(schema);
  delete json.$schema;
  return json;
}

/** Codex sends output schemas with strict=true: all object properties must be required. */
export function codexOutputSchema(schema: ZodType): Record<string, unknown> {
  const supportedFormats = new Set(["date-time", "time", "date", "duration", "email", "hostname", "ipv4", "ipv6", "uuid"]);
  const makeStrict = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(makeStrict);
    if (value === null || typeof value !== "object") return value;
    const node = Object.fromEntries(Object.entries(value).map(([key, child]) => [key, makeStrict(child)])) as Record<string, unknown>;
    if (typeof node.format === "string" && !supportedFormats.has(node.format)) delete node.format;
    if (node.type === "object" && node.properties && typeof node.properties === "object") {
      const properties = node.properties as Record<string, unknown>;
      const required = new Set(Array.isArray(node.required) ? node.required : []);
      for (const [key, property] of Object.entries(properties)) {
        if (!required.has(key)) properties[key] = { anyOf: [property, { type: "null" }] };
      }
      node.required = Object.keys(properties);
      node.additionalProperties = false;
    }
    return node;
  };
  return makeStrict(outputSchema(schema)) as Record<string, unknown>;
}

/** Remove only the nulls introduced for optional properties, before the original Zod schema validates. */
export function stripCodexNulls(value: unknown, schema: Record<string, unknown>): unknown {
  if (Array.isArray(value) && schema.items && typeof schema.items === "object") {
    return value.map((item) => stripCodexNulls(item, schema.items as Record<string, unknown>));
  }
  if (value === null || typeof value !== "object" || !schema.properties || typeof schema.properties !== "object") return value;
  const properties = schema.properties as Record<string, Record<string, unknown>>;
  return Object.fromEntries(Object.entries(value).flatMap(([key, child]) => {
    const property = properties[key];
    if (!property) return [[key, child]];
    const variants = property.anyOf;
    if (child === null && Array.isArray(variants) && variants.some((variant) => variant?.type === "null")) return [];
    const inner = Array.isArray(variants) ? variants.find((variant) => variant?.type !== "null") : property;
    return [[key, stripCodexNulls(child, inner as Record<string, unknown>)]];
  }));
}
