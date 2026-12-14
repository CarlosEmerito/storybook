import { internalHelpers } from 'svelte2tsx';
import type ts from 'typescript';
import type { DocgenTypeChecker, DocgenTypeScript } from '@storybook/component-meta-typescript';

import { declaredMembersOf, printInDeclaredOrder, sortByDeclaration } from './declared-order.ts';

export type Docgen = {
  name?: string;
  /** The `generics` attribute of the instance script, such as `Value extends string`. */
  typeParams?: string;
  /** The library types the props extend whose members `props` leaves out, such as `HTMLInputAttributes`. */
  omittedTypes?: string[];
  props: PropInfo[];
  events?: PropInfo[];
  slots?: PropInfo[];
};

export type PropInfo = {
  name: string;
  type?: Type;
  optional?: boolean;
  defaultValue?: DefaultValue;
  description?: string;
  jsDocTags?: { name: string; text: string }[];
  typeText?: string;
};

type BaseType = object;

type ScalarType = BaseType & {
  type: 'number' | 'string' | 'boolean' | 'symbol' | 'any' | 'null' | 'undefined' | 'void';
};
type FunctionType = BaseType & {
  type: 'function';
  text: string;
};
type LiteralType = BaseType & {
  type: 'literal';
  value: string | number | boolean;
  text: string;
};
type ArrayType = BaseType & {
  type: 'array';
  text: string;
};
type ObjectType = BaseType & {
  type: 'object';
  text: string;
};
type UnionType = BaseType & {
  type: 'union';
  types: Type[];
};
type IntersectionType = BaseType & {
  type: 'intersection';
  types: Type[];
};

export type Type =
  | ScalarType
  | LiteralType
  | FunctionType
  | ArrayType
  | ObjectType
  | UnionType
  | IntersectionType;

type DefaultValue = {
  text: string;
};

/** The default text for an initializer the extractor cannot print, such as `id = slugify()`. */
export const UNPRINTABLE_DEFAULT = '...';

export type DocgenOptions = { server?: boolean };

interface Extraction {
  typescript: DocgenTypeScript;
  checker: DocgenTypeChecker;
}

function convertType(type: ts.Type, extraction: Extraction): Type | undefined {
  const { typescript, checker } = extraction;
  const { TypeFlags } = typescript;
  if (type.flags & TypeFlags.Any) {
    return { type: 'any' };
  }
  if (type.flags & TypeFlags.Number) {
    return { type: 'number' };
  }
  if (type.flags & TypeFlags.String) {
    return { type: 'string' };
  }
  if (type.flags & TypeFlags.Boolean) {
    return { type: 'boolean' };
  }
  if (type.flags & TypeFlags.ESSymbol) {
    return { type: 'symbol' };
  }
  if (type.flags & TypeFlags.Null) {
    return { type: 'null' };
  }
  if (type.flags & TypeFlags.Undefined) {
    return { type: 'undefined' };
  }
  if (type.flags & TypeFlags.Void) {
    return { type: 'void' };
  }
  if (type.getCallSignatures().length > 0) {
    return { type: 'function', text: checker.typeToString(type) };
  }
  if (type.flags & TypeFlags.Object) {
    const indexType = checker.getIndexTypeOfType(type, typescript.IndexKind.Number);
    if (indexType) {
      return { type: 'array', text: checker.typeToString(type) };
    }
    return { type: 'object', text: checker.typeToString(type) };
  }
  if (type.isNumberLiteral() || type.isStringLiteral()) {
    return {
      type: 'literal',
      value: type.value,
      text:
        type.flags & TypeFlags.EnumLiteral
          ? checker.typeToString(type)
          : JSON.stringify(type.value),
    };
  }
  if (type.flags & TypeFlags.BooleanLiteral) {
    const text = checker.typeToString(type);
    return { type: 'literal', value: text === 'true', text: text };
  }
  if (type.isUnion()) {
    const types = type.types
      .map((t) => convertType(t, extraction))
      .filter((t) => {
        return t !== undefined && t.type !== 'undefined';
      }) as Type[];

    // Boolean is represented as 'true' | 'false' in TypeScript's type checker,
    // so we need to merge them into a single 'boolean' type.
    const idxTrue = types.findIndex((t) => t.type === 'literal' && t.value === true);
    const idxFalse = types.findIndex((t) => t.type === 'literal' && t.value === false);
    if (idxTrue !== -1 && idxFalse !== -1) {
      types.splice(Math.max(idxTrue, idxFalse), 1);
      types.splice(Math.min(idxTrue, idxFalse), 1, { type: 'boolean' });
    }

    return types.length > 1 ? { type: 'union', types: types } : types[0];
  }
  if (type.isIntersection()) {
    const types = type.types
      .map((t) => convertType(t, extraction))
      .filter((t) => t !== undefined) as Type[];
    return { type: 'intersection', types };
  }

  return undefined;
}

