/**
 * zod → JSON Schema para el tool calling de OpenRouter (formato estándar de OpenAI).
 *
 * zod 3.24 no lo trae y no hace falta una dependencia: alcanza con los tipos que usan
 * los schemas de las tools (objetos estrictos, strings con regex, números con topes,
 * enums, literales, arrays, uniones discriminadas, opcionales, nulos, defaults y
 * transform/refine). Un tipo no soportado se traduce como `{}` (acepta cualquier
 * cosa): la validación de verdad la hace zod en `runTool`, esto solo guía al modelo.
 */

import type { ZodTypeAny } from "zod";

export type JsonSchema = Record<string, unknown>;

interface Def {
  typeName: string;
  [k: string]: unknown;
}

const defOf = (t: ZodTypeAny) => (t as unknown as { _def: Def })._def;

function isOptional(t: ZodTypeAny): boolean {
  const d = defOf(t);
  if (d.typeName === "ZodOptional" || d.typeName === "ZodDefault") return true;
  if (d.typeName === "ZodEffects") return isOptional(d.schema as ZodTypeAny);
  return false;
}

export function zodToJsonSchema(t: ZodTypeAny): JsonSchema {
  const d = defOf(t);
  const description = (d.description as string | undefined) ?? undefined;
  const withDesc = (s: JsonSchema): JsonSchema => (description ? { ...s, description } : s);
  switch (d.typeName) {
    case "ZodString": {
      const s: JsonSchema = { type: "string" };
      for (const c of (d.checks as { kind: string; value?: number; regex?: RegExp }[]) ?? []) {
        if (c.kind === "regex" && c.regex) s.pattern = c.regex.source;
        if (c.kind === "min") s.minLength = c.value;
        if (c.kind === "max") s.maxLength = c.value;
      }
      return withDesc(s);
    }
    case "ZodNumber": {
      const s: JsonSchema = { type: "number" };
      for (const c of (d.checks as { kind: string; value?: number; inclusive?: boolean }[]) ?? []) {
        if (c.kind === "int") s.type = "integer";
        if (c.kind === "min") s[c.inclusive === false ? "exclusiveMinimum" : "minimum"] = c.value;
        if (c.kind === "max") s[c.inclusive === false ? "exclusiveMaximum" : "maximum"] = c.value;
      }
      return withDesc(s);
    }
    case "ZodBoolean":
      return withDesc({ type: "boolean" });
    case "ZodEnum":
      return withDesc({ type: "string", enum: d.values as string[] });
    case "ZodLiteral":
      return withDesc({ const: d.value, type: typeof d.value });
    case "ZodArray": {
      const s: JsonSchema = { type: "array", items: zodToJsonSchema(d.type as ZodTypeAny) };
      const min = d.minLength as { value: number } | null;
      const max = d.maxLength as { value: number } | null;
      if (min) s.minItems = min.value;
      if (max) s.maxItems = max.value;
      return withDesc(s);
    }
    case "ZodObject": {
      const shape = (d.shape as () => Record<string, ZodTypeAny>)();
      const properties: Record<string, JsonSchema> = {};
      const required: string[] = [];
      for (const [k, v] of Object.entries(shape)) {
        properties[k] = zodToJsonSchema(v);
        if (!isOptional(v)) required.push(k);
      }
      const s: JsonSchema = { type: "object", properties };
      if (required.length) s.required = required;
      if (d.unknownKeys === "strict") s.additionalProperties = false;
      return withDesc(s);
    }
    case "ZodDiscriminatedUnion":
    case "ZodUnion": {
      const options = (d.options as ZodTypeAny[] | Map<unknown, ZodTypeAny>) ?? [];
      const list = Array.isArray(options) ? options : [...options.values()];
      return withDesc({ anyOf: list.map(zodToJsonSchema) });
    }
    case "ZodOptional":
    case "ZodDefault":
      return zodToJsonSchema(d.innerType as ZodTypeAny);
    case "ZodNullable": {
      const inner = zodToJsonSchema(d.innerType as ZodTypeAny);
      return { anyOf: [inner, { type: "null" }] };
    }
    case "ZodEffects":
      return zodToJsonSchema(d.schema as ZodTypeAny);
    default:
      return withDesc({});
  }
}
