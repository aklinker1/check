import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import stripJsonComments from "strip-json-comments";

import type { Tool, OutputParser, Problem, ToolDefinition } from "../types";
import { debug, execAndParse } from "../utils";

const ALLOWED_CONTENT_MAPPER_PACKAGES = ["@vue/content-mapper"];

export const typescript: ToolDefinition = async ({ root, packageJson }): Promise<Tool> => {
  const tsc = {
    name: "TypeScript",
    cmd: "tsc --noEmit --pretty false",
    packageName: "typescript",
  };
  const vueTsc = {
    name: "TypeScript (Vue)",
    cmd: "vue-tsc --noEmit --pretty false",
    packageName: "vue-tsc",
  };
  const tsgo = {
    name: "TypeScript (Go)",
    cmd: "tsgo --noEmit --pretty false",
    packageName: "@typescript/native-preview",
  };

  const isVueTsc = packageJson.devDependencies?.[vueTsc.packageName] !== undefined;
  const isTsgo = packageJson.devDependencies?.[tsgo.packageName] !== undefined;
  debug("TypeScript: Is vue-tsc installed? " + isVueTsc);
  debug("TypeScript: Is tsgo installed? " + isTsgo);
  const mod = isVueTsc ? vueTsc : isTsgo ? tsgo : tsc;

  const { hasReferences, hasContentMappers } = await inspectTsconfig(root);
  debug("TypeScript: Has project references? " + hasReferences);
  debug("TypeScript: Has content mappers? " + hasContentMappers);
  const flags = [
    hasReferences ? "-b" : undefined,
    hasContentMappers ? "--runExternalCode" : undefined,
  ].filter(Boolean);
  const cmd = [mod.cmd, ...flags].join(" ");

  return {
    name: mod.name,
    packageName: mod.packageName,
    check: async () => execAndParse(cmd, root, parseOutput),
  };
};

const NEWLINE_REGEX = /\r?\n/;
const ERROR_REGEX =
  /^(?<file>\S+?)\((?<line>[0-9]+),(?<column>[0-9]+)\): \w+? (?<rule>TS[0-9]+): (?<message>.*)$/;

export const parseOutput: OutputParser = ({ stdout }) => {
  return stdout.split(NEWLINE_REGEX).reduce<Problem[]>((acc, line) => {
    const groups = ERROR_REGEX.exec(line)?.groups;
    if (groups) {
      acc.push({
        file: groups.file,
        kind: "error",
        message: groups.message,
        location: {
          line: parseInt(groups.line, 10),
          column: parseInt(groups.column, 10),
        },
        rule: groups.rule,
      });
    }
    return acc;
  }, []);
};

/**
 * Iterate through all tsconfig files (via `extends` and `references`), checking if any have a
 * `references` or `contentMappers`.
 *
 * This intentionally ignores precedence; for example, if a second extends were to override/remove
 * references/content mappers, we still return true if any were found in any tsconfig.
 */
async function inspectTsconfig(root: string): Promise<{
  hasReferences: boolean;
  hasContentMappers: boolean;
}> {
  const processed = new Set();
  const configs = [resolve(root, "tsconfig.json")];

  let hasReferences = false;
  let hasContentMappers = false;

  while (configs.length > 0) {
    const configPath = configs.shift()!;
    if (processed.has(configPath)) continue;
    processed.add(configPath);

    const configDir = dirname(configPath);
    const config = JSON.parse(
      stripJsonComments(await readFile(configPath, "utf-8"), {
        trailingCommas: true,
      }),
    );
    const childPaths: string[] = [];
    if (typeof config.extends === "string") childPaths.push(config.extends);
    if (Array.isArray(config.extends)) childPaths.push(...config.extends);
    if (config.references) {
      hasReferences = true;
      childPaths.push(...config.references.flatMap((ref: { path: string[] }) => ref.path));
    }
    if (
      config.contentMappers?.find((cm: { package: string }) =>
        ALLOWED_CONTENT_MAPPER_PACKAGES.includes(cm.package),
      )
    ) {
      hasContentMappers = true;
    }

    configs.push(
      ...childPaths.filter((path) => path.startsWith("./")).map((path) => resolve(configDir, path)),
    );
  }

  return {
    hasReferences,
    hasContentMappers,
  };
}