function initializerToDefaultValue(
  expr: ts.Expression,
  { typescript, checker }: Extraction
): DefaultValue | undefined {
  if (typescript.isNumericLiteral(expr)) {
    return { text: expr.text };
  } else if (typescript.isStringLiteral(expr)) {
    return { text: JSON.stringify(expr.text) };
  } else if (typescript.isIdentifier(expr) || typescript.isPropertyAccessExpression(expr)) {
    const symbol = checker.getSymbolAtLocation(expr);
    if (symbol && checker.isUndefinedSymbol(symbol)) {
      return undefined;
    }
    const type = checker.getTypeAtLocation(expr);
    if (type.flags & typescript.TypeFlags.EnumLiteral) {
      return { text: checker.typeToString(type) };
    } else if (type.isLiteral()) {
      return { text: JSON.stringify(type.value) };
    } else if (type.flags & typescript.TypeFlags.Null) {
      return { text: 'null' };
    } else if (type.flags & typescript.TypeFlags.BooleanLiteral) {
      return { text: checker.typeToString(type) };
    } else if (type.getCallSignatures().length > 0) {
      return { text: 'function' };
    }
  } else if (
    typescript.isArrayLiteralExpression(expr) ||
    typescript.isObjectLiteralExpression(expr) ||
    typescript.isNewExpression(expr)
  ) {
    return { text: expr.getText() };
  } else if (typescript.isArrowFunction(expr)) {
    return { text: 'function' };
  }
  switch (expr.kind) {
    case typescript.SyntaxKind.TrueKeyword:
      return { text: 'true' };
    case typescript.SyntaxKind.FalseKeyword:
      return { text: 'false' };
    case typescript.SyntaxKind.NullKeyword:
      return { text: 'null' };
  }
  return { text: UNPRINTABLE_DEFAULT };
}

// Like React's server docgen, so that extending `HTMLButtonAttributes` lists no native attributes.
const LARGE_DECLARATION_FILE_THRESHOLD = 30;

function declarationFile(prop: ts.Symbol, checker: DocgenTypeChecker): string | undefined {
  return declaration(prop, checker)?.getSourceFile().fileName;
}

// A prop that went through `Omit`, even `Omit<Omit<...>>` as in bits-ui's props, has no value
// declaration, and neither has a prop of a union of `Omit`s, as `WithoutChild<CalendarRootProps>`
// gives for bits-ui's single and multiple calendar. Its root props have one.
function declaration(prop: ts.Symbol, checker: DocgenTypeChecker): ts.Declaration | undefined {
  if (prop.valueDeclaration) {
    return prop.valueDeclaration;
  }
  const declarations = rootDeclarations(prop, checker);
  const [first] = declarations;
  const file = first?.getSourceFile().fileName;
  return first && declarations.every((other) => other?.getSourceFile().fileName === file)
    ? first
    : undefined;
}

