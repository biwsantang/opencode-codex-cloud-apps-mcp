import { z } from "zod";
import Ajv from "ajv";
import Ajv2019 from "ajv/dist/2019.js";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

export const appsSchema = z.object({
  apps: z.array(
    z.object({
      id: z.string().min(1),
      runtimeName: z.string().nullish(),
      enabled: z.boolean(),
      callable: z.boolean(),
    }),
  ),
});

const inputSchema = z.looseObject({ type: z.literal("object"), $schema: z.string().optional() });
const toolSchema = z.object({
  name: z.string().min(1).max(256),
  description: z.string().optional(),
  inputSchema,
  annotations: z.object({ readOnlyHint: z.literal(true), destructiveHint: z.boolean().optional() }),
  _meta: z.object({ connector_id: z.string().min(1) }),
});

export type App = z.infer<typeof appsSchema>["apps"][number];

const options = { strict: false, addUsedSchema: false };
const validators = [Ajv.default, Ajv2019.default, Ajv2020.default].map((Validator) =>
  addFormats.default(new Validator(options)),
);

export function readCatalog(apps: App[], rawTools: unknown[]) {
  const enabled = new Map(
    apps.filter((app) => app.enabled && app.callable).map((app) => [app.id, app]),
  );
  const names = new Set<string>();
  const duplicates = new Set<string>();
  const tools = rawTools.flatMap((raw) => {
    const result = toolSchema.safeParse(raw);
    if (!result.success) return [];
    const { _meta, ...definition } = result.data;
    if (!enabled.has(_meta.connector_id) || definition.annotations.destructiveHint) return [];
    if (names.has(definition.name)) duplicates.add(definition.name);
    names.add(definition.name);
    const dialect = definition.inputSchema.$schema ?? "";
    const validator =
      validators[dialect.includes("2020-12") ? 2 : dialect.includes("2019-09") ? 1 : 0];
    try {
      return [
        {
          connector: _meta.connector_id,
          definition,
          validate: validator.compile(definition.inputSchema),
        },
      ];
    } catch {
      return [];
    }
  });
  return new Map(
    [...enabled].flatMap(([id, app]) => {
      const entries = tools.filter(
        (tool) => tool.connector === id && !duplicates.has(tool.definition.name),
      );
      return entries.length
        ? [
            [
              id,
              {
                name: app.runtimeName,
                tools: new Map(entries.map((tool) => [tool.definition.name, tool])),
              },
            ],
          ]
        : [];
    }),
  );
}
