import { execFileSync } from 'node:child_process';

import { logger } from 'storybook/internal/node-logger';

import { dirname, join, resolve } from 'pathe';
import type { API, RawCompilerOptions } from 'typescript-native/sync';

import type { ComponentMetaBackend } from '../component-meta-backend.ts';
import type { NativeCommandLine, NativeProject } from './native-project.ts';
import {
  type NativeDocgenTypeScript,
  type NativeTypeScriptModules,
  createNativeDocgenTypeScript,
} from './native-typescript.ts';
import { type ProgramSource, TsconfigProgramSource } from './program-source.ts';

type NativeProjectClass<Project extends NativeProject> = new (
  api: API,
  typescript: NativeDocgenTypeScript,
  commandLine: NativeCommandLine,
  configFileName: string | undefined,
  getCommandLine?: () => NativeCommandLine,
  programSource?: ProgramSource
) => Project;

export interface ContentMapperOptions {
  packageDir: string;
  compilerOptionOverrides?: RawCompilerOptions;
}

export function createNativeBackend<Project extends NativeProject>(
  modules: NativeTypeScriptModules,
  ProjectClass: NativeProjectClass<Project>,
  inferredOptions: RawCompilerOptions,
  contentMappers?: ContentMapperOptions
): ComponentMetaBackend<Project, NativeCommandLine> {
  const api = new modules.sync.API({ cwd: process.cwd(), runExternalCode: !!contentMappers });
  const typescript = createNativeDocgenTypeScript(modules, api);
  return {
    fileSystem: typescript,
    factory: {
      parseCommandLine: (tsconfig) => {
        const { fileNames, options, projectReferences } = api.parseConfigFile(tsconfig);
        return {
          fileNames: contentMappers
            ? (listMappedFileNames(contentMappers.packageDir, tsconfig) ?? [...fileNames])
            : [...fileNames],
          options: options as RawCompilerOptions,
          projectReferences,
        };
      },
      createConfiguredProject: (commandLine, tsconfig, getCommandLine) =>
        new ProjectClass(
          api,
          typescript,
          commandLine,
          tsconfig,
          getCommandLine,
          contentMappers &&
            new TsconfigProgramSource(tsconfig, contentMappers.compilerOptionOverrides)
        ),
      createInferredProject: () =>
        new ProjectClass(api, typescript, { fileNames: [], options: inferredOptions }, undefined),
      dispose: () => api.close(),
    },
  };
}

// The files `tsconfig` includes, with those of the extensions its content mappers add. The API's
// `parseConfigFile` leaves those out, and `tsc --showConfig` lists them without building a program.
function listMappedFileNames(packageDir: string, tsconfig: string): string[] | undefined {
  try {
    const output = execFileSync(
      process.execPath,
      [join(packageDir, 'bin', 'tsc'), '-p', tsconfig, '--showConfig', '--runExternalCode'],
      { encoding: 'utf8', maxBuffer: Infinity, stdio: ['ignore', 'pipe', 'pipe'] }
    );
    const { files = [] } = JSON.parse(output) as { files?: string[] };
    return files.map((file) => resolve(dirname(tsconfig), file));
  } catch (error) {
    // `tsc` prints its diagnostics, such as an option TypeScript 7 removed, to stdout.
    const { stdout, stderr } = error as { stdout?: string; stderr?: string };
    logger.warn(
      `TypeScript could not read ${tsconfig}, so Storybook reads its files without its content mappers:\n${stdout || stderr || error}`
    );
    return undefined;
  }
}