// The roots of a prop of a union come in the order of the union's members, which differs between
// TypeScript 6 and 7, so they are taken in the order of their declarations.
function rootDeclarations(
  prop: ts.Symbol,
  checker: DocgenTypeChecker
): (ts.Declaration | undefined)[] {
  const fileOf = (declaration: ts.Declaration | undefined) =>
    declaration?.getSourceFile().fileName ?? '';
  return checker
    .getRootSymbols(prop)
    .map((root) => root.valueDeclaration ?? root.declarations?.[0])
    .toSorted(
      (a, b) =>
        (fileOf(a) < fileOf(b) ? -1 : fileOf(a) > fileOf(b) ? 1 : 0) ||
        (a?.pos ?? 0) - (b?.pos ?? 0)
    );
}

function isLibraryFile(file: string | undefined): boolean {
  return !!file && (file.endsWith('.d.ts') || file.includes('/node_modules/'));
}

// Walks the props type down to the library types it extends, such as `HTMLInputAttributes` in
// `interface Props extends HTMLInputAttributes` or `Omit<HTMLInputAttributes, 'type'>` in an
// intersection, and keeps those that brought a left-out prop.
function libraryTypesWithOmittedProps(
  type: ts.Type,
  omitted: Set<string>,
  extraction: Extraction
): string[] {
  const { typescript, checker } = extraction;
  const alias = type.aliasSymbol?.declarations?.[0];
  // `type Props = Omit<HTMLLabelAttributes, 'id'>` gives the library's `Omit` the local alias.
  const localAlias =
    alias &&
    typescript.isTypeAliasDeclaration(alias) &&
    !isLibraryFile(alias.getSourceFile().fileName)
      ? alias
      : undefined;
  const symbol = localAlias ? type.getSymbol() : (type.aliasSymbol ?? type.getSymbol());
  if (isLibraryFile(symbol?.declarations?.[0]?.getSourceFile().fileName)) {
    if (!type.getProperties().some((prop) => omitted.has(prop.getName()))) {
      return [];
    }
    // The alias name means nothing outside the component, so print what it stands for.
    return [
      localAlias && !type.aliasTypeArguments
        ? localAlias.type.getText()
        : checker.typeToString(type, undefined, typescript.TypeFormatFlags.NoTruncation),
    ];
  }
  // In a union, such as bits-ui's single and multiple calendar, each variant can extend its own library
  // type. Joined with `&`, they would ask for the props of both variants at once.
  if (type.isUnion()) {
    const variants = [
      ...new Set(
        type.types
          .map((member) => libraryTypesWithOmittedProps(member, omitted, extraction).join(' & '))
          .filter(Boolean)
      ),
    ];
    return variants.length > 1 ? [`(${variants.join(' | ')})`] : variants;
  }
  if (type.isIntersection()) {
    return type.types.flatMap((member) =>
      libraryTypesWithOmittedProps(member, omitted, extraction)
    );
  }
  if (type.isClassOrInterface()) {
    return (checker.getBaseTypes(type) ?? []).flatMap((base) =>
      libraryTypesWithOmittedProps(base, omitted, extraction)
    );
  }
  return [];
}

function mappedTypesOfProps(
  propsType: ts.Type,
  { typescript, checker }: Extraction
): Map<string, ts.Type | undefined> {
  const mappedTypes = new Map<string, ts.Type | undefined>();
  const visit = (type: ts.Type) => {
    if (type.isIntersection()) {
      type.types.forEach(visit);
    } else if ((type as ts.ObjectType).objectFlags & typescript.ObjectFlags.Mapped) {
      for (const prop of type.getProperties()) {
        const name = prop.getName();
        mappedTypes.set(name, mappedTypes.has(name) ? undefined : type);
      }
    } else if (type.isClassOrInterface()) {
      (checker.getBaseTypes(type) ?? []).forEach(visit);
    }
  };
  visit(propsType);
  return mappedTypes;
}

// The props a mapped type such as `Pick<HTMLButtonAttributes, 'type'>` selects count apart from the
// props the declaration file brings by inheritance, so a few picked props stay. Within a mapped type
// each file counts apart, so `Omit<CheckboxRootProps, 'child'>` keeps bits-ui's own props.
function bulkLibraryProps(
  propsType: ts.Type,
  props: ts.Symbol[],
  extraction: Extraction
): Set<ts.Symbol> {
  const mappedTypes = mappedTypesOfProps(propsType, extraction);
  const groups = new Map<string, Map<object | string, ts.Symbol[]>>();
  for (const prop of props) {
    const file = declarationFile(prop, extraction.checker);
    if (file && isLibraryFile(file)) {
      const mappedType = mappedTypes.get(prop.getName()) ?? file;
      const byMappedType = groups.get(file) ?? new Map<object | string, ts.Symbol[]>();
      groups.set(file, byMappedType);
      const group = byMappedType.get(mappedType) ?? [];
      byMappedType.set(mappedType, group);
      group.push(prop);
    }
  }
  return new Set(
    [...groups.values()]
      .flatMap((byMappedType) => [...byMappedType.values()])
      .filter((group) => group.length > LARGE_DECLARATION_FILE_THRESHOLD)
      .flat()
  );
}

// svelte2tsx returns `bindings: __sveltets_$$bindings('ref', 'value')` for the `$bindable()` props.
// The builder program has no svelte2tsx shims to type it, so the names are read from the call.
function bindableNames(
  renderFunction: ts.FunctionDeclaration,
  typescript: DocgenTypeScript
): Set<string> {
  const returned = renderFunction.body?.statements.find(typescript.isReturnStatement)?.expression;
  const bindings =
    returned && typescript.isObjectLiteralExpression(returned)
      ? returned.properties.find(
          (property): property is ts.PropertyAssignment =>
            typescript.isPropertyAssignment(property) && property.name.getText() === 'bindings'
        )?.initializer
      : undefined;
  return new Set(
    bindings && typescript.isCallExpression(bindings)
      ? bindings.arguments.filter(typescript.isStringLiteral).map((argument) => argument.text)
      : []
  );
}

const typeText = (type: Type): string => ('text' in type ? type.text : type.type);

function inDeclaredOrder(type: Type | undefined, declared: string[]): Type | undefined {
  return type?.type === 'union'
    ? { ...type, types: sortByDeclaration(type.types, declared, typeText) }
    : type;
}

function declaredTypeNode(
  typescript: DocgenTypeScript,
  declaration: ts.Declaration | undefined
): ts.TypeNode | undefined {
  if (declaration && typescript.isJSDocPropertyTag(declaration)) {
    return declaration.typeExpression?.type;
  }
  return declaration &&
    (typescript.isPropertySignature(declaration) ||
      typescript.isPropertyDeclaration(declaration) ||
      typescript.isParameter(declaration))
    ? declaration.type
    : undefined;
}

// TypeScript 6 and 7 list the props of a type in different orders, so the order must not depend on
// `getProperties()`.
function orderByDeclaration(props: ts.Symbol[], componentFile: string): ts.Symbol[] {
  const groups = new Map<object, ts.Symbol[]>();
  for (const prop of props) {
    const parent = prop.declarations?.[0]?.parent ?? prop;
    groups.set(parent, [...(groups.get(parent) ?? []), prop]);
  }
  const isOwn = (group: ts.Symbol[]) =>
    group[0].declarations?.[0]?.getSourceFile().fileName === componentFile;
  const ordered = [...groups.values()];
  return [...ordered.filter(isOwn), ...ordered.filter((group) => !isOwn(group))].flatMap((group) =>
    group.toSorted((a, b) => (a.declarations?.[0]?.pos ?? 0) - (b.declarations?.[0]?.pos ?? 0))
  );
}

// TypeScript 6 lists the events of `createEventDispatcher` after those of the elements, and
// TypeScript 7 lists them in the order svelte2tsx declares them, which docs follow on both.
function inSourceOrder(symbols: ts.Symbol[], componentFile: string): ts.Symbol[] {
  const position = (symbol: ts.Symbol) => {
    const declaration = symbol.declarations?.[0];
    return declaration?.getSourceFile().fileName === componentFile
      ? declaration.pos
      : Number.MAX_SAFE_INTEGER;
  };
  return symbols.toSorted((a, b) => position(a) - position(b));
}

// TypeScript 7 keeps the line break before an empty last line of the comment, TypeScript 6 drops it.
function documentation(
  typescript: DocgenTypeScript,
  checker: DocgenTypeChecker,
  symbol: ts.Symbol
): string {
  return typescript
    .displayPartsToString(symbol.getDocumentationComment(checker as ts.TypeChecker))
    .trimEnd();
}

function jsDocCommentText(comment: ts.JSDocTag['comment']): string | undefined {
  return typeof comment === 'string'
    ? comment
    : comment?.map((part) => (part as { text?: string }).text ?? '').join('');
}

/** The render function that svelte2tsx writes for a component it could parse. */
export function findRenderFunction(
  typescript: DocgenTypeScript,
  sourceFile: ts.SourceFile
): ts.FunctionDeclaration | undefined {
  return sourceFile.statements.find(
    (statement): statement is ts.FunctionDeclaration =>
      typescript.isFunctionDeclaration(statement) &&
      statement.name?.text === internalHelpers.renderName
  );
}

export function extractDocgen(
  typescript: DocgenTypeScript,
  checker: DocgenTypeChecker,
  sourceFile: ts.SourceFile,
  options: DocgenOptions
): Docgen {
  const extraction: Extraction = { typescript, checker };
  const propMap: Map<string, PropInfo> = new Map();
  const omitted = new Set<string>();
  const events: PropInfo[] = [];
  const slots: PropInfo[] = [];

  const renderFunction = findRenderFunction(typescript, sourceFile);
  if (renderFunction === undefined) {
    return {
      props: [],
    };
  }

  let propsType: ts.Type | undefined;

  const signature = checker.getSignatureFromDeclaration(renderFunction);

  if (signature && signature.declaration) {
    const decl = signature.getDeclaration();
    // Get props type from ReturnType<render>
    const type = checker.getReturnTypeOfSignature(signature);

    type.getProperties().forEach((retObjProp) => {
      if (retObjProp.name === 'events' || retObjProp.name === 'slots') {
        const members = checker.getTypeOfSymbolAtLocation(retObjProp, decl);
        const target = retObjProp.name === 'events' ? events : slots;
        for (const member of inSourceOrder(members.getProperties(), sourceFile.fileName)) {
          const memberType = checker.getTypeOfSymbolAtLocation(member, decl);
          target.push({
            name: member.getName(),
            description:
              [
                documentation(typescript, checker, member),
                retObjProp.name === 'slots'
                  ? memberType
                      .getProperties()
                      .map((param) => `\`${param.getName()}\``)
                      .join(' ')
                  : undefined,
              ]
                .filter(Boolean)
                .join('\n\n') || undefined,
            type: convertType(memberType, extraction),
            typeText: checker.typeToString(
              memberType,
              undefined,
              typescript.TypeFormatFlags.NoTruncation
            ),
          });
        }
      }
      if (retObjProp.name === 'props') {
        const currentPropsType = checker.getTypeOfSymbolAtLocation(retObjProp, decl);
        propsType = currentPropsType;
        const props = orderByDeclaration(currentPropsType.getProperties(), sourceFile.fileName);
        const bulkProps = options.server
          ? bulkLibraryProps(currentPropsType, props, extraction)
          : new Set<ts.Symbol>();
        // `value = $bindable()` makes the `value` of `HTMLInputAttributes` part of the component's API.
        const bindable = bindableNames(renderFunction, typescript);
        props.forEach((prop) => {
          const name = prop.getName();
          let description = documentation(typescript, checker, prop) || undefined;

          const propType = checker.getTypeOfSymbolAtLocation(prop, decl);

          if (prop.valueDeclaration) {
            // Comment from JSDoc '@type {type} comment'
            const typeComment = jsDocCommentText(
              typescript.getJSDocTypeTag(prop.valueDeclaration)?.comment
            );
            if (typeComment) {
              description = ((description || '') + '\n' + typeComment).trim();
            }
          }

          // Ignore props from svelte/elements.d.ts (HTMLAttributes, AriaAttributes and DOMAttributes).
          // Some libraries use these for {...$$restProps}
          if (
            !bindable.has(name) &&
            (options.server
              ? bulkProps.has(prop)
              : declarationFile(prop, checker)?.includes('node_modules/svelte/elements.d.ts'))
          ) {
            omitted.add(name);
            return;
          }

          const optional = (prop.flags & typescript.SymbolFlags.Optional) !== 0;
          const declared = declaredMembersOf(
            typescript,
            checker,
            (prop.valueDeclaration ? [prop.valueDeclaration] : rootDeclarations(prop, checker)).map(
              (declaration) => declaredTypeNode(typescript, declaration)
            )
          );
          propMap.set(name, {
            name,
            optional,
            description,
            type: inDeclaredOrder(convertType(propType, extraction), declared),
            typeText: printInDeclaredOrder(
              checker.typeToString(propType, undefined, typescript.TypeFormatFlags.NoTruncation),
              declared
            ),
            jsDocTags: prop.getJsDocTags(checker as ts.TypeChecker).map((tag) => ({
              name: tag.name,
              text: typescript.displayPartsToString(tag.text),
            })),
          });
        });
      }
    });
  }

  const statements: readonly ts.Statement[] = renderFunction.body?.statements ?? [];
  for (const node of statements.filter(typescript.isVariableStatement)) {
    node.declarationList.declarations.forEach((declaration) => {
      // Extract default values from:
      //     let { <name> = <defaultValue>, ... }: <propsType> = $props();

      if (typescript.isObjectBindingPattern(declaration.name)) {
        const isPropsRune =
          declaration.initializer &&
          typescript.isCallExpression(declaration.initializer) &&
          typescript.isIdentifier(declaration.initializer.expression) &&
          declaration.initializer.expression.text === '$props';

        const isPropsType =
          declaration.type && propsType === checker.getTypeFromTypeNode(declaration.type);

        if (isPropsRune || isPropsType) {
          declaration.name.elements.forEach((element) => {
            // `class: className = ''` declares the prop `class`.
            const key = element.propertyName ?? element.name;
            const name =
              typescript.isIdentifier(key) || typescript.isStringLiteral(key)
                ? key.text
                : key.getText();
            const prop = propMap.get(name);
            if (prop && element.initializer) {
              const bindable =
                typescript.isCallExpression(element.initializer) &&
                typescript.isIdentifier(element.initializer.expression) &&
                element.initializer.expression.text === '$bindable'
                  ? element.initializer
                  : undefined;
              if (bindable) {
                prop.jsDocTags = [...(prop.jsDocTags ?? []), { name: 'bindable', text: '' }];
              }
              // `$bindable('')` defaults to its argument, and `$bindable()` has no default.
              const initializer = bindable ? bindable.arguments[0] : element.initializer;
              const defaultValue =
                initializer && initializerToDefaultValue(initializer, extraction);
              if (defaultValue) {
                prop.defaultValue = defaultValue;
              }
            }
          });
        }
      }

      // Extract default values from:
      //    export let <name> = <defaultValue>
      if (
        typescript.isVariableDeclaration(declaration) &&
        typescript.isIdentifier(declaration.name) &&
        propMap.has(declaration.name.text)
      ) {
        const prop = propMap.get(declaration.name.text);
        if (prop && declaration.initializer) {
          prop.optional = true;
          const defaultValue = initializerToDefaultValue(declaration.initializer, extraction);
          if (defaultValue) {
            prop.defaultValue = defaultValue;
          }
        }
      }
    });
  }

  // svelte2tsx gives the render function the type params of both the `generics` attribute and
  // Svelte 4's `type T = $$Generic<string>`.
  const typeParams = renderFunction.typeParameters?.map((param) => param.getText()).join(', ');
  const omittedTypes =
    propsType && omitted.size
      ? [...new Set(libraryTypesWithOmittedProps(propsType, omitted, extraction))]
      : [];
  return {
    props: Array.from(propMap.values()),
    events,
    slots,
    ...(typeParams ? { typeParams } : {}),
    ...(omittedTypes.length ? { omittedTypes } : {}),
  };
}
